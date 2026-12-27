// Footage in the studio (studio/AGENTIC.md §6): real video clips on the timeline next to the page's
// scenes. "Import footage" (the timeline toolbar, or a video file dropped on the timeline) uploads the
// file to the page's media/ folder (PUT /api/media) and inserts it at the playhead, full length. The
// timeline draws media clips in their own colour with frames from the file (GET /api/media/thumbs);
// the inspector shows the file, its length, its fit and speed. In the preview the page's runtime plays
// a media clip's own <video> (api.studio.live while the studio's clock runs), with its sound, so the
// footage is heard in preview as in the render; the music ducks under it a little, as it is mixed.
// The shared files only call in: mountFootage() from app.js, and three hooks (mediaColor,
// mediaStrip, mediaView) that timeline.js and inspector.js use when a clip has "media".
import { state, on, emit, FPS, clamp, clock, secs } from './state.js';
import { layout, splitAt, mediaAt, mediaDurations, isMediaClip, CLIP_MIN, SPEED_MIN, SPEED_MAX, MEDIA_EXT } from './edit.js';
import { numField } from './inspector.js';
import { icon } from './icons.js';
import { h, toast, announce } from './ui.js';

/** The colour of footage on the timeline: a cool cyan, apart from every scene role's colour. */
export const MEDIA_COLOR = '#40c4ff';
export const mediaName = (path) => String(path ?? '').split('/').pop();

const S = state;
const files = new Map();      // path → { duration, width, height, hasAudio, bytes }
const strips = new Map();     // path → { every, frames: [{ t, img, ok }] } | { pending: Promise }
let ctx = null, lastStudio = null, lastLive = null;

/** What the studio knows of a media file: { duration, width, height, hasAudio } or null. */
export const mediaInfo = (path) => files.get(path) || null;

/** The files in media/ (GET /api/media): their lengths go to the trims, their frames to the timeline. */
export async function refreshMedia() {
  let list;
  try { const res = await fetch('/api/media', { cache: 'no-store' }); if (!res.ok) return; list = (await res.json()).files || []; } catch { return; }
  for (const f of list) {
    if (!(f.duration > 0)) continue;
    files.set(f.path, f); mediaDurations.set(f.path, f.duration);
  }
  emit('media');
}

/**
 * Upload a video file (a File or Blob) to media/, with progress in a toast. Resolves with the
 * server's { path, duration, width, height, hasAudio }; rejects with a readable error.
 */
export function uploadMedia(file) {
  const ext = (/\.([^.]+)$/.exec(file.name || '') || [])[1]?.toLowerCase();
  if (!MEDIA_EXT.includes(ext)) return Promise.reject(new Error(`${file.name || 'That file'} is not a video the studio can play (${MEDIA_EXT.map((x) => '.' + x).join(', ')})`));
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', `/api/media?name=${encodeURIComponent(file.name)}`);
    x.setRequestHeader('Content-Type', file.type && /^video\//.test(file.type) ? file.type : 'application/octet-stream');
    const id = 'upload-' + file.name;
    let last = 0;
    x.upload.onprogress = (e) => {
      if (!e.lengthComputable || performance.now() - last < 150) return; last = performance.now();
      toast(`Importing ${file.name}`, { id, detail: `${Math.round((e.loaded / e.total) * 100)} % of ${(e.total / 1048576).toFixed(1)} MB`, timeout: 0 });
    };
    x.onload = () => {
      let body = null; try { body = JSON.parse(x.responseText); } catch { /* not JSON */ }
      toast(`Importing ${file.name}`, { id, timeout: 1 });
      if (x.status !== 200) return no(new Error(body?.error || `the studio server answered ${x.status}`));
      files.set(body.path, body); mediaDurations.set(body.path, body.duration);
      ok(body);
    };
    x.onerror = () => { toast(`Importing ${file.name}`, { id, timeout: 1 }); no(new Error('Can\u2019t reach the studio server. Is it still running?')); };
    x.send(file);
  });
}

