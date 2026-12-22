// `trailerkit motion`: turns a captured animation into rows for reel.motion().
//   reanimate's spec.md          the Timeline table (one row per element per property), and the
//                                Structure table to look up selectors
//   reanimate's inspect.json     the CSS and Web Animations API animations it recorded: exact
//                                delays, durations, keyframes and easings
//   a JSON list of rows          checked and passed through
// Rows are { sel, prop, from, to, delay, dur, ease } in seconds, written as
// window.TRAILERKIT_MOTION = { <name>: { trigger, source, rows } } (motion.js), like the beat and voice maps.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// the runtime's own easing (pure functions), so the converter accepts exactly what reel.motion() does
let RT = null;
function runtime() {
  if (!RT) { const w = {}; new Function('window', readFileSync(join(ROOT, 'runtime', 'trailerkit.js'), 'utf8'))(w); RT = w.Trailerkit; }
  return RT;
}
// GSAP ease names (power2.out, expo.inOut, back.out(1.7), elastic.out(1, 0.5), none): checked in the page
const GSAP_EASE = /^(none|linear|power[0-4]|quad|cubic|quart|quint|strong|sine|expo|circ|back|elastic|bounce)(\.(in|out|inOut))?(\([\d.,\s]*\))?$/i;

/** An ease as reel.motion() takes it, or throws. Strings from a spec table are tidied first. */
export function checkEase(e, where = '') {
  if (e == null || e === '') return 'linear';
  if (typeof e === 'object') { runtime().spring(e); return e; }
  const s = String(e).trim();
  if (GSAP_EASE.test(s)) return s;
  runtime().ease(s, 1); // throws on anything it can't read
  return s;
}

const num = (v) => (typeof v === 'number' ? v : /^-?[\d.]+(e-?\d+)?$/i.test(String(v).trim()) ? +v : String(v).trim());
const round = (v) => Math.round(v * 10000) / 10000;

/** Split at commas outside brackets: "0→1, cubic-bezier(.2,.8,.2,1)" -> two parts. */
function splitTop(s) {
  const out = []; let depth = 0, cur = '';
  for (const c of String(s)) {
    if (c === '(') depth++; else if (c === ')') depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const clean = (s) => String(s ?? '').replace(/`/g, '').replace(/\*\*/g, '').trim();
const isQ = (s) => /\?/.test(s);

/** "200", "200 ms", "0.2s", "~200" -> seconds; `unit` is the column's (ms by default, as reanimate's template). */
function seconds(cell, unit = 'ms') {
  const s = clean(cell).replace(/^[~≈]/, '');
  if (!s || s === '–' || s === '-' || s === '—') return 0;
  const m = /^(-?[\d.]+)\s*(ms|s)?\b/i.exec(s);
  if (!m) throw new Error(`"${cell}" is not a time`);
  const u = (m[2] || unit).toLowerCase();
  return round(u === 'ms' ? +m[1] / 1000 : +m[1]);
}

/** An easing cell from a spec table: "cubic-bezier(.16,1,.3,1)", "easeOutExpo", "ease-out (approx.)", "spring 300/20", "spring, overshoot 10 %, settles in 600 ms". */
function easeCell(cell) {
  const s = clean(cell);
  if (/^spring/i.test(s) && !/^spring\(/i.test(s)) {
    const n = (re) => { const m = re.exec(s); return m ? +m[1] : undefined; };
    const stiffness = n(/stiffness\D*?([\d.]+)/i), damping = n(/damping\D*?([\d.]+)/i), mass = n(/mass\D*?([\d.]+)/i);
    const slash = /spring\s+([\d.]+)\s*\/\s*([\d.]+)/i.exec(s);
    if (slash) return { stiffness: +slash[1], damping: +slash[2] };
    if (stiffness != null || damping != null) return { stiffness, damping, mass };
    const os = n(/overshoot\D*?([\d.]+)\s*%/i), st = /settles?\D*?([\d.]+)\s*(ms|s)\b/i.exec(s);
    if (os != null || st) return { overshoot: (os ?? 0) / 100, settle: st ? (st[2].toLowerCase() === 'ms' ? +st[1] / 1000 : +st[1]) : undefined };
    throw new Error(`can't read the spring "${s}"; write it as spring(stiffness, damping, mass)`);
  }
  // the first form that reads: the whole cell, the cell before a note in brackets or after a dash, its first word
  const tries = [s, s.replace(/\s*\((?![^)]*,)[^)]*\)\s*$/, ''), s.split(/\s+[–—-]\s+|\s{2,}/)[0], s.split(/\s+/)[0]];
  for (const t of tries) { try { return checkEase(t); } catch {} }
  throw new Error(`unknown easing "${s}"`);
}

