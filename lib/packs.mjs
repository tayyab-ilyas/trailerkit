// Packs: optional premium content (styles and score presets) that sits on top of the free core.
// A pack is a folder or .zip with a pack.json (see docs/packs.md). `trailerkit pack add` checks it,
// checks a license key once if the pack asks for one (license.mjs), and copies it to the per-user
// packs folder (~/.trailerkit/packs, or TRAILERKIT_PACKS). `init` then copies every installed pack
// into the project's trailerkit/packs/ so pages load them from there and renders don't depend on
// this machine. Nothing here runs at render time: there is no phone-home and no DRM.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { activateKey, deactivateKey, licenseConfig, maskKey } from './license.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

// keep in sync with runtime/trailerkit.js (STYLES, GENRES, MOODS)
export const BUILTIN_STYLES = ['classic', 'keynote', 'pitch', 'hype', 'studio'];
const GENRES = ['pop', 'cinematic', 'lofi', 'trap', 'garage'];
const MOODS = ['tense', 'lift', 'build', 'drive', 'air', 'resolve', 'none'];
const KINDS = ['style', 'score'];
const NAME = /^[a-z][a-z0-9-]{1,31}$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const MANIFEST = 'pack.json';
const RECORD = '.trailerkit-install.json'; // written next to an installed pack: source, time, license record
const MAX_BYTES = 200 * 1024 * 1024;

/** The per-user folder packs are installed to. */
export function packsDir(env = process.env) {
  return resolve(env.TRAILERKIT_PACKS || join(homedir(), '.trailerkit', 'packs'));
}

/** -1, 0 or 1, comparing x.y.z versions (pre-release tags are ignored). */
export function compareVersions(a, b) {
  const pa = SEMVER.exec(String(a)), pb = SEMVER.exec(String(b));
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) if (+pa[i] !== +pb[i]) return +pa[i] < +pb[i] ? -1 : 1;
  return 0;
}

/** A path inside the pack: relative, forward slashes, no "..". */
const safeRel = (p) => typeof p === 'string' && p.length > 0 && !isAbsolute(p) && !/^[a-zA-Z]:/.test(p) && !p.includes('\\') &&
  posix.normalize(p) === p && !p.split('/').includes('..') && !p.startsWith('/');

const isRange = (v, lo, hi) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && x >= lo && x <= hi) && v[0] <= v[1];

/**
 * Checks a pack.json. With `dir`, also checks that every file it names is there.
 * Returns { errors, warnings }: a pack with errors is not installed.
 */
