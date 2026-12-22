import { currentUser } from './access.js';

// Every request says whose page it comes from. When somebody else has signed in in another tab meanwhile, the server
// refuses, instead of mixing the two accounts.
const headersOf = () => ({ 'X-HL': '1', ...(currentUser() && { 'X-HL-User': String(currentUser().id) }) });

// an answer nobody waits for any more (`signal` was aborted) never arrives: neither then() nor catch() runs
async function request(method, url, body, signal) {
  const headers = headersOf();
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  let data;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', signal });
    data = (res.headers.get('content-type') || '').includes('application/json') ? await res.json() : await res.text();
  } catch (e) {
    if (signal?.aborted) return new Promise(() => {});
    throw e;
  }
  if (res.status === 401 && !url.startsWith('/api/auth')) window.dispatchEvent(new Event('hl:unauthorized'));
  if (!res.ok) {
    const err = new Error(data?.error || `Fehler ${res.status}`);
    err.code = data?.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  get: (url, signal) => request('GET', url, undefined, signal),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  del: (url, body) => request('DELETE', url, body),
};

export function uploadWithProgress(url, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    for (const [name, value] of Object.entries(headersOf())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) window.dispatchEvent(new Event('hl:unauthorized'));
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Fehler ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Keine Verbindung zu Nexus'));
    xhr.send(formData);
  });
}

export async function uploadImage(file) {
  const fd = new FormData();
  fd.append('file', file);
  const { url } = await api.post('/api/images', fd);
  return url;
}

export function downloadBlob(dataUrlOrBlob, filename) {
  const a = document.createElement('a');
  a.href = typeof dataUrlOrBlob === 'string' ? dataUrlOrBlob : URL.createObjectURL(dataUrlOrBlob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
