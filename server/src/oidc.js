import crypto from 'node:crypto';
import { fetch } from 'undici';
import { HttpError, networkError, trimSlashes } from './util.js';

// The part of OpenID Connect that a sign-in needs: discovery, authorization code with PKCE, checked id_token.
const HOUR = 3600000;
const SKEW = 120;
const ALGORITHMS = {
  RS256: { kty: 'RSA', hash: 'sha256' }, RS384: { kty: 'RSA', hash: 'sha384' }, RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: 32 }, PS384: { kty: 'RSA', hash: 'sha384', pss: 48 }, PS512: { kty: 'RSA', hash: 'sha512', pss: 64 },
  ES256: { kty: 'EC', hash: 'sha256', crv: 'P-256' }, ES384: { kty: 'EC', hash: 'sha384', crv: 'P-384' }, ES512: { kty: 'EC', hash: 'sha512', crv: 'P-521' },
  EdDSA: { kty: 'OKP', hash: null, crv: 'Ed25519' },
};

const fail = (message) => { throw new HttpError(502, message); };

async function json(url, init = {}, what = 'Der Anmeldedienst') {
  let res;
  try { res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json', ...init.headers } }); } catch (e) {
    return fail(`${what} ist nicht erreichbar (${e.name === 'TimeoutError' ? 'Zeitüberschreitung' : networkError(e)})`);
  }
  const body = (await res.text()).slice(0, 1000000);
  let data = null;
  try { data = JSON.parse(body); } catch {}
  if (!res.ok) fail(`${what} antwortet mit ${res.status}${typeof data?.error === 'string' ? ` (${[data.error, data.error_description].filter((x) => typeof x === 'string').join(': ').slice(0, 300)})` : ''}`);
  if (!data || typeof data !== 'object') fail(`${what} antwortet nicht mit JSON`);
  return data;
}

const cache = new Map();
export const forgetProvider = () => cache.clear();

export async function discover(issuer) {
  const known = cache.get(issuer);
  if (known && Date.now() - known.at < HOUR) return known;
  const doc = await json(`${trimSlashes(issuer)}/.well-known/openid-configuration`);
  if (typeof doc.issuer !== 'string' || trimSlashes(doc.issuer) !== trimSlashes(issuer)) fail(`Der Anmeldedienst nennt sich anders: ${String(doc.issuer).slice(0, 200)}. Trage diese Adresse ein.`);
  for (const key of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!/^https?:\/\//.test(doc[key] || '')) fail(`Beim Anmeldedienst fehlt die Angabe ${key}`);
  const entry = { at: Date.now(), doc, keys: null, keysAt: 0 };
  cache.set(issuer, entry);
  return entry;
}

async function keyFor(provider, header) {
  const find = () => (provider.keys || []).filter((k) => k.kty === ALGORITHMS[header.alg].kty && (!k.use || k.use === 'sig') && (!header.kid || k.kid === header.kid)
    && (!ALGORITHMS[header.alg].crv || k.crv === ALGORITHMS[header.alg].crv));
  // the service may have changed its keys, but an unknown key must not cause a request each time
  if (!provider.keys || (!find().length && Date.now() - provider.keysAt > 60000)) {
    const { keys } = await json(provider.doc.jwks_uri);
    provider.keys = Array.isArray(keys) ? keys : [];
    provider.keysAt = Date.now();
  }
  const [key, ...more] = find();
  if (!key || (more.length && !header.kid)) fail('Der Schlüssel des Anmeldedienstes ist unbekannt');
  return crypto.createPublicKey({ key, format: 'jwk' });
}

const part = (s) => { try { const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

export async function verifyToken(provider, token, { clientId, nonce, now = Date.now() }) {
  const pieces = String(token || '').split('.');
  if (pieces.length !== 3) fail('Der Anmeldedienst schickt keinen gültigen Ausweis (id_token)');
  const [header, claims] = [part(pieces[0]), part(pieces[1])];
  if (typeof header.alg !== 'string' || !Object.hasOwn(ALGORITHMS, header.alg)) fail('Der Ausweis ist mit einem unbekannten Verfahren unterschrieben');
  const { hash, pss } = ALGORITHMS[header.alg];
  const key = await keyFor(provider, header);
  const options = pss ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: pss } : { key, dsaEncoding: 'ieee-p1363' };
  if (!crypto.verify(hash, Buffer.from(`${pieces[0]}.${pieces[1]}`), options, Buffer.from(pieces[2], 'base64url'))) fail('Die Unterschrift des Ausweises stimmt nicht');
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const seconds = now / 1000;
  if (claims.iss !== provider.doc.issuer) fail('Der Ausweis stammt von einem anderen Dienst');
  if (!audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) || (claims.azp && claims.azp !== clientId)) fail('Der Ausweis ist für eine andere Anwendung ausgestellt');
  if (!(claims.exp > seconds - SKEW) || (claims.nbf && claims.nbf > seconds + SKEW) || (claims.iat && claims.iat > seconds + SKEW)) fail('Der Ausweis ist abgelaufen. Prüfe, ob die Uhren stimmen.');
  if (!nonce || claims.nonce !== nonce) fail('Der Ausweis gehört nicht zu dieser Anmeldung');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) fail('Im Ausweis fehlt die Kennung des Kontos');
  return claims;
}

const random = () => crypto.randomBytes(32).toString('base64url');

/** the address to send the browser to, and what has to be remembered for its return */
export async function begin({ issuer, clientId, scopes, redirect }) {
  const { doc } = await discover(issuer);
  const [state, nonce, verifier] = [random(), random(), random()];
  const url = new URL(doc.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: scopes, state, nonce,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  return { url: url.href, state, nonce, verifier };
}

export async function finish({ issuer, clientId, clientSecret, redirect, groupClaim }, { code, nonce, verifier }) {
  const provider = await discover(issuer);
  const { doc } = provider;
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const methods = doc.token_endpoint_auth_methods_supported;
  // Basic is the default of the standard where the service names none
  if (clientSecret && (!Array.isArray(methods) || methods.includes('client_secret_basic'))) {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
  } else {
    body.set('client_id', clientId);
    if (clientSecret) body.set('client_secret', clientSecret);
  }
  const answer = await json(doc.token_endpoint, { method: 'POST', headers, body: body.toString() });
  let claims = await verifyToken(provider, answer.id_token, { clientId, nonce });
  if (doc.userinfo_endpoint && typeof answer.access_token === 'string' && (!claims.preferred_username || !(groupClaim in claims))) {
    const more = await json(doc.userinfo_endpoint, { headers: { authorization: `Bearer ${answer.access_token}` } }).catch(() => null);
    if (more?.sub === claims.sub) claims = { ...more, ...claims };
  }
  return { ...claims, iss: doc.issuer };
}
