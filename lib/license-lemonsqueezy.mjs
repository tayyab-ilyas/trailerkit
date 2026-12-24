// License provider: Lemon Squeezy's License API (https://docs.lemonsqueezy.com/api/license-api).
// It needs no API key: the buyer's license key is the credential. Requests are form-encoded POSTs
// with Accept: application/json; errors come back as 4xx with an "error" message in the body.
//   POST /v1/licenses/activate    license_key, instance_name  -> { activated, error, license_key, instance, meta }
//   POST /v1/licenses/validate    license_key[, instance_id]  -> { valid, error, license_key, instance, meta }
//   POST /v1/licenses/deactivate  license_key, instance_id    -> { deactivated, error, license_key, meta }
// meta carries store_id and product_id, which license.mjs checks against the pack's store so a
// key from another Lemon Squeezy store is refused. The API allows 60 requests a minute.
//
// A provider file exports name, activate, validate and deactivate, each resolving to
// { ok, error, instance_id, store_id, product_id, product_name, status, expires_at }.

export const name = 'lemonsqueezy';
const API = 'https://api.lemonsqueezy.com/v1/licenses';

async function post(action, body, { api, fetch }) {
  const url = `${(api || API).replace(/\/+$/, '')}/${action}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(Object.entries(body).filter(([, v]) => v != null)).toString(),
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new Error(`could not reach Lemon Squeezy (${e?.cause?.code ?? e?.name ?? e?.message}); check your connection and try again`);
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (!json || typeof json !== 'object') throw new Error(`Lemon Squeezy answered HTTP ${res.status} without a JSON body`);
  if (res.status === 429) throw new Error('Lemon Squeezy is rate limiting requests (60 a minute); wait a minute and try again');
  return json;
}

const result = (ok, j) => ({
  ok: !!ok,
  error: ok ? null : j.error ?? 'refused',
  instance_id: j.instance?.id ?? null,
  store_id: j.meta?.store_id ?? null,
  product_id: j.meta?.product_id ?? null,
  product_name: j.meta?.product_name ?? null,
  status: j.license_key?.status ?? null,
  expires_at: j.license_key?.expires_at ?? null,
});

export async function activate({ key, instanceName, api, fetch = globalThis.fetch }) {
  const j = await post('activate', { license_key: key, instance_name: instanceName }, { api, fetch });
  return result(j.activated === true && !j.error, j);
}

export async function validate({ key, instanceId, api, fetch = globalThis.fetch }) {
  const j = await post('validate', { license_key: key, instance_id: instanceId }, { api, fetch });
  return result(j.valid === true && !j.error, j);
}

export async function deactivate({ key, instanceId, api, fetch = globalThis.fetch }) {
  const j = await post('deactivate', { license_key: key, instance_id: instanceId }, { api, fetch });
  return result(j.deactivated === true && !j.error, j);
}