export function validatePack(m, dir) {
  const errors = [], warnings = [];
  const err = (s) => errors.push(s);
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { errors: ['pack.json must be a JSON object'], warnings };
  if (!NAME.test(m.name ?? '')) err('name must be 2-32 lowercase letters, digits and dashes, starting with a letter');
  if (!SEMVER.test(m.version ?? '')) err('version must be a version like 1.0.0');
  if (!KINDS.includes(m.kind)) err(`kind must be ${KINDS.join(' or ')}`);
  if (typeof m.title !== 'string' || !m.title.trim()) err('title is required');
  if (typeof m.license !== 'string' || !m.license.trim()) err('license is required (for paid content: "proprietary", with the terms in a LICENSE file)');
  if (m.min_trailerkit != null) {
    if (!SEMVER.test(m.min_trailerkit)) err('min_trailerkit must be a version like 0.10.0');
    else if (compareVersions(VERSION, m.min_trailerkit) < 0) err(`needs trailerkit ${m.min_trailerkit} or newer (this is ${VERSION}): npm install -g @txyyxb/trailerkit@latest`);
  } else warnings.push('min_trailerkit is not set');
  const files = Array.isArray(m.files) ? m.files : null;
  if (!files || !files.length) err('files must list every file the pack ships (paths relative to pack.json)');
  else for (const f of files) if (!safeRel(f)) err(`files: "${f}" must be a relative path inside the pack, with forward slashes`);
  const listed = new Set(files ?? []);
  const needFile = (where, p, ext) => {
    if (!safeRel(p)) return err(`${where}: "${p}" must be a relative path inside the pack`);
    if (ext && !ext.test(p)) err(`${where}: "${p}" must be a ${ext.source.replace(/[\\$()]/g, '').replace('|', ' or ')} file`);
    if (!listed.has(p)) err(`${where}: "${p}" is not in files`);
  };

  if (m.kind === 'style') {
    if (!Array.isArray(m.styles) || !m.styles.length) err('a style pack needs styles: [{ name, title, css, ... }]');
    const seen = new Set();
    (m.styles ?? []).forEach((s, i) => {
      const at = `styles[${i}]${s?.name ? ` (${s.name})` : ''}`;
      if (!s || typeof s !== 'object') return err(`${at} must be an object`);
      if (!NAME.test(s.name ?? '')) err(`${at}: name must be 2-32 lowercase letters, digits and dashes`);
      else if (BUILTIN_STYLES.includes(s.name)) err(`${at}: "${s.name}" is a built-in style`);
      else if (seen.has(s.name)) err(`${at}: "${s.name}" is listed twice`);
      seen.add(s.name);
      if (typeof s.title !== 'string' || !s.title.trim()) err(`${at}: title is required`);
      if (typeof s.summary !== 'string' || !s.summary.trim()) err(`${at}: summary (one line: what it feels like and what it suits) is required`);
      if (s.extends != null && !BUILTIN_STYLES.includes(s.extends)) err(`${at}: extends must be one of ${BUILTIN_STYLES.join(', ')}`);
      needFile(`${at}.css`, s.css, /\.css$/);
      if (s.js != null) needFile(`${at}.js`, s.js, /\.js$/);
      else err(`${at}: js is required (it registers the style with Trailerkit.defineStyle)`);
      needFile(`${at}.skill`, s.skill, /\.md$/);
      if (s.sample != null) needFile(`${at}.sample`, s.sample, /\.html?$/);
      else warnings.push(`${at}: no sample page`);
      const L = s.limits;
      if (L != null && (typeof L !== 'object' || (L.length != null && !isRange(L.length, 1, 600)) || (L.beat != null && !isRange(L.beat, 0.1, 60)) || (L.words != null && !(Number.isInteger(L.words) && L.words > 0))))
        err(`${at}: limits is { length: [min, max] s, beat: [min, max] s, words: n }`);
      if (dir && s.name && s.css && safeRel(s.css) && existsSync(join(dir, s.css)) && !readFileSync(join(dir, s.css), 'utf8').includes(`.tk-style-${s.name}`))
        err(`${at}: ${s.css} must style .tk-style-${s.name} (the class the runtime puts on the stage)`);
      if (dir && s.name && s.js && safeRel(s.js) && existsSync(join(dir, s.js)) && !/defineStyle\s*\(\s*['"`]/.test(readFileSync(join(dir, s.js), 'utf8')))
        err(`${at}: ${s.js} must call Trailerkit.defineStyle('${s.name}', { ... })`);
    });
  }
  if (m.kind === 'score') {
    if (!Array.isArray(m.presets) || !m.presets.length) err('a score pack needs presets: [{ name, title, file }]');
    const seen = new Set();
    (m.presets ?? []).forEach((p, i) => {
      const at = `presets[${i}]${p?.name ? ` (${p.name})` : ''}`;
      if (!p || typeof p !== 'object') return err(`${at} must be an object`);
      if (!NAME.test(p.name ?? '')) err(`${at}: name must be 2-32 lowercase letters, digits and dashes`);
      else if (seen.has(p.name)) err(`${at}: "${p.name}" is listed twice`);
      seen.add(p.name);
      needFile(`${at}.file`, p.file, /\.json$/);
      if (p.band != null) needFile(`${at}.band`, p.band, /\.js$/);
      if (dir && p.file && safeRel(p.file) && existsSync(join(dir, p.file))) {
        let preset;
        try { preset = JSON.parse(readFileSync(join(dir, p.file), 'utf8')); } catch (e) { return err(`${at}: ${p.file} is not JSON: ${e.message}`); }
        for (const e of validatePreset(preset, { band: p.band })) err(`${at}: ${e}`);
        if (preset.name !== p.name) err(`${at}: ${p.file} is named "${preset.name}", not "${p.name}"`);
      }
    });
  }
  const lic = m.licensing;
  if (lic != null) {
    if (typeof lic !== 'object') err('licensing must be an object: { provider, required, store_id, product_ids }');
    else {
      if (lic.provider != null && !/^[a-z0-9-]+$/.test(lic.provider)) err('licensing.provider must be a provider name such as "polar"');
      if (lic.product_ids != null && !(Array.isArray(lic.product_ids) && lic.product_ids.every((x) => typeof x === 'number' || (typeof x === 'string' && x)))) err('licensing.product_ids must be a list of product ids');
    }
  }
  if (dir) for (const f of files ?? []) if (safeRel(f) && !(existsSync(join(dir, f)) && statSync(join(dir, f)).isFile())) err(`files: "${f}" is missing from the pack`);
  return { errors, warnings };
}

/**
 * A score preset: parameters for the generated score (the runtime's score option), not audio.
 *   { name, title, summary, genre, bpm, bpm_range: [lo, hi], key, scale,
 *     arc: [{ bar: 0, mood }, { drop: true, mood }, { from_end: 5, mood }],
 *     drop: { bar: n } | { fraction: 0-1 } | null, mix: { drums, music, space } }
 * A preset whose manifest entry names a `band` (a script that calls Trailerkit.defineBand) uses
 * that band's name as its genre. Returns the problems.
 */
export function validatePreset(p, { band = p?.band } = {}) {
  const e = [];
  if (!p || typeof p !== 'object') return ['a preset must be a JSON object'];
  if (!NAME.test(p.name ?? '')) e.push('name must be 2-32 lowercase letters, digits and dashes');
  if (typeof p.title !== 'string' || !p.title.trim()) e.push('title is required');
  if (typeof p.summary !== 'string' || !p.summary.trim()) e.push('summary is required');
  if (band) { if (!NAME.test(p.genre ?? '') || GENRES.includes(p.genre)) e.push('genre must be the name its band script registers (2-32 lowercase letters, digits and dashes, not a built-in genre)'); }
  else if (!GENRES.includes(p.genre)) e.push(`genre must be one of ${GENRES.join(', ')} (or a band of the pack's own, with band: in the manifest)`);
  if (!(typeof p.bpm === 'number' && p.bpm >= 60 && p.bpm <= 180)) e.push('bpm must be 60-180');
  if (p.bpm_range != null && !(isRange(p.bpm_range, 60, 180) && p.bpm >= p.bpm_range[0] && p.bpm <= p.bpm_range[1])) e.push('bpm_range must be [lo, hi] within 60-180 and include bpm');
  if (p.key != null && !/^[A-G][#b]?$/.test(p.key)) e.push('key must be a note name: C, C#, Db ... B');
  if (p.scale != null && p.scale !== 'major' && p.scale !== 'minor') e.push('scale must be major or minor');
  if (!Array.isArray(p.arc) || !p.arc.length) e.push('arc must list the moods: [{ bar: 0, mood }, ...]');
  else p.arc.forEach((a, i) => {
    if (!a || !MOODS.includes(a.mood)) e.push(`arc[${i}].mood must be one of ${MOODS.join(', ')}`);
    const where = ['bar', 'drop', 'from_end', 'fraction'].filter((k) => a && a[k] != null);
    if (where.length !== 1) e.push(`arc[${i}] needs exactly one of bar, drop, from_end, fraction`);
    else if (where[0] === 'drop' ? a.drop !== true : !(typeof a[where[0]] === 'number' && a[where[0]] >= 0 && (where[0] !== 'fraction' || a.fraction <= 1))) e.push(`arc[${i}].${where[0]} is not valid`);
  });
  if (p.arc?.[0] && !(p.arc[0].bar === 0 || p.arc[0].fraction === 0)) e.push('arc[0] must start at bar 0');
  if (p.drop != null && !((typeof p.drop.bar === 'number' && p.drop.bar > 0) || (typeof p.drop.fraction === 'number' && p.drop.fraction > 0 && p.drop.fraction < 1))) e.push('drop must be { bar: n } or { fraction: 0-1 }');
  if (p.arc?.some((a) => a?.drop) && p.drop == null) e.push('arc uses the drop, but drop is not set');
  if (p.mix != null) {
    if (typeof p.mix !== 'object') e.push('mix must be { drums, music, space }');
    else for (const [k, v] of Object.entries(p.mix)) {
      if (!['drums', 'music', 'space'].includes(k)) e.push(`mix.${k} is not a mix control (drums, music, space)`);
      else if (!(typeof v === 'number' && v >= 0 && v <= 2)) e.push(`mix.${k} must be 0-2`);
    }
  }
  return e;
}

/**
 * The score a preset makes for a video `duration` seconds long: { score, music } where score goes
 * into Trailerkit.create({ score }) and music into the storyboard. Times land on bar lines.
 * `bpm` and `key` override the preset's (bpm is kept inside its bpm_range).
 */
export function scoreFromPreset(p, { duration, bpm, key } = {}) {
  const problems = validatePreset(p);
  if (problems.length) throw new Error(`preset ${p?.name ?? '?'}: ${problems.join('; ')}`);
  if (!(duration > 0)) throw new Error('a score needs the video\'s duration in seconds');
  let tempo = bpm ?? p.bpm;
  if (p.bpm_range) tempo = Math.min(p.bpm_range[1], Math.max(p.bpm_range[0], tempo));
  if (!(tempo >= 60 && tempo <= 180)) throw new Error('bpm must be 60-180');
  const BAR = (4 * 60) / tempo, bars = Math.floor(duration / BAR + 1e-6);
  const snap = (t) => +(Math.min(Math.max(0, Math.round(t / BAR)), Math.max(0, bars - 1)) * BAR).toFixed(3);
  let drop = null;
  if (p.drop) {
    const raw = p.drop.bar != null ? p.drop.bar * BAR : p.drop.fraction * duration;
    drop = raw < duration - BAR ? snap(raw) : null; // a video too short for it has no drop
    if (drop === 0) drop = null;
  }
  const at = (a) => a.bar != null ? snap(a.bar * BAR) : a.fraction != null ? snap(a.fraction * duration) : a.drop ? drop : snap(duration - Math.min(a.from_end, duration * 0.25)); // a short video keeps its resolve to the last quarter
  const sections = [];
  for (const a of p.arc) {
    const t = at(a);
    if (t == null) continue; // the drop was dropped
    const last = sections.at(-1);
    if (last && t <= last.at) { if (t === last.at) last.mood = a.mood; continue; }
    sections.push({ at: t, mood: a.mood });
  }
  if (!sections.length || sections[0].at !== 0) sections.unshift({ at: 0, mood: p.arc[0].mood });
  const score = { bpm: tempo, key: key ?? p.key ?? 'F', ...(p.scale ? { scale: p.scale } : {}), genre: p.genre, sections, ...(drop != null ? { drop } : {}), ...(p.mix ? { mix: { ...p.mix } } : {}) };
  const music = { mode: 'generate', preset: p.name, ...(p.band && p.pack ? { script: `packs/${p.pack}/${p.band}` } : {}), bpm: score.bpm, key: score.key, ...(score.scale ? { scale: score.scale } : {}), genre: score.genre, ...(drop != null ? { drop } : {}) };
  return { score, music };
}

// ---------------------------------------------------------------- reading packs

function readManifest(dir) {
  const f = join(dir, MANIFEST);
  if (!existsSync(f)) throw new Error(`no ${MANIFEST} in ${dir}`);
  try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${f} is not valid JSON: ${e.message}`); }
}

/** An installed pack: its manifest, folder and install record. */
function loadInstalled(dir) {
  const manifest = readManifest(dir);
  const rec = existsSync(join(dir, RECORD)) ? JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) : {};
  return { manifest, dir, record: rec };
}

/** Installed packs, by name: [{ name, version, kind, title, dir, styles, presets, license }]. Broken ones are skipped with an error. */
export function listPacks({ env = process.env } = {}) {
  const root = packsDir(env);
  if (!existsSync(root)) return [];
  const out = [];
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    if (name.startsWith('.') || !statSync(dir).isDirectory()) continue;
    try {
      const { manifest: m, record } = loadInstalled(dir);
      out.push({
        name: m.name, version: m.version, kind: m.kind, title: m.title, license: m.license, dir,
        styles: (m.styles ?? []).map((s) => ({ ...s, pack: m.name, dir })),
        presets: (m.presets ?? []).map((p) => ({ ...readPreset(dir, p.file), ...p, pack: m.name, dir })),
        licensed: record.license ? { provider: record.license.provider, key: maskKey(record.license.key), product: record.license.product_name ?? null } : null,
        installed_at: record.installed_at ?? null,
      });
    } catch (e) {
      out.push({ name, error: e.message, dir, styles: [], presets: [] });
    }
  }
  return out;
}

function readPreset(dir, file) {
  try { return JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch { return {}; }
}

/** Every installed premium style: [{ pack, name, title, summary, extends, css, js, skill, sample, limits, dir }]. */
export const installedStyles = (o) => listPacks(o).flatMap((p) => p.styles);
/** Every installed score preset (the preset's own fields, plus pack and dir). */
export const installedPresets = (o) => listPacks(o).flatMap((p) => p.presets);

/** A preset by name, from the installed packs. */
export function findPreset(name, o) {
  const all = installedPresets(o);
  const p = all.find((x) => x.name === name);
  if (!p) throw new Error(`No installed score preset "${name}"${all.length ? ` (installed: ${all.map((x) => x.name).join(', ')})` : '. Install a score pack with trailerkit pack add <zip>'}.`);
  return p;
}

// ---------------------------------------------------------------- install

/**
 * Reads a .zip into { path: Buffer }. Stored and deflated entries only (what every zip tool
 * writes); folders are skipped, and a path that would leave the pack is refused.
 */
export function unzip(buf) {
  const u32 = (o) => buf.readUInt32LE(o), u16 = (o) => buf.readUInt16LE(o);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (u32(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = u16(eocd + 10);
  let p = u32(eocd + 16), total = 0;
  const out = {};
  for (let n = 0; n < count; n++) {
    if (u32(p) !== 0x02014b50) throw new Error('corrupt zip (central directory)');
    const method = u16(p + 10), csize = u32(p + 20), usize = u32(p + 24), nlen = u16(p + 28), xlen = u16(p + 30), clen = u16(p + 32), off = u32(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (!safeRel(name)) throw new Error(`zip entry "${name}" would be written outside the pack`);
    total += usize;
    if (total > MAX_BYTES) throw new Error('the zip unpacks to more than 200 MB');
    if (u32(off) !== 0x04034b50) throw new Error(`corrupt zip (local header of ${name})`);
    const start = off + 30 + u16(off + 26) + u16(off + 28), data = buf.subarray(start, start + csize);
    if (method === 0) out[name] = Buffer.from(data);
    else if (method === 8) out[name] = inflateRawSync(data);
    else throw new Error(`zip entry ${name} uses compression method ${method}; re-zip it with deflate`);
    if (out[name].length !== usize) throw new Error(`corrupt zip (size of ${name})`);
  }
  return out;
}

/** Unpacks a zip buffer into a new temp folder and returns the folder that holds pack.json. */
function unzipToTemp(buf) {
  const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-pack-'));
  for (const [name, data] of Object.entries(unzip(buf))) {
    const f = join(tmp, ...name.split('/'));
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, data);
  }
  return { tmp, dir: packRoot(tmp) };
}

/** pack.json at the top, or inside the zip's single top folder. */
function packRoot(dir) {
  if (existsSync(join(dir, MANIFEST))) return dir;
  const kids = readdirSync(dir).filter((k) => !k.startsWith('.') && k !== '__MACOSX');
  if (kids.length === 1 && statSync(join(dir, kids[0])).isDirectory() && existsSync(join(dir, kids[0], MANIFEST))) return join(dir, kids[0]);
  throw new Error(`no ${MANIFEST} at the top of the pack`);
}

/** Resolves a source (folder, .zip, https URL of a .zip) to a folder with pack.json; cleanup() removes temp files. */
async function openSource(source, { fetch = globalThis.fetch } = {}) {
  if (/^https?:\/\//i.test(source)) {
    if (!/^https:\/\//i.test(source)) throw new Error('download packs over https');
    const res = await fetch(source, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`downloading ${source} failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('the download is larger than 200 MB');
    if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error(`${source} is not a zip file`);
    const { tmp, dir } = unzipToTemp(buf);
    return { dir, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
  }
  const p = resolve(source);
  if (!existsSync(p)) throw new Error(`No such pack: ${p}`);
  if (statSync(p).isDirectory()) return { dir: packRoot(p), cleanup() {} };
  const buf = readFileSync(p);
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error(`${p} is not a folder or a .zip`);
  const { tmp, dir } = unzipToTemp(buf);
  return { dir, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

/**
 * Installs a pack from a folder, a .zip or an https URL. A pack whose licensing says required
 * needs `key`; the key is checked with the provider once, here, and kept in the install record.
 * Returns { name, version, kind, title, dir, replaced, warnings, license }.
 */
export async function addPack(source, { key, env = process.env, fetch = globalThis.fetch, instanceName } = {}) {
  const src = await openSource(source, { fetch });
  try {
    const m = readManifest(src.dir);
    const { errors, warnings } = validatePack(m, src.dir);
    if (errors.length) throw new Error(`${m.name ?? 'the pack'} is not a valid pack:\n${errors.map((e) => '  - ' + e).join('\n')}`);
    const root = packsDir(env);
    // a style name must be unique across installed packs (the page names the style, not the pack)
    if (m.kind === 'style') {
      const taken = installedStyles({ env }).filter((s) => s.pack !== m.name && m.styles.some((x) => x.name === s.name));
      if (taken.length) throw new Error(`style "${taken[0].name}" is already installed by pack ${taken[0].pack}; remove that pack first`);
    }
    const cfg = licenseConfig(m, env);
    let license = null;
    if (key) license = await activateKey(m, String(key).trim(), { env, fetch, instanceName });
    else if (cfg.required) {
      const prev = existsSync(join(root, m.name, RECORD)) ? JSON.parse(readFileSync(join(root, m.name, RECORD), 'utf8')).license : null;
      if (prev && prev.provider === cfg.provider) license = prev; // an update of a pack that was licensed here
      else throw new Error(`${m.name} needs a license key: trailerkit pack add ${source} --key <your key> (it is in your purchase email)`);
    }
    // copy pack.json and the files it lists, nothing else, then swap it in
    mkdirSync(root, { recursive: true });
    const stage = mkdtempSync(join(root, `.${m.name}-`));
    try {
      for (const f of [MANIFEST, ...m.files]) {
        const to = join(stage, ...f.split('/'));
        mkdirSync(dirname(to), { recursive: true });
        cpSync(join(src.dir, ...f.split('/')), to);
      }
      writeFileSync(join(stage, RECORD), JSON.stringify({ source: /^https?:/i.test(source) ? source : resolve(source), installed_at: new Date().toISOString(), license }, null, 2) + '\n', { mode: 0o600 });
      const dest = join(root, m.name), replaced = existsSync(dest);
      if (replaced) rmSync(dest, { recursive: true, force: true });
      renameSync(stage, dest);
      return { name: m.name, version: m.version, kind: m.kind, title: m.title, dir: dest, replaced, warnings, license: license ? { provider: license.provider, key: maskKey(license.key), product: license.product_name ?? null } : null };
    } catch (e) {
      rmSync(stage, { recursive: true, force: true });
      throw e;
    }
  } finally {
    src.cleanup();
  }
}

/**
 * Removes an installed pack. If it was activated with a key, the activation is released with the
 * provider (so the key can be used on another machine); if that fails the pack is removed anyway.
 * Returns { name, dir, deactivated, note }.
 */
export async function removePack(name, { env = process.env, fetch = globalThis.fetch } = {}) {
  if (!NAME.test(String(name))) throw new Error(`"${name}" is not a pack name`);
  const dir = join(packsDir(env), name);
  if (!existsSync(join(dir, MANIFEST))) throw new Error(`No installed pack "${name}" in ${packsDir(env)}`);
  const { manifest, record } = loadInstalled(dir);
  let deactivated = false, note = null;
  if (record.license?.instance_id) {
    try { deactivated = await deactivateKey(manifest, record.license, { env, fetch }); }
    catch (e) { note = `the license activation could not be released (${e.message}); release it from your purchase account if you need it elsewhere`; }
  }
  rmSync(dir, { recursive: true, force: true });
  return { name, dir, deactivated, note };
}

// ---------------------------------------------------------------- what init installs

/**
 * The files init copies into a project for the installed packs: [[path under trailerkit/packs/, Buffer]].
 * Only pack.json and the files the pack lists; never the install record (it holds the key).
 */
export function packProjectFiles(o) {
  const out = [];
  for (const p of listPacks(o)) {
    if (p.error) continue;
    const m = readManifest(p.dir);
    for (const f of [MANIFEST, ...m.files]) {
      const from = join(p.dir, ...f.split('/'));
      if (existsSync(from)) out.push([`${m.name}/${f}`, readFileSync(from)]);
    }
  }
  return out;
}

/** The sections init and the MCP guide append to styles.md and music.md for the installed packs ('' if none). */
export function packSkillDocs(cli = 'trailerkit', o) {
  const packs = listPacks(o).filter((p) => !p.error);
  const styles = packs.flatMap((p) => p.styles), presets = packs.flatMap((p) => p.presets);
  let stylesMd = '', musicMd = '';
  if (styles.length) {
    stylesMd = `\n\n## Premium styles (installed packs)\n\nThese styles come from packs installed on this machine (\`${cli} pack list\`). Use one exactly like a built-in style: put its name in the storyboard and pass it to \`Trailerkit.create({ style })\`. Its files are in \`trailerkit/packs/\` (copied there by init); load its CSS after the runtime's and its script after \`trailerkit.js\`, before \`create()\`. The pack's files are licensed to the user: don't paste them into other projects or publish them (\`trailerkit/.gitignore\` leaves \`packs/\` out of git).\n\n| Style | Pack | Feels like | Builds on |\n| --- | --- | --- | --- |\n` +
      styles.map((s) => `| \`${s.name}\` | ${s.pack} | ${s.summary} | \`${s.extends ?? 'classic'}\` |`).join('\n') + '\n';
    for (const s of styles) {
      const at = (f) => `packs/${s.pack}/${f}`;
      let body = '';
      try { body = readFileSync(join(s.dir, ...s.skill.split('/')), 'utf8').replace(/\r\n/g, '\n').replace(/^#\s+.*\n+/, '').trim(); } catch { body = '(the pack\'s notes for this style are missing)'; }
      stylesMd += `\n## ${s.name} (${s.pack})\n\nIn the page's head, after the runtime:\n\n\`\`\`html\n<link rel="stylesheet" href="${at(s.css)}">\n<script src="${at(s.js)}"></script>\n\`\`\`\n\n` +
        (s.sample ? `A complete sample page: \`trailerkit/${at(s.sample)}\` (read it before building).\n\n` : '') + body + '\n';
    }
  }
  if (presets.length) {
    musicMd = `\n\n## Score presets (installed packs)\n\nThese presets come from score packs installed on this machine. A preset is a set of parameters for trailerkit's own generated score (genre, tempo, key, the mood arc, the drop and the band's balance); it is not a recording. Print the score for a video of a given length and paste it into the page:\n\n\`\`\`sh\n${cli} pack score <preset> --duration <video seconds>\n\`\`\`\n\nIt prints the \`score\` object for \`Trailerkit.create({ score })\` and the storyboard \`music\` block. Put the big moments on its \`drop\` and section times. \`--bpm\` moves the tempo within the preset's range.\n\n| Preset | Pack | Genre | Tempo | Feels like |\n| --- | --- | --- | --- | --- |\n` +
      presets.map((p) => `| \`${p.name}\` | ${p.pack} | ${p.genre} | ${p.bpm} bpm${p.bpm_range ? ` (${p.bpm_range[0]}-${p.bpm_range[1]})` : ''} | ${p.summary} |`).join('\n') + '\n';
    const banded = presets.filter((p) => p.band);
    if (banded.length) musicMd += `\nSome presets play a band of their pack's own: its instruments and arrangements are in a script that registers the band (\`Trailerkit.defineBand\`). Load that script in the page's head after \`trailerkit.js\`, or the score can't render (\`pack score\` prints the line too):\n\n` +
      banded.map((p) => `- \`${p.name}\`: \`<script src="packs/${p.pack}/${p.band}"></script>\``).join('\n') + '\n';
  }
  return { 'styles.md': stylesMd, 'music.md': musicMd };
}

/** Plain-text summary of the installed packs, for `pack list` and the MCP tool. */
export function describePacks(packs, { duration } = {}) {
  if (!packs.length) return 'No packs installed. Packs are optional premium styles and score presets: trailerkit pack add <zip|folder|url> [--key KEY].';
  const lines = [];
  for (const p of packs) {
    if (p.error) { lines.push(`${p.name}  (broken: ${p.error})`); continue; }
    lines.push(`${p.name} ${p.version}  ${p.title}  [${p.kind}${p.licensed ? `, licensed via ${p.licensed.provider} ${p.licensed.key}` : ''}]`);
    for (const s of p.styles) lines.push(`  style  ${s.name.padEnd(14)} ${s.summary} (builds on ${s.extends ?? 'classic'})`);
    for (const r of p.presets) {
      lines.push(`  score  ${r.name.padEnd(14)} ${r.genre}, ${r.bpm} bpm, ${r.key ?? 'F'} ${r.scale ?? 'major'}: ${r.summary}`);
      if (duration) lines.push(`         score: ${JSON.stringify(scoreFromPreset(r, { duration }).score)}`);
    }
  }
  return lines.join('\n');
}
