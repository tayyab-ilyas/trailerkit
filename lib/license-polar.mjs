// License provider: Polar's license keys (https://polar.sh/docs/features/benefits/validate-license-keys).
// It uses the customer-portal endpoints, which take no access token: the buyer's key is the
// credential, so nothing secret ships with trailerkit. Requests are JSON POSTs, and every one names
// the seller's organization so a key from another Polar organization is refused there.
//   POST /v1/customer-portal/license-keys/activate    key, organization_id, label -> activation { id, license_key }
//   POST /v1/customer-portal/license-keys/validate    key, organization_id[, activation_id] -> license key
//   POST /v1/customer-portal/license-keys/deactivate  key, organization_id, activation_id -> 204
// A Polar key belongs to a license-key benefit, not a product, so a pack's product_ids are the
// benefit ids: one benefit per pack, attached to the pack's product and to any bundle.
// Errors are 4xx with { error, detail } (detail is a list for 422).
//
// Same interface as license-lemonsqueezy.mjs: each call resolves to
// { ok, error, instance_id, store_id, product_id, product_name, status, expires_at }.

export const name = 'polar';
const API = 'https://api.polar.sh/v1/customer-portal/license-keys';

async function post(action, body, { api, fetch }) {
  const url = `${(api || API).replace(/\/+$/, '')}/${action}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(Object.entries(body).filter(([, v]) => v != null))),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(`could not reach Polar (${e?.cause?.code ?? e?.name ?? e?.message}); check your connection and try again`);
  }
  if (res.status === 204) return { status: 204, json: {} };
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (res.status === 429) throw new Error('Polar is rate limiting requests; wait a minute and try again');
  if (!json || typeof json !== 'object') throw new Error(`Polar answered HTTP ${res.status} without a JSON body`);
  return { status: res.status, json };
}

const reason = (j, status) => {
  const d = j.detail;
  if (Array.isArray(d)) return d.map((x) => x?.msg).filter(Boolean).join('; ') || `HTTP ${status}`;
  if (status === 404 && !d) return 'license key not found';
  return d || j.error || `HTTP ${status}`;
};

const result = (ok, lk = {}, { instance = null, error = null } = {}) => ({
  ok,
  error: ok ? null : error ?? 'refused',
  instance_id: instance,
  store_id: lk.organization_id ?? null,
  product_id: lk.benefit_id ?? null,
  product_name: null,
  status: lk.status ?? null,
  expires_at: lk.expires_at ?? null,
});

const needOrg = (storeId) => {
  if (!storeId) throw new Error('the Polar provider needs the seller\'s organization id (licensing.store_id in pack.json)');
};

const check = (key, storeId, instanceId, o) => post('validate', { key, organization_id: storeId, activation_id: instanceId }, o);
const checked = ({ status, json }, instanceId) => status !== 200 ? result(false, {}, { error: reason(json, status) })
  : result(json.status === 'granted', json, { instance: json.activation?.id ?? instanceId ?? null, error: `the key is ${json.status}` });

export async function validate({ key, instanceId, storeId, api, fetch = globalThis.fetch }) {
  needOrg(storeId);
  return checked(await check(key, storeId, instanceId, { api, fetch }), instanceId);
}

export async function activate({ key, instanceName, storeId, api, fetch = globalThis.fetch }) {
  needOrg(storeId);
  const { status, json } = await post('activate', { key, organization_id: storeId, label: instanceName }, { api, fetch });
  if (status === 200) return result(json.license_key?.status === 'granted', json.license_key, { instance: json.id ?? null, error: `the key is ${json.license_key?.status}` });
  if (status === 403) {
    // 403 also means the benefit has no device activations: such a key is valid without one
    const v = await check(key, storeId, undefined, { api, fetch });
    if (v.status === 200 && v.json.limit_activations == null) return checked(v);
  }
  return result(false, {}, { error: reason(json, status) });
}

export async function deactivate({ key, instanceId, storeId, api, fetch = globalThis.fetch }) {
  needOrg(storeId);
  const { status, json } = await post('deactivate', { key, organization_id: storeId, activation_id: instanceId }, { api, fetch });
  return status === 204 || status === 200 ? result(true) : result(false, {}, { error: reason(json, status) });
}
