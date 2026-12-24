// License keys (lib/license.mjs and its Polar and Lemon Squeezy providers), with fetch mocked: no request
// leaves the machine and no real key is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activateKey, deactivateKey, licenseConfig, maskKey, provider, validateKey } from '../lib/license.mjs';

const pack = { name: 'styles-pro', title: 'Styles Pro', licensing: { provider: 'lemonsqueezy', required: true, store_id: 10, product_ids: [20, '21'] } };
const ok = (over = {}) => ({ activated: true, error: null, license_key: { id: 1, status: 'active', key: 'k', expires_at: null }, instance: { id: 'i-9', name: 'x' }, meta: { store_id: 10, product_id: 20, product_name: 'Styles Pro' }, ...over });

function mock(handler) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: Object.fromEntries(new URLSearchParams(init.body)) });
    return handler(url, init);
  };
  return { calls, fetch };
}

test('config comes from pack.json, with the environment on top', () => {
  assert.deepEqual(licenseConfig(pack, {}), { provider: 'lemonsqueezy', required: true, store_id: 10, product_ids: ['20', '21'], api: null });
  const env = { TRAILERKIT_LICENSE_STORE_ID: '99', TRAILERKIT_LICENSE_PRODUCT_IDS: '7, 8', TRAILERKIT_LICENSE_API: 'http://127.0.0.1:9/v1/licenses' };
  assert.deepEqual(licenseConfig(pack, env), { provider: 'lemonsqueezy', required: true, store_id: '99', product_ids: ['7', '8'], api: 'http://127.0.0.1:9/v1/licenses' });
  assert.equal(licenseConfig({}, {}).provider, 'polar');
  assert.equal(licenseConfig({}, {}).required, false);
  assert.equal(maskKey('ABCD-EFGH-1234'), '…1234');
});

test('activate sends the License API request and keeps what it needs', async () => {
  const m = mock(() => Response.json(ok()));
  const rec = await activateKey(pack, 'KEY-1', { env: {}, fetch: m.fetch, instanceName: 'trailerkit test' });
  assert.equal(m.calls.length, 1);
  const c = m.calls[0];
  assert.equal(c.url, 'https://api.lemonsqueezy.com/v1/licenses/activate');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers.Accept, 'application/json');
  assert.equal(c.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(c.body, { license_key: 'KEY-1', instance_name: 'trailerkit test' });
  assert.equal(rec.provider, 'lemonsqueezy');
  assert.equal(rec.instance_id, 'i-9');
  assert.equal(rec.product_name, 'Styles Pro');
  assert.equal(rec.unchecked_store, undefined);
  const named = mock(() => Response.json(ok()));
  await activateKey(pack, 'KEY-1', { env: {}, fetch: named.fetch });
  assert.match(named.calls[0].body.instance_name, /^trailerkit styles-pro \((win32|linux|darwin|\w+), [0-9a-f]{8}\)$/, 'a generic label, nothing personal');
});

test('a refused key fails with the provider\'s reason', async () => {
  const m = mock(() => Response.json({ activated: false, error: 'This license key has reached the activation limit.', meta: { store_id: 10, product_id: 20 } }, { status: 400 }));
  await assert.rejects(activateKey(pack, 'KEY-2', { env: {}, fetch: m.fetch }), /not accepted: This license key has reached the activation limit\./);
  const nf = mock(() => Response.json({ error: 'license_key not found.' }, { status: 404 }));
  await assert.rejects(activateKey(pack, 'KEY-3', { env: {}, fetch: nf.fetch }), /license_key not found\./);
});

test('a key from another store or product is refused and its activation released', async () => {
  const m = mock((url) => url.endsWith('/activate') ? Response.json(ok({ meta: { store_id: 11, product_id: 20, product_name: 'Someone Else\'s App' } })) : Response.json({ deactivated: true, error: null }));
  await assert.rejects(activateKey(pack, 'KEY-4', { env: {}, fetch: m.fetch }), /another store \("Someone Else's App"\), not the one that sells Styles Pro/);
  assert.deepEqual(m.calls.map((c) => c.url.split('/').pop()), ['activate', 'deactivate']);
  assert.deepEqual(m.calls[1].body, { license_key: 'KEY-4', instance_id: 'i-9' });
  const p = mock((url) => url.endsWith('/activate') ? Response.json(ok({ meta: { store_id: 10, product_id: 30 } })) : Response.json({ deactivated: true, error: null }));
  await assert.rejects(activateKey(pack, 'KEY-5', { env: {}, fetch: p.fetch }), /another product/);
  // without a store in the config the key is still activated, and marked as not checked
  const any = mock(() => Response.json(ok()));
  assert.equal((await activateKey({ name: 'x', licensing: { provider: 'lemonsqueezy' } }, 'KEY-6', { env: {}, fetch: any.fetch })).unchecked_store, true);
});