/** Markdown tables in a document: [{ header: [...], rows: [[...]] }]. Rows of dashes are skipped. */
function tables(md) {
  const out = []; let cur = null;
  for (const line of md.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('|')) { cur = null; continue; }
    const cells = t.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) continue;
    if (!cur) { cur = { header: cells.map((c) => clean(c).toLowerCase()), rows: [] }; out.push(cur); } else cur.rows.push(cells);
  }
  return out;
}

/**
 * Rows from reanimate's spec.md: its Timeline table (| # | element | property | from → to | start ms |
 * duration ms | easing | stagger / repeat | source |). Several properties in one row ("opacity,
 * translateY" with "0→1, 30px→0") become one row each; "same" easing repeats the row above's.
 */
export function fromSpecMd(md) {
  const warnings = [], errors = [];
  const all = tables(md);
  // Structure table: element -> the reference's selector ("heading / h1#hero-h → .hero h1")
  const selOf = {};
  for (const t of all.filter((t) => t.header.some((h) => /selector/.test(h)) && t.header.some((h) => /element/.test(h)))) {
    const ei = t.header.findIndex((h) => /element/.test(h)), si = t.header.findIndex((h) => /selector/.test(h));
    for (const r of t.rows) {
      let left = clean(r[si]).split(/→|->/)[0].trim();
      if (/\s\/\s/.test(left)) left = left.split(/\s\/\s/).pop().trim();
      if (left && clean(r[ei])) selOf[clean(r[ei])] = left;
    }
  }
  const tl = all.find((t) => t.header.some((h) => /^prop/.test(h)) && t.header.some((h) => /from/.test(h)));
  if (!tl) throw new Error('no Timeline table found: expected a table with element, property, from → to, start, duration and easing columns (reanimate\'s spec.md)');
  const col = (re) => tl.header.findIndex((h) => re.test(h));
  const c = { id: col(/^#$/), el: col(/^(element|target|el)\b/), prop: col(/^prop/), fromTo: col(/from/), start: col(/^(start|delay|begin|at)\b/), dur: col(/^dur/), ease: col(/^eas/), stagger: col(/stagger|repeat/), source: col(/^source/) };
  for (const k of ['el', 'prop', 'fromTo', 'start', 'dur']) if (c[k] < 0) throw new Error(`the Timeline table has no ${k === 'fromTo' ? 'from → to' : k === 'el' ? 'element' : k} column`);
  const unit = (i) => (/\(?\bs\)?$/.test(tl.header[i]) && !/ms/.test(tl.header[i]) ? 's' : 'ms');
  const rows = []; let lastEase = 'linear';
  tl.rows.forEach((r, i) => {
    const id = c.id >= 0 ? clean(r[c.id]) : String(i + 1), el = clean(r[c.el]), where = `row ${id} (${el})`;
    const props = splitTop(clean(r[c.prop])), pairs = splitTop(clean(r[c.fromTo]));
    if (!el || !props.length) return;
    if (/:/.test(props.join('')) || /^(canvas|webgl|three|gl)\b/i.test(el)) { warnings.push(`${where}: a canvas/WebGL channel, not a DOM property; rebuild it in the page and drive it with reel.onFrame`); return; }
    const cells = [r[c.start], r[c.dur], r[c.ease] ?? '', r[c.fromTo]].map(clean);
    if (cells.some(isQ)) { errors.push(`${where} still has a "?": read the frames and fill it in before converting`); return; }
    let delay, dur, ease;
    try { delay = seconds(r[c.start], unit(c.start)); dur = seconds(r[c.dur], unit(c.dur)); } catch (e) { errors.push(`${where}: ${e.message}`); return; }
    const ec = c.ease >= 0 ? clean(r[c.ease]) : '';
    try { ease = !ec || /^(same|″|"|〃|ditto)/i.test(ec) ? lastEase : easeCell(ec); lastEase = ease; } catch (e) { errors.push(`${where}: ${e.message}`); return; }
    const extra = {}, st = c.stagger >= 0 ? clean(r[c.stagger]) : '';
    const sm = /(?:each|every|per|stagger)\D*?([\d.]+)\s*(ms|s)?\b/i.exec(st);
    if (sm) extra.stagger = round((sm[2] || 'ms').toLowerCase() === 'ms' ? +sm[1] / 1000 : +sm[1]);
    if (/infinite|loops?\b|∞|forever/i.test(st)) extra.repeat = -1;
    else { const rm = /(?:repeat|×|x)\s*(\d+)/i.exec(st); if (rm) extra.repeat = +rm[1]; }
    if (/alternate|yoyo|back and forth/i.test(st)) extra.yoyo = true;
    if (pairs.length !== props.length && pairs.length !== 1) { errors.push(`${where}: ${props.length} properties but ${pairs.length} from → to values`); return; }
    props.forEach((p, k) => {
      const pair = pairs[pairs.length === 1 ? 0 : k], [from, to] = pair.split(/\s*(?:→|->)\s*/);
      if (to == null) { errors.push(`${where}: "${pair}" is not "from → to"`); return; }
      rows.push({ sel: selOf[el] ?? el, prop: p, from: num(from), to: num(to), delay, dur, ease, ...extra, ...(st && !sm && !extra.repeat && !extra.yoyo && st !== '–' && st !== '-' ? { note: st } : {}) });
    });
  });
  if (errors.length) throw new Error(`spec.md can't be converted yet:\n${errors.map((e) => '  ' + e).join('\n')}`);
  const name = /^#\s+(.+?)\s+motion spec/im.exec(md)?.[1]?.trim();
  const trigger = /^Trigger:\s*(.+)$/im.exec(md)?.[1]?.split('|')[0].trim();
  const source = /^Target:\s*(.+?)(?:\s{2,}Viewport:.*)?$/im.exec(md)?.[1]?.trim();
  return { name, trigger, source, rows, warnings };
}

/** A selector from reanimate's element description ("h1#hero-h", "div.hero__actions", "a.btn.btn--ghost"). */
const descSel = (d) => { const id = /#([\w-]+)/.exec(d); return id ? '#' + id[1] : d; };

/**
 * Rows from reanimate's inspect.json (`capture.ts` output): every CSS animation, CSS transition and
 * Web Animations API animation it saw, with their exact timing and keyframes. A keyframe list
 * becomes one row per property per segment, each with its keyframe's easing.
 */
export function fromInspect(j, capture = null) {
  const warnings = [], rows = [];
  const anims = (j.animations ?? []).filter((a) => a && a.timing && a.keyframes?.length);
  if (!anims.length) throw new Error('inspect.json has no animations. CSS transitions show only while they run: capture a hover with --trigger hover and read the frames into spec.md instead');
  // the same animation on elements that share a description: the nth match, in document order
  const seen = new Map(), count = new Map();
  for (const a of anims) { const k = descSel(a.target) + '\u0000' + a.name; count.set(k, (count.get(k) ?? 0) + 1); }
  for (const a of anims) {
    if (!a.target) { warnings.push(`${a.kind} ${a.name}: no target element, skipped`); continue; }
    if (a.timeline && a.timeline !== 'DocumentTimeline') { warnings.push(`${a.target} ${a.name}: driven by scroll (${a.timeline}), not time; it plays as a time tween here, placed where the video scrolls it`); }
    const sel = descSel(a.target), key = sel + '\u0000' + a.name, nth = count.get(key) > 1 ? (seen.set(key, (seen.get(key) ?? -1) + 1), seen.get(key)) : undefined;
    const T = a.timing, D = +T.duration / 1000, base = +(T.delay ?? 0) / 1000;
    if (!(D >= 0)) { warnings.push(`${a.target} ${a.name}: duration "${T.duration}" is not a time, skipped`); continue; }
    const kfs = a.keyframes, props = [...new Set(kfs.flatMap((k) => Object.keys(k).filter((p) => !['offset', 'easing', 'composite', 'computedOffset'].includes(p))))];
    const iters = T.iterations == null || T.iterations === 'Infinity' ? Infinity : +T.iterations;
    const outer = T.easing && T.easing !== 'linear' ? T.easing : null;
    for (const p of props) {
      const ks = kfs.filter((k) => k[p] !== undefined).sort((x, y) => (x.offset ?? 0) - (y.offset ?? 0));
      if (ks.length < 2) { warnings.push(`${a.target} ${a.name}: ${p} has one keyframe (the other is the element's own style), skipped; add the row by hand`); continue; }
      if (outer && ks.length > 2) warnings.push(`${a.target} ${a.name}: ${p} has ${ks.length} keyframes under a ${outer} timing function; each segment keeps its own easing, so it is close, not exact`);
      for (let i = 0; i + 1 < ks.length; i++) {
        const o0 = ks[i].offset ?? 0, o1 = ks[i + 1].offset ?? 1, dur = round((o1 - o0) * D);
        const kfe = ks[i].easing && ks[i].easing !== 'linear' ? ks[i].easing : null;
        const row = { sel, prop: p, from: num(ks[i][p]), to: num(ks[i + 1][p]), delay: round(base + o0 * D), dur, ease: checkEase(kfe ?? (ks.length === 2 ? outer : null) ?? 'linear') };
        if (nth != null) row.nth = nth;
        if (iters > 1) { row.repeat = iters === Infinity ? -1 : iters - 1; if (D - dur > 1e-6) row.repeatDelay = round(D - dur); }
        if (/alternate/.test(T.direction ?? '') && iters > 1) { if (ks.length === 2) row.yoyo = true; else warnings.push(`${a.target} ${a.name}: alternate direction over ${ks.length} keyframes is not reproduced`); }
        if (base > 0 && !/both|backwards/.test(T.fill ?? 'none')) row.hold = false;
        rows.push(row);
      }
    }
  }
  return { name: undefined, trigger: capture?.trigger, source: capture?.url ?? j.url, rows, warnings };
}

/** Rows given as JSON: checked, with their eases read the way the runtime reads them. */
export function checkRows(rows) {
  if (!Array.isArray(rows)) throw new Error('expected a list of rows');
  const warnings = [];
  rows.forEach((r, i) => {
    if (!r || typeof r !== 'object') throw new Error(`row ${i} is not an object`);
    if (r.sel == null || r.prop == null || r.to === undefined) throw new Error(`row ${i} needs sel, prop and to`);
    for (const k of ['delay', 'dur', 'stagger', 'repeatDelay']) if (r[k] != null && !Number.isFinite(+r[k])) throw new Error(`row ${i}: ${k} must be seconds`);
    if (+r.dur > 30) warnings.push(`row ${i} (${r.sel} ${r.prop}) lasts ${r.dur} s: times are in seconds, not milliseconds`);
    r.ease = checkEase(r.ease, `row ${i}`);
  });
  return warnings;
}

/**
 * Reads a capture: a spec.md, an inspect.json, a JSON list of rows (or { rows }, or { name: { rows } }),
 * or a reanimate capture folder (its spec.md, else ref/inspect.json, else inspect.json).
 * Returns { motions: { name: { trigger, source, rows } }, warnings }.
 */
export function readMotion(path, { name } = {}) {
  let p = resolve(path);
  if (!existsSync(p)) throw new Error(`not found: ${p}`);
  if (statSync(p).isDirectory()) {
    const pick = ['spec.md', join('ref', 'inspect.json'), 'inspect.json'].map((f) => join(p, f)).find((f) => existsSync(f));
    if (!pick) throw new Error(`${p} has no spec.md or inspect.json`);
    name ??= basename(p); p = pick;
  }
  // .reanimate/<name>/spec.md and .reanimate/<name>/ref/inspect.json are named after <name>
  const folder = basename(dirname(p)) === 'ref' ? basename(dirname(dirname(p))) : basename(dirname(p));
  const fallback = /^(spec|inspect)$/i.test(basename(p, extname(p))) ? folder : basename(p, extname(p));
  const text = readFileSync(p, 'utf8');
  let res;
  if (/\.md$/i.test(p)) res = fromSpecMd(text);
  else {
    const j = JSON.parse(text);
    if (Array.isArray(j?.animations)) {
      const cap = join(dirname(p), 'capture.json');
      res = fromInspect(j, existsSync(cap) ? JSON.parse(readFileSync(cap, 'utf8')) : null);
    } else if (Array.isArray(j) || Array.isArray(j?.rows)) {
      const rows = Array.isArray(j) ? j : j.rows;
      res = { rows, trigger: j.trigger, source: j.source, warnings: checkRows(rows) };
    } else if (j && typeof j === 'object' && Object.values(j).every((v) => Array.isArray(v?.rows))) {
      const warnings = [];
      for (const v of Object.values(j)) warnings.push(...checkRows(v.rows));
      return { motions: j, warnings };
    } else throw new Error(`${p}: expected reanimate's inspect.json, a list of rows, or { rows }`);
  }
  const key = name ?? res.name ?? fallback;
  return { motions: { [key]: { ...(res.trigger ? { trigger: res.trigger } : {}), ...(res.source ? { source: res.source } : {}), rows: res.rows } }, warnings: res.warnings };
}

/** The motions already in a motion.js (or .json), so a new capture is added next to them. */
export function readMotionFile(path) {
  if (!existsSync(path)) return {};
  const src = readFileSync(path, 'utf8'), i = src.indexOf('=');
  return JSON.parse(/\.json$/i.test(path) ? src : src.slice(i + 1).trim().replace(/;\s*$/, ''));
}

/** Writes motions into `out` (merged with the ones it holds; same names are replaced). Returns all of them. */
export function writeMotion(out, motions) {
  const all = { ...readMotionFile(out), ...motions };
  mkdirSync(dirname(resolve(out)), { recursive: true });
  const json = JSON.stringify(all, null, 1);
  writeFileSync(out, /\.json$/i.test(out) ? json + '\n'
    : `// Captured motion for trailerkit (trailerkit motion). Times in seconds. In the page: reel.motion(window.TRAILERKIT_MOTION.<name>, at, { map }).\nwindow.TRAILERKIT_MOTION = ${json};\n`);
  return all;
}

/** A short summary for the CLI. */
export function describeMotion(motions) {
  const out = [];
  for (const [name, m] of Object.entries(motions)) {
    const end = Math.max(0, ...m.rows.map((r) => (+r.delay || 0) + (+r.dur || 0)));
    out.push(`${name}: ${m.rows.length} rows over ${end.toFixed(2)} s${m.trigger ? `, trigger ${m.trigger}` : ''}${m.source ? `, from ${m.source}` : ''}`);
    for (const r of m.rows) {
      const ease = typeof r.ease === 'object' ? `spring(${Object.entries(r.ease).filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`).join(', ')})` : r.ease;
      out.push(`  ${String(r.delay ?? 0).padStart(6)} s  ${String(r.dur ?? '').padEnd(6)} ${r.sel}${r.nth != null ? `[${r.nth}]` : ''} ${r.prop}: ${r.from ?? '(current)'} → ${r.to}  ${ease}${r.repeat ? `  repeat ${r.repeat}` : ''}${r.stagger ? `  stagger ${r.stagger}` : ''}`);
    }
  }
  return out.join('\n');
}