/**
 * Where an imported clip goes for the playhead at T: { clips, position } (0-based). Inside a clip,
 * that clip is split at T and the footage goes between the halves; on a cut, at the cut; at the end
 * (or past it), last.
 */
export function placeAt(clips, native, T) {
  const lay = layout(clips, native), D = lay.length ? lay.at(-1).start + lay.at(-1).len : 0;
  if (!lay.length || T >= D - 1 / FPS) return { clips: [...clips], position: clips.length };
  if (T <= 1e-6) return { clips: [...clips], position: 0 };
  const k = lay.findIndex((c) => T < c.start + c.len - 1e-9);
  const c = lay[k];
  if (T - c.start < 1 / FPS) return { clips: [...clips], position: k };
  if (c.start + c.len - T < 1 / FPS) return { clips: [...clips], position: k + 1 };
  const r = splitAt(clips, native, T);
  return r ? { clips: r.clips, position: r.index } : { clips: [...clips], position: k + 1 };
}

/** Import a file and put it on the timeline at the playhead, whole. */
async function importFile(file) {
  if (!ctx) return;
  let up;
  try { up = await uploadMedia(file); } catch (e) { toast(`Could not import ${file.name || 'the file'}`, { kind: 'error', detail: e.message, timeout: 8000 }); return; }
  const native = ctx.native(), cl = ctx.clips();
  const { clips, position } = placeAt(cl, native, S.time);
  const clip = { media: up.path, scene: null, in: 0, out: up.duration, speed: 1, fit: 'contain' };
  clips.splice(position, 0, clip);
  if (ctx.commit(clips, { label: `Imported ${mediaName(up.path)}`, select: [position] })) {
    const at = layout(clips, native)[position].start;
    ctx.seek(at);
    toast(`Imported ${mediaName(up.path)}`, { kind: 'success', detail: `${up.duration.toFixed(2)} s, ${up.width}×${up.height}${up.hasAudio ? ', with sound' : ', no sound'} · clip ${position + 1}`, timeout: 3600 });
    announce(`Imported ${mediaName(up.path)} as clip ${position + 1}`);
  }
  loadStrip(up.path);
  emit('media');
}

/** Pick files with the system dialog. */
function pickFiles() {
  const input = h('input', { type: 'file', accept: MEDIA_EXT.map((x) => '.' + x).join(',') + ',video/*', multiple: true, style: { display: 'none' } });
  input.addEventListener('change', async () => { for (const f of input.files) await importFile(f); input.remove(); });
  document.body.append(input); input.click();
}

// ---------------------------------------------------------------- the timeline's frames of a file

const everyFor = (d) => clamp(Math.round((d / 90) * 4) / 4, 0.25, 5);
function loadStrip(path) {
  if (strips.has(path)) return strips.get(path);
  const info = files.get(path);
  const every = everyFor(info?.duration || 10);
  const entry = { every, frames: [], pending: null };
  strips.set(path, entry);
  entry.pending = fetch(`/api/media/thumbs?path=${encodeURIComponent(path)}&every=${every}&w=160`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d) { strips.delete(path); return; }
      if (d.duration > 0 && !files.has(path)) { files.set(path, d); mediaDurations.set(path, d.duration); }
      entry.frames = d.urls.map((u) => { const img = new Image(); const f = { t: u.t, img, ok: false }; img.decoding = 'async'; img.onload = () => { f.ok = true; ctx?.redraw(); }; img.src = u.url; return f; });
    }).catch(() => strips.delete(path));
  return entry;
}

/**
 * Draws a media clip's filmstrip (timeline.js's filmstrip(), for a clip with "media"): frames of the
 * file at the times the clip shows there. Returns true when it drew.
 */
