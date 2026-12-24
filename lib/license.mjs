// License keys for paid packs: checked once, when `trailerkit pack add --key` installs a pack, and
// kept in the install record. Nothing is checked at render time and nothing phones home: it is an
// honour system that tells a buyer whether their key is right, not copy protection.
//
// Providers are one file each, lib/license-<name>.mjs, exporting activate(), validate() and
// deactivate() (see license-polar.mjs). The provider and the store it must belong to come
// from the pack's pack.json "licensing" block, and can be overridden by the environment:
//   TRAILERKIT_LICENSE_PROVIDER     provider name (default: the pack's, else polar)
//   TRAILERKIT_LICENSE_STORE_ID     the store (Polar: organization) the key must belong to
//   TRAILERKIT_LICENSE_PRODUCT_IDS  comma-separated product (Polar: license-key benefit) ids the key may be for
//   TRAILERKIT_LICENSE_API          the provider's API base URL (tests, or a proxy)
import { platform } from 'node:os';
import { randomUUID } from 'node:crypto';

/** The pack's licensing settings with the environment on top. */
export function licenseConfig(manifest = {}, env = process.env) {
  const l = manifest.licensing ?? {};
  const ids = env.TRAILERKIT_LICENSE_PRODUCT_IDS ? env.TRAILERKIT_LICENSE_PRODUCT_IDS.split(',').map((s) => s.trim()).filter(Boolean) : l.product_ids ?? [];
  return {
    provider: env.TRAILERKIT_LICENSE_PROVIDER || l.provider || 'polar',
    required: !!l.required,
    store_id: env.TRAILERKIT_LICENSE_STORE_ID || (l.store_id ?? null),
    product_ids: ids.map(String),
    api: env.TRAILERKIT_LICENSE_API || l.api || null,
  };
}

/** Loads lib/license-<name>.mjs. */
export async function provider(name) {
  if (!/^[a-z0-9-]+$/.test(String(name))) throw new Error(`"${name}" is not a license provider name`);
  try {
    return await import(`./license-${name}.mjs`);
  } catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND') throw new Error(`No license provider "${name}" (lib/license-${name}.mjs)`);
    throw e;
  }
}

/** "…1a2b": enough to tell keys apart, never the key. */
export const maskKey = (k) => (k ? `…${String(k).slice(-4)}` : null);

/**
 * Activates `key` for this machine and checks it belongs to the pack's store and product.
 * Returns the record to keep: { provider, key, instance_id, store_id, product_id, product_name, status, expires_at, activated_at }.
 * Throws with the provider's reason if the key is refused.
 */
export async function activateKey(manifest, key, { env = process.env, fetch = globalThis.fetch, instanceName } = {}) {
  if (!key) throw new Error('no license key given');
  const cfg = licenseConfig(manifest, env);
  const P = await provider(cfg.provider);
  const name = instanceName ?? `trailerkit ${manifest.name ?? ''} (${platform()}, ${randomUUID().slice(0, 8)})`.replace(/\s+/g, ' ');
  const r = await P.activate({ key, instanceName: name, storeId: cfg.store_id, api: cfg.api, fetch });
  if (!r.ok) throw new Error(`The license key was not accepted: ${r.error ?? 'no reason given'}`);
  const wrong = cfg.store_id != null && String(r.store_id) !== String(cfg.store_id) ? 'store'
    : cfg.product_ids.length && !cfg.product_ids.includes(String(r.product_id)) ? 'product' : null;
  if (wrong) {
    // don't use up an activation of somebody's key for another product
    if (r.instance_id) await P.deactivate({ key, instanceId: r.instance_id, storeId: cfg.store_id, api: cfg.api, fetch }).catch(() => {});
    const pack = manifest.title ?? manifest.name;
    throw new Error(wrong === 'product'
      ? `This license key is for ${r.product_name ? `"${r.product_name}"` : 'another product'}, not for ${pack}. Each pack has its own key: if you bought more than one, use the key named for ${pack} with this zip, and the other key with the other pack's zip.`
      : `This license key is from another store${r.product_name ? ` ("${r.product_name}")` : ''}, not the one that sells ${pack}. Use the key from your ${pack} purchase.`);
  }
  return {
    provider: cfg.provider, key, instance_id: r.instance_id ?? null, store_id: r.store_id ?? null, product_id: r.product_id ?? null,
    product_name: r.product_name ?? null, status: r.status ?? null, expires_at: r.expires_at ?? null, activated_at: new Date().toISOString(),
    ...(cfg.store_id == null && !cfg.product_ids.length ? { unchecked_store: true } : {}),
  };
}

/** Checks a kept record with the provider again (used on request only, e.g. `pack list --check`). Returns { valid, error }. */
export async function validateKey(manifest, record, { env = process.env, fetch = globalThis.fetch } = {}) {
  const cfg = licenseConfig(manifest, env);
  const P = await provider(record.provider ?? cfg.provider);
  const r = await P.validate({ key: record.key, instanceId: record.instance_id ?? undefined, storeId: record.store_id ?? cfg.store_id, api: cfg.api, fetch });
  return { valid: !!r.ok, error: r.error ?? null };
}

/** Releases this machine's activation. Returns true if the provider confirmed it. */
export async function deactivateKey(manifest, record, { env = process.env, fetch = globalThis.fetch } = {}) {
  const cfg = licenseConfig(manifest, env);
  const P = await provider(record.provider ?? cfg.provider);
  const r = await P.deactivate({ key: record.key, instanceId: record.instance_id, storeId: record.store_id ?? cfg.store_id, api: cfg.api, fetch });
  if (!r.ok) throw new Error(r.error ?? 'not deactivated');
  return true;
}