test('network errors, rate limits and non-JSON answers read clearly', async () => {
  await assert.rejects(activateKey(pack, 'K', { env: {}, fetch: async () => { throw new TypeError('fetch failed'); } }), /could not reach Lemon Squeezy/);
  await assert.rejects(activateKey(pack, 'K', { env: {}, fetch: async () => Response.json({ error: 'slow down' }, { status: 429 }) }), /rate limiting/);
  await assert.rejects(activateKey(pack, 'K', { env: {}, fetch: async () => new Response('<html>oops</html>', { status: 502 }) }), /HTTP 502 without a JSON body/);
});

test('validate and deactivate', async () => {
  const rec = { provider: 'lemonsqueezy', key: 'KEY-7', instance_id: 'i-9' };
  const m = mock((url) => url.endsWith('/validate') ? Response.json({ valid: true, error: null, instance: { id: 'i-9' }, meta: {} }) : Response.json({ deactivated: true, error: null, meta: {} }));
  assert.deepEqual(await validateKey(pack, rec, { env: {}, fetch: m.fetch }), { valid: true, error: null });
  assert.equal(m.calls[0].url, 'https://api.lemonsqueezy.com/v1/licenses/validate');
  assert.deepEqual(m.calls[0].body, { license_key: 'KEY-7', instance_id: 'i-9' });
  assert.equal(await deactivateKey(pack, rec, { env: {}, fetch: m.fetch }), true);
  const bad = mock(() => Response.json({ valid: false, error: 'This license key is expired.' }, { status: 400 }));
  assert.deepEqual(await validateKey(pack, rec, { env: {}, fetch: bad.fetch }), { valid: false, error: 'This license key is expired.' });
  // the API base can point elsewhere (a proxy, or a test server)
  const alt = mock(() => Response.json({ deactivated: true, error: null }));
  await deactivateKey(pack, rec, { env: { TRAILERKIT_LICENSE_API: 'https://licenses.example/v1/licenses/' }, fetch: alt.fetch });
  assert.equal(alt.calls[0].url, 'https://licenses.example/v1/licenses/deactivate');
});

test('providers are one file each', async () => {
  const ls = await provider('lemonsqueezy');
  assert.equal(ls.name, 'lemonsqueezy');
  for (const f of ['activate', 'validate', 'deactivate']) assert.equal(typeof ls[f], 'function');
  await assert.rejects(provider('gumroad'), /No license provider "gumroad" \(lib\/license-gumroad\.mjs\)/);
  await assert.rejects(provider('../x'), /not a license provider name/);
});

// Polar: JSON bodies, the organization in every request, benefit ids as the pack's product ids
const ORG = '11111111-1111-4111-8111-111111111111', BEN = '22222222-2222-4222-8222-222222222222';
const polarPack = { name: 'styles-pro', title: 'Styles Pro', licensing: { provider: 'polar', required: true, store_id: ORG, product_ids: [BEN] } };
const lk = (over = {}) => ({ id: 'lk-1', organization_id: ORG, benefit_id: BEN, key: 'K', display_key: '****-K', status: 'granted', limit_activations: 3, expires_at: null, ...over });
function jmock(handler) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return handler(url, init); };
  return { calls, fetch };
}

test('polar: activate sends JSON with the organization and keeps the activation', async () => {
  const m = jmock(() => Response.json({ id: 'act-1', license_key_id: 'lk-1', label: 'x', license_key: lk() }));
  const rec = await activateKey(polarPack, 'TK-KEY', { env: {}, fetch: m.fetch, instanceName: 'trailerkit test' });
  assert.equal(m.calls[0].url, 'https://api.polar.sh/v1/customer-portal/license-keys/activate');
  assert.equal(m.calls[0].headers['Content-Type'], 'application/json');
  assert.equal(m.calls[0].headers.Authorization, undefined, 'no access token, ever');
  assert.deepEqual(m.calls[0].body, { key: 'TK-KEY', organization_id: ORG, label: 'trailerkit test' });
  assert.equal(rec.provider, 'polar');
  assert.equal(rec.instance_id, 'act-1');
  assert.equal(rec.store_id, ORG);
  assert.equal(rec.product_id, BEN);
});