export function mediaStrip(g, r, x0, y, wpx, fh, aspect = 16 / 9) {
  const c = r.c, info = files.get(c.media), st = loadStrip(c.media);
  const ar = info?.width && info?.height ? info.width / info.height : aspect, tw = Math.max(20, fh * ar);
  g.fillStyle = '#0b2a31'; g.fillRect(x0, y, wpx, fh);
  const span = Math.max(1, r.x1 - r.x0);
  for (let x = x0, k = 0; x < x0 + wpx; x += tw, k++) {
    const T = c.start + (Math.min(span, (k + 0.5) * tw) / span) * c.len, t = c.in + (T - c.start) * c.speed;
    const f = nearest(st.frames, t);
    if (f?.ok && Math.abs(f.t - t) <= st.every) { g.globalAlpha = 0.94; g.drawImage(f.img, Math.round(x), y, Math.ceil(tw), fh); g.globalAlpha = 1; }
    else { g.fillStyle = 'rgba(64,196,255,.08)'; g.fillRect(Math.round(x) + 1, y + 2, Math.round(tw) - 2, fh - 4); }
    g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(Math.round(x + tw) - 1, y, 1, fh);
  }
  // sprocket holes: footage at a glance, even before its frames are in
  g.fillStyle = 'rgba(0,0,0,.5)';
  for (let x = x0 + 4; x < x0 + wpx - 4; x += 9) { g.fillRect(Math.round(x), y + 2, 4, 3); g.fillRect(Math.round(x), y + fh - 5, 4, 3); }
  return true;
}
const nearest = (list, t) => { let best = null; for (const f of list) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f; return best; };

// ---------------------------------------------------------------- the inspector of a media clip

/**
 * The inspector's view of media clip k (inspector.js's clipView() for a clip with "media"): the
 * file, its length and size, its fit, and its timing in seconds of the file. Sets insp.fields so the
 * inspector's update() keeps the numbers current.
 */
