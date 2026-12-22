// What arrives in a request is checked before it is stored, and no text keeps the server busy for seconds.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { setupAdmin, startServer } from './helpers.js';

let server;
let admin;
before(async () => { server = await startServer(); admin = await setupAdmin(server); });
after(() => server?.stop());

test('very long input is answered quickly', async () => {
  const quick = async (what, call) => {
    const start = Date.now();
    const r = await call();
    assert.ok(Date.now() - start < 1000, `${what} took ${Date.now() - start} ms`);
    return r;
  };
  for (const ingredients of ['#'.repeat(400000), `${' '.repeat(400000)}x`, '\n'.repeat(400000), ['#'.repeat(400000)]]) {
    const r = await quick('ingredients', () => admin.post('/api/food/recipes', { title: 'Lang', ingredients }));
    assert.equal(r.status, 200);
  }
  // nothing but spaces is an empty field
  for (const [dhcp_range, status] of [[' '.repeat(400000), 200], [`10.0.0.1${' '.repeat(400000)}x`, 400]]) {
    const r = await quick('DHCP range', () => admin.post('/api/subnets', { name: 'Lang', cidr: '10.0.0.0/24', dhcp_range }));
    assert.equal(r.status, status);
  }
});

test('ingredients as text: groups and lines as before', async () => {
  const r = await admin.post('/api/food/recipes', { title: 'Nudeln', ingredients: '500 g Nudeln\n\n## Für die Soße:\n1 Dose Tomaten\nFür oben:\n50 g Käse, gerieben' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.ingredients.map((i) => [i.grp, i.amount, i.unit, i.name]), [
    [null, 500, 'g', 'Nudeln'], ['Für die Soße', 1, 'Dose', 'Tomaten'], ['Für oben', 50, 'g', 'Käse'],
  ]);
});

test('DHCP ranges in every spelling', async () => {
  for (const dhcp_range of ['10.0.0.100 – 10.0.0.200', '10.0.0.100-200', '10.0.0.100 bis 10.0.0.200', '10.0.0.100to10.0.0.200']) {
    const r = await admin.post('/api/subnets', { name: dhcp_range, cidr: '10.0.0.0/24', dhcp_range });
    assert.equal(r.status, dhcp_range.includes('0to1') ? 400 : 200, dhcp_range);
  }
});