test('polar: a key for the other pack is refused and its activation released', async () => {
  const m = jmock((url) => url.endsWith('/activate') ? Response.json({ id: 'act-2', license_key: lk({ benefit_id: 'other-benefit' }) }) : new Response(null, { status: 204 }));
  await assert.rejects(activateKey(polarPack, 'TK-KEY', { env: {}, fetch: m.fetch }), /another product, not for Styles Pro\. Each pack has its own key: .*use the key named for Styles Pro with this zip/);
  assert.deepEqual(m.calls.map((c) => c.url.split('/').pop()), ['activate', 'deactivate']);
  assert.deepEqual(m.calls[1].body, { key: 'TK-KEY', organization_id: ORG, activation_id: 'act-2' });
});

test('polar: refusals read clearly', async () => {
  const limit = jmock((url) => url.endsWith('/activate') ? Response.json({ error: 'NotPermitted', detail: 'License key activation limit reached' }, { status: 403 }) : Response.json(lk()));
  await assert.rejects(activateKey(polarPack, 'K', { env: {}, fetch: limit.fetch }), /not accepted: License key activation limit reached/);
  const nf = jmock(() => Response.json({ error: 'ResourceNotFound', detail: 'License key not found' }, { status: 404 }));
  await assert.rejects(activateKey(polarPack, 'K', { env: {}, fetch: nf.fetch }), /License key not found/);
  const bad = jmock(() => Response.json({ detail: [{ msg: 'Input should be a valid UUID' }] }, { status: 422 }));
  await assert.rejects(activateKey(polarPack, 'K', { env: {}, fetch: bad.fetch }), /valid UUID/);
  const revoked = jmock(() => Response.json({ id: 'act-3', license_key: lk({ status: 'revoked' }) }));
  await assert.rejects(activateKey(polarPack, 'K', { env: {}, fetch: revoked.fetch }), /the key is revoked/);
  await assert.rejects(activateKey(polarPack, 'K', { env: {}, fetch: async () => { throw new TypeError('fetch failed'); } }), /could not reach Polar/);
  await assert.rejects(activateKey({ name: 'x', licensing: { provider: 'polar' } }, 'K', { env: {}, fetch: nf.fetch }), /needs the seller's organization id/);
});

test('polar: a benefit without device activations is accepted on validation alone', async () => {
  const m = jmock((url) => url.endsWith('/activate') ? Response.json({ error: 'NotPermitted', detail: 'License key does not support activations' }, { status: 403 }) : Response.json(lk({ limit_activations: null })));
  const rec = await activateKey(polarPack, 'K', { env: {}, fetch: m.fetch });
  assert.deepEqual(m.calls.map((c) => c.url.split('/').pop()), ['activate', 'validate']);
  assert.deepEqual(m.calls[1].body, { key: 'K', organization_id: ORG });
  assert.equal(rec.instance_id, null);
  assert.equal(rec.product_id, BEN);
});

test('polar: validate and deactivate', async () => {
  const rec = { provider: 'polar', key: 'K', instance_id: 'act-1', store_id: ORG };
  const m = jmock((url) => url.endsWith('/validate') ? Response.json(lk({ activation: { id: 'act-1' } })) : new Response(null, { status: 204 }));
  assert.deepEqual(await validateKey(polarPack, rec, { env: {}, fetch: m.fetch }), { valid: true, error: null });
  assert.deepEqual(m.calls[0].body, { key: 'K', organization_id: ORG, activation_id: 'act-1' });
  assert.equal(await deactivateKey(polarPack, rec, { env: {}, fetch: m.fetch }), true);
  const gone = jmock(() => Response.json({ error: 'ResourceNotFound', detail: 'Not found' }, { status: 404 }));
  assert.deepEqual(await validateKey(polarPack, rec, { env: {}, fetch: gone.fetch }), { valid: false, error: 'Not found' });
  const sandbox = jmock(() => new Response(null, { status: 204 }));
  await deactivateKey(polarPack, rec, { env: { TRAILERKIT_LICENSE_API: 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys' }, fetch: sandbox.fetch });
  assert.equal(sandbox.calls[0].url, 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/deactivate');
  assert.equal((await provider('polar')).name, 'polar');
});