export function mediaView(insp, k) {
  const lay = insp.hooks.layout(), c = lay[k], info = files.get(c.media), max = info?.duration ?? Infinity;
  const sub = h('div.insp-sub'), tags = h('div.tags');
  const head = h('div.insp-head',
    h('div.insp-kicker', h('span.role-dot', { style: { background: MEDIA_COLOR } }), 'footage', h('span', { style: { color: 'var(--ink5)' } }, '·'), `clip ${k + 1} of ${lay.length}`),
    h('div.insp-title', h('span', { title: c.media }, mediaName(c.media))), sub, tags);
  const cur = () => insp.hooks.layout()[k];
  const live = (x) => insp.hooks.liveClip(k, x), commit = (x) => insp.hooks.commitClip(k, x);
  const fIn = numField({ label: 'In', value: c.in, min: 0, max: c.out - CLIP_MIN, aria: 'In point, seconds of the file', onLive: (v) => live({ ...cur(), in: v }), onCommit: (v) => commit({ ...cur(), in: clamp(v, 0, cur().out - CLIP_MIN) }) });
  const fOut = numField({ label: 'Out', value: c.out, min: c.in + CLIP_MIN, max, aria: 'Out point, seconds of the file', onLive: (v) => live({ ...cur(), out: v }), onCommit: (v) => commit({ ...cur(), out: clamp(v, cur().in + CLIP_MIN, max) }) });
  const fLen = numField({ label: 'Dur', value: c.len, min: CLIP_MIN, aria: 'Duration in the video', onLive: (v) => { const x = cur(); live({ ...x, out: Math.min(max, x.in + v * x.speed) }); }, onCommit: (v) => { const x = cur(); commit({ ...x, out: clamp(x.in + v * x.speed, x.in + CLIP_MIN, max) }); } });
  const fSpd = numField({ label: 'Speed', value: c.speed, unit: '×', step: 0.05, min: SPEED_MIN, max: SPEED_MAX, fmt: (v) => v.toFixed(2), parse: (s) => +String(s).replace(/[x×]/gi, ''), aria: 'Speed', onLive: (v) => live({ ...cur(), speed: v }), onCommit: (v) => commit({ ...cur(), speed: v }) });
  const presets = [0.5, 1, 1.5, 2].map((s) => h('button.chip', { type: 'button', 'aria-pressed': Math.abs(c.speed - s) < 1e-6 ? 'true' : 'false', onclick: () => commit({ ...cur(), speed: s }) }, `${s}×`));
  insp.fields = { fIn, fOut, fLen, fSpd, presets, k, sub, tags, beat: null };
  const fits = ['contain', 'cover'].map((f) => h('button.chip', { type: 'button', 'data-fit': f, 'aria-pressed': (c.fit || 'contain') === f ? 'true' : 'false', 'data-tip': f === 'contain' ? 'The whole frame, on black' : 'Fill the frame, cropping the edges', onclick: () => commit({ ...cur(), fit: f }) }, f === 'contain' ? 'Fit' : 'Fill'));
  const muted = !!S.edit?.mute?.media;
  const sw = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': muted ? 'false' : 'true', 'aria-label': 'The footage\u2019s sound' });
  const kv = h('dl.kv',
    h('dt', 'File'), h('dd', h('code', c.media)),
    h('dt', 'Length'), h('dd', info ? `${secs(info.duration)}${info.width ? ` · ${info.width}×${info.height}` : ''}` : 'reading…'),
    h('dt', 'Sound'), h('dd', info ? (info.hasAudio ? 'yes: it plays in the preview and the render' : 'none') : '…'));
  return [head,
    h('div.sec', h('div.sec-h', h('h3', 'Timing'), h('span.aside', 'seconds of the file')),
      h('div.grid2', fIn.el, fOut.el, fLen.el, fSpd.el), h('div.chips', presets),
      h('div', { style: { display: 'flex', gap: '6px', marginTop: '12px' } },
        h('button.btn.sm', { type: 'button', onclick: () => insp.hooks.split(), 'data-tip': 'Split at the playhead', 'data-keys': 'S', html: icon('split', { size: 14 }) + 'Split' }),
        h('button.btn.sm', { type: 'button', onclick: () => insp.hooks.duplicate(), html: icon('duplicate', { size: 14 }) + 'Duplicate' }),
        h('div', { style: { flex: 1 } }),
        h('button.btn.sm.ghost.danger', { type: 'button', onclick: () => insp.hooks.remove(), 'data-tip': 'Ripple delete', 'aria-label': 'Delete clip', html: icon('trash', { size: 14 }) }))),
    h('div.sec', h('div.sec-h', h('h3', 'Frame'), h('span.aside', 'over the page, on black')), h('div.chips.fit', fits)),
    h('div.sec', h('div.sec-h', h('h3', 'Footage'), h('span.aside', 'media/')), kv,
      h('div.toggles', { style: { marginTop: '8px' } }, h('div.tg', { onclick: (e) => { e.preventDefault(); insp.hooks.setMute('media', !S.edit?.mute?.media); } }, h('span.tg-l', { html: icon('speaker', { size: 14 }) + '<span>Footage sound</span>' }), sw))),
  ];
}

// ---------------------------------------------------------------- the preview

/** Show a frame of a file in the preview (a media clip's trim). */
export function showFile(c, t) {
  const st = ctx?.preview.cur?.studio;
  if (!st?.showMedia) return false;
  try { st.showMedia(c.media, Math.max(0, t), c.fit || 'contain'); } catch (e) { console.warn('showMedia', e); }
  return true;
}

/** Keep the page's media layer playing while the studio's clock runs at 1× (its sound is the footage's). */
function syncLive() {
  const st = ctx?.preview.cur?.studio, want = S.playing && S.rate === 1;
  if (st === lastStudio && want === lastLive) return;
  lastStudio = st; lastLive = want;
  try { st?.live?.(want); } catch { /* an older runtime */ }
}

/** The media clips' ranges with sound, in video time, for the music's duck in preview. */
function soundRanges(clips, native) {
  if (S.edit?.mute?.media) return [];
  return layout(clips, native).filter((c) => isMediaClip(c) && files.get(c.media)?.hasAudio).map((c) => ({ at: c.start, end: c.start + c.len, text: '', footage: true }));
}

const CSS = `.tl-drop{position:absolute;inset:0;z-index:30;display:none;align-items:center;justify-content:center;pointer-events:none;
  background:rgba(64,196,255,.10);box-shadow:inset 0 0 0 2px ${MEDIA_COLOR};border-radius:6px;color:#dff7fd;font:600 13px var(--sans,system-ui)}
.tl-drop.on{display:flex}.tl-drop span{background:rgba(6,30,36,.92);padding:8px 14px;border-radius:8px;box-shadow:0 0 0 1px rgba(64,196,255,.5)}
.btn.footage-btn .ic{color:${MEDIA_COLOR}}`;

/**
 * Wire footage into the studio. `o`: { preview, mixer, timeline, clips(), native(), commit(clips,
 * { label, select }), seek(T) }.
 */
export function mountFootage(o) {
  ctx = { ...o, redraw: () => o.timeline?.draw() };
  if (!document.getElementById('footage-css')) document.head.append(h('style', { id: 'footage-css' }, CSS));
  // the toolbar's button, after the clip tools
  const bar = document.getElementById('tl-toolbar');
  if (bar) {
    const btn = h('button.btn.sm.ghost.footage-btn', { type: 'button', id: 'import-footage', 'data-tip': 'Import a video file (or drop one on the timeline): it goes in at the playhead', html: icon('film', { size: 14 }) + '<span>Import footage</span>', onclick: pickFiles });
    const sep = bar.querySelector('.vsep');
    if (sep) sep.before(btn); else bar.prepend(btn);
  }
  // drop a video file on the timeline
  const host = document.getElementById('timeline') || document.getElementById('tl-host');
  if (host) {
    const veil = h('div.tl-drop', h('span', 'Drop to import footage at the playhead'));
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.append(veil);
    let depth = 0;
    const hasFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    host.addEventListener('dragenter', (e) => { if (!hasFile(e)) return; e.preventDefault(); depth++; veil.classList.add('on'); });
    host.addEventListener('dragover', (e) => { if (!hasFile(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    host.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; veil.classList.remove('on'); } });
    host.addEventListener('drop', async (e) => {
      if (!hasFile(e)) return;
      e.preventDefault(); depth = 0; veil.classList.remove('on');
      for (const f of e.dataTransfer.files) await importFile(f);
    });
  }
  // the preview: a timeline not reloaded yet shows the footage's frame (not the page's) under a media clip
  const pv = o.preview, show = pv.show.bind(pv);
  pv.show = (T, opt = {}) => {
    if (!opt.same && opt.clips) { const m = mediaAt(T, opt.clips, opt.native); if (m && showFile({ media: m.media, fit: m.fit }, m.t)) { pv.lastSeek = -1; return; } }
    show(T, opt);
  };
  // the music ducks under the footage's sound in preview too (the renderer ducks it a little)
  if (o.mixer) {
    const set = o.mixer.setTimeline.bind(o.mixer);
    o.mixer.setTimeline = (t) => set({ ...t, lines: [...(t.lines || []), ...soundRanges(t.clips || [], t.native)].sort((a, b) => a.at - b.at) });
  }
  on('time play', syncLive);
  // the files' lengths and frames, once the edit has footage (a studio without any asks for nothing)
  let listed = false;
  const follow = () => {
    const media = o.clips().filter(isMediaClip);
    if (!media.length) return;
    if (!listed || media.some((c) => !files.has(c.media))) { listed = true; refreshMedia(); }
    for (const c of media) loadStrip(c.media);
  };
  on('edit tracks', follow);
  on('media', () => o.timeline?.draw());
  follow();
  return { importFile, showFile, refresh: refreshMedia };
}
