// trailerkit studio: the editor. Wires the server (api.js), the page in the preview (preview.js), the
// sound and the clock (audio.js), the timeline (timeline.js), the inspector and the top bar.
// Edits are optimistic: the UI changes at once, PUT /api/edit saves them with the revision they were
// made on, and the page reloads into a hidden frame that replaces the visible one when it is ready.
import { state, on, emit, FPS, clamp, timecode, frameOf, MOD, reducedMotion } from './state.js';
import { api, events } from './api.js';
import { validateEdit, emptyEdit, isEmptyEdit, layout, splitAt, removeClips, duplicateClip, clipAt, warp } from './edit.js';
import { Preview, sameVideo } from './preview.js';
import { Mixer } from './audio.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { TopBar } from './topbar.js';
import { baseScenes, effectiveClips, project as projectView } from './model.js';
import { handleKey, shortcutSheet } from './keys.js';
import { icon, logo } from './icons.js';
import { h, $, toast, announce, installTooltips, closePopover } from './ui.js';

const S = state;
let preview, mixer, tl, insp, top;
let scenes = [], view = null, scoreBuilding = false, motionBlur = 0, thumbHash = null, thumbMap = new Map();
let loadToken = 0, lookKey = null, wasPlaying = false, lastBlip = 0;

// ---------------------------------------------------------------- derived
const nativeD = () => S.native?.duration || S.project?.native?.duration || 0;
const clips = () => (nativeD() > 0 ? effectiveClips(S.edit, nativeD(), scenes) : []);
const loadedClips = () => S.loaded?.clips || [];
const duration = () => view?.D || nativeD() || 0;
const sceneOf = (id) => scenes.find((s) => s.id === id);
const roleOf = (id) => (id == null ? 'none' : sceneOf(id)?.beat?.role || (scenes.length ? 'moment' : 'none'));
const projected = (cl) => { const v = projectView(cl, { clips: loadedClips(), tracks: S.loaded?.tracks }, nativeD()); v.native = nativeD(); v.clipsNow = cl; return v; };
function refreshView() {
  if (!(nativeD() > 0)) return;
  view = projected(clips());
  tl.setView(view);
  const v = view, tr = S.loaded?.tracks;
  tl.setMeta({
    scenes: `${v.lay.length} clip${v.lay.length === 1 ? '' : 's'} · ${v.D.toFixed(1)}s`,
    camera: v.camera.length ? `${v.camera.length} move${v.camera.length === 1 ? '' : 's'}` : 'none',
    text: tr?.texts?.length ? `${tr.texts.length} editable` : 'captions',
    effects: `${v.sfx.length} sfx · ${v.cuts.length} cut${v.cuts.length === 1 ? '' : 's'}`,
    voice: v.lines.length ? `${v.lines.length} lines` : 'none',
    music: v.score ? `${Math.round(v.score.bpm)} bpm${v.score.key ? ` · ${v.score.key}${v.score.scale === 'minor' ? 'm' : ''}` : ''}` : 'none',
  });
  if (S.time > v.D) setTime(v.D);
  updateTransport();
}

// ---------------------------------------------------------------- the clock
function setTime(T, { show = true } = {}) {
  S.time = clamp(T, 0, duration());
  if (show) showFrame();
  emit('time'); updateTransport();
}
function showFrame() { preview?.show(S.time, { same: sameVideo(clips(), loadedClips(), nativeD()), clips: clips(), native: nativeD() }); }
function play(rate = 1) {
  if (!S.loaded) return;
  const D = duration(), L = S.loop;
  if (rate > 0 && S.time >= D - 1 / FPS) S.time = L.on && L.in != null ? L.in : 0;
  if (rate > 0 && L.on && L.out != null && L.in != null && (S.time >= L.out || S.time < L.in)) S.time = L.in;
  S.playing = true; S.rate = rate;
  mixer.setTimeline({ clips: loadedClips(), native: nativeD(), lines: S.loaded?.tracks?.voice?.lines || [] });
  mixer.play(S.time, rate);
  emit('play'); updateTransport();
  requestAnimationFrame(tick);
}
function pause() { if (!S.playing) return; S.time = clamp(mixer.stop(), 0, duration()); S.playing = false; S.rate = 1; emit('play'); setTime(S.time); }
function toggle() { S.playing ? pause() : play(1); flashBig(); }
function tick() {
  if (!S.playing) return;
  let T = mixer.now(); const D = duration(), L = S.loop;
  if (S.rate > 0 && L.on && L.in != null && L.out != null && T >= L.out) { T = L.in; mixer.play(T, S.rate); }
  else if (S.rate > 0 && T >= D) { if (L.on && (L.in == null || L.out == null)) { T = 0; mixer.play(0, S.rate); } else { mixer.stop(); S.playing = false; S.rate = 1; T = D; emit('play'); } }
  else if (S.rate < 0 && T <= 0) { mixer.stop(); S.playing = false; S.rate = 1; T = 0; emit('play'); }
  S.time = clamp(T, 0, D); showFrame(); emit('time'); updateTransport(); tl.follow(S.time);
  if (S.playing) requestAnimationFrame(tick);
}
function shuttle(dir) {
  const r = S.playing ? S.rate : 0;
  const next = Math.sign(r) === dir ? clamp(Math.abs(r) * 2, 1, 8) * dir : dir;
  if (S.playing) mixer.stop(); S.playing = false;
  play(next);
}
function step(dt) { if (S.playing) pause(); setTime(Math.round((S.time + dt) * FPS) / FPS); tl.reveal(S.time); }

// ---------------------------------------------------------------- edits
let saving = Promise.resolve(), inflight = 0, laterEvent = null;
function setStatus(s, text) {
  const el = $('#status'); S.status = s;
  clearTimeout(setStatus.t);
  const label = { saving: 'Saving…', saved: 'Saved', error: text || 'Not saved', edited: 'Edited', idle: '' }[s] ?? '';
  el.dataset.s = s; el.textContent = label;
  if (s === 'saved') setStatus.t = setTimeout(() => setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited'), 1400);
}
function commit(next, { label, select, quiet } = {}) {
  let e;
  try { e = validateEdit(next, { native: nativeD() || undefined }); } catch (err) { toast(err.message.replace(/^edit: /, ''), { kind: 'error' }); return false; }
  S.edit = e;
  if (select) setSelection(new Set(select.filter((i) => i >= 0 && i < (e.clips.length || clips().length))));
  refreshView(); emit('edit'); setStatus('saving');
  if (label && !quiet) announce(label);
  inflight++;
  saving = saving.then(() => save(e, label)).finally(() => { inflight--; if (!inflight && laterEvent) { const d = laterEvent; laterEvent = null; if (d.revision > S.saved.revision) adoptRemote(d); } });
  return true;
}
async function save(e, label) {
  try {
    const r = await api.putEdit(e, S.saved.revision);
    adoptState(r);
    if (S.edit === e) S.edit = r.edit;
    setStatus('saved'); scheduleReload();
  } catch (err) {
    if (err.status === 409 && err.body?.edit) {
      adoptState({ ...err.body, canUndo: S.canUndo, canRedo: S.canRedo });
      S.edit = S.saved.edit; refreshView(); emit('edit'); setStatus('saved'); scheduleReload();
      toast('The edit changed somewhere else', { kind: 'conflict', detail: 'You are looking at the latest version. Your last change was not saved.', action: () => commit(e, { label }), actionLabel: 'Apply mine again', timeout: 9000 });
    } else if (err.status === 400 && err.body?.buy) {
      S.edit = S.saved.edit; refreshView(); emit('edit'); setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited');
      toast(err.message.replace(/^edit: /, ''), { kind: 'warn', detail: 'It comes with a Pro pack: install it to use it here.', action: () => window.open(err.body.buy, '_blank', 'noopener'), actionLabel: 'Get it', timeout: 8000 });
    } else {
      S.edit = S.saved.edit; refreshView(); emit('edit'); setStatus('error', err.status === 0 ? 'Offline' : 'Not saved');
      toast(err.status === 0 ? 'Not saved: the studio server is not answering' : err.message.replace(/^edit: /, ''), { kind: 'error' });
    }
  }
}
function adoptState(r) {
  S.saved = { edit: validateEdit(r.edit || emptyEdit()), revision: r.revision };
  if (r.canUndo != null) S.canUndo = !!r.canUndo;
  if (r.canRedo != null) S.canRedo = !!r.canRedo;
  emit('edit');
}
function adoptRemote(d) {
  adoptState(d); S.edit = S.saved.edit; refreshView(); emit('edit'); scheduleReload();
  setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited');
  if (d.by === 'file') toast('edit.json changed on disk', { detail: 'The timeline shows it now.' });
}
async function history(dir) {
  await saving; closePopover();
  if (dir === 'undo' ? !S.canUndo : !S.canRedo) { announce(`Nothing to ${dir}`); return; }
  try {
    const r = await (dir === 'undo' ? api.undo() : api.redo());
    adoptState(r); S.edit = S.saved.edit; refreshView(); emit('edit'); scheduleReload();
    setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited'); announce(dir === 'undo' ? 'Undone' : 'Redone');
  } catch (err) { toast(err.message, { kind: 'error' }); }
}
const withClips = (cl) => ({ ...S.edit, clips: cl });

// clip operations
function split() {
  const r = splitAt(clips(), nativeD(), S.time);
  if (!r) { toast('Move the playhead inside a clip to split it', { kind: 'info', timeout: 2400 }); return; }
  commit(withClips(r.clips), { label: 'Split', select: [r.index] });
}
function remove() {
  const sel = [...S.sel]; if (!sel.length) { announce('Select a clip to delete'); return; }
  const r = removeClips(clips(), sel);
  if (!r) { toast('A video needs at least one clip', { kind: 'info', timeout: 2400 }); return; }
  const name = sel.length === 1 ? clips()[sel[0]]?.scene || 'clip' : `${sel.length} clips`;
  if (commit(withClips(r), { label: `Deleted ${name}`, select: [] })) toast(`Deleted ${name}`, { kind: 'info', action: () => history('undo'), actionLabel: 'Undo', timeout: 4000 });
}
function duplicate() {
  const sel = [...S.sel]; if (sel.length !== 1) { announce('Select one clip to duplicate'); return; }
  commit(withClips(duplicateClip(clips(), sel[0])), { label: 'Duplicated', select: [sel[0] + 1] });
}
function liveClip(k, c) {
  const cl = clips().map((x, i) => (i === k ? { scene: x.scene, in: c.in, out: c.out, speed: c.speed } : x));
  const prev = clips()[k];
  S.edit = withClips(cl); refreshView(); emit('edit');
  if (Math.abs(prev.in - c.in) > 1e-9) { preview.showNative(c.in); chip(`Showing page ${c.in.toFixed(2)}s`); }
  else if (Math.abs(prev.out - c.out) > 1e-9) { preview.showNative(Math.max(c.in, c.out - 1 / FPS)); chip(`Showing page ${c.out.toFixed(2)}s`); }
}
function commitClip(k, c) { chip(null); const cl = clips().map((x, i) => (i === k ? { scene: x.scene, in: c.in, out: c.out, speed: c.speed } : x)); if (!commit(withClips(cl), { label: 'Clip changed', select: [k] })) { S.edit = S.saved.edit; refreshView(); emit('edit'); } showFrame(); }
function setText(key, v) { const text = { ...(S.edit.text || {}) }; if (v == null) delete text[key]; else text[key] = v; commit({ ...S.edit, text }, { label: 'Text changed' }); }
function setMute(kind, v) { commit({ ...S.edit, mute: { ...S.edit.mute, [kind]: !!v } }, { label: `${kind === 'sfx' ? 'Effects' : kind[0].toUpperCase() + kind.slice(1)} ${v ? 'muted' : 'on'}` }); mixer.applyMix(); }
function setSelection(sel) { S.sel = sel; emit('selection'); if (sel.size === 1) { const c = view?.lay[[...sel][0]]; if (c) announce(`Selected ${c.scene || 'clip'}, ${c.len.toFixed(2)} seconds`); } }
function selectStep(d) {
  const n = view?.lay.length || 0; if (!n) return;
  const cur = S.sel.size ? [...S.sel][0] : clipAt(S.time, clips(), nativeD()) - (d > 0 ? 1 : -1);
  const k = clamp(cur + d, 0, n - 1); setSelection(new Set([k])); tl.reveal(view.lay[k].start);
}

// ---------------------------------------------------------------- the page in the preview
let reloadTimer = null;
function scheduleReload() { clearTimeout(reloadTimer); reloadTimer = setTimeout(loadPage, 90); }
async function loadPage() {
  const p = S.project; if (!p?.page) return;
  const token = ++loadToken;
  const slow = setTimeout(() => token === loadToken && loadingChip(S.loaded ? 'Updating the preview' : 'Loading the page'), S.loaded ? 350 : 0);
  try {
    const cur = await preview.load(p.page);
    if (!cur || token !== loadToken) return;
    const tr = cur.tracks;
    const first = !S.loaded;
    S.loaded = { tracks: tr, clips: (tr.clips || []).map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })), studio: cur.studio, W: tr.W, H: tr.H, basic: !!cur.studio.basic };
    const nat = cur.studio.native;
    const changed = !S.native || Math.abs(S.native.duration - nat.duration) > 1e-6 || JSON.stringify(S.native.scenes) !== JSON.stringify(nat.scenes);
    S.native = { duration: nat.duration, scenes: nat.scenes || [] };
    scenes = baseScenes(S.native.scenes, p.storyboard, S.native.duration);
    if (changed) api.native({ duration: S.native.duration, scenes: S.native.scenes.map(({ id, at, end }) => ({ id, at, end })) }).catch(() => {});
    S.pageError = null; wellState(null); document.body.classList.remove('no-page'); tl.idle = null;
    $('#frame').classList.remove('empty');
    refreshView(); emit('tracks');
    setTime(Math.min(S.time, duration()));
    if (first) { document.body.classList.remove('is-loading'); tl.fit(false); if (cur.studio.basic) banner('This trailerkit runtime has no studio support yet: the edit is saved, but the preview shows the page as it is.', 'warn'); }
    const look = JSON.stringify([S.saved.edit.style, S.saved.edit.text, S.saved.edit.score]);
    if (look !== lookKey) { lookKey = look; fetchThumbs(); }
    loadAudio(cur, token);
  } catch (err) {
    if (token !== loadToken) return;
    const d = err.detail || { message: err.message };
    S.pageError = d;
    if (!S.loaded) { document.body.classList.remove('is-loading'); pageErrorCard(d); }
    else toast('The page failed to load with this edit', { kind: 'error', detail: d.message, action: () => history('undo'), actionLabel: 'Undo', timeout: 10000 });
  } finally { clearTimeout(slow); if (token === loadToken) loadingChip(null); }
}
async function loadAudio(cur, token) {
  scoreBuilding = true; tl.draw();
  const voiceUrl = preview.voiceUrl();
  mixer.setTimeline({ clips: loadedClips(), native: nativeD(), lines: cur.tracks.voice?.lines || [] });
  mixer.setVoice(voiceUrl).then(() => tl.draw()).catch((e) => console.warn(e));
  try {
    const st = await preview.stems();
    if (token !== loadToken) return;
    await Promise.all([mixer.setStem('music', st.music), mixer.setStem('sfx', st.sfx)]);
  } catch (e) { console.warn('stems', e); }
  if (token === loadToken) { scoreBuilding = false; tl.draw(); }
}
async function fetchThumbs() {
  try {
    const r = await api.thumbs();
    if (r.hash !== thumbHash) { thumbHash = r.hash; thumbMap = new Map(); } // a new look: new frames
    for (const u of r.urls || []) thumbMap.set(u.t, u.url);
    syncThumbs();
  } catch (e) { /* no browser for thumbnails (503): placeholder frames */ }
}
function syncThumbs() { S.thumbs = [...thumbMap].map(([t, url]) => ({ t, url })).sort((a, b) => a.t - b.t); emit('thumbs'); }

// ---------------------------------------------------------------- states in the preview well
function wellState(el) { const w = $('#well-state'); w.replaceChildren(...(el ? [el] : [])); }
function pageErrorCard(d) {
  const src = d.source ? `${String(d.source).replace(location.origin, '')}${d.line ? `:${d.line}` : ''}` : '';
  const pre = h('pre', d.message, src ? h('span.src', src) : null);
  const card = h('div.card', { role: 'alert' }, h('div.card-ic', { html: icon('warning', { size: 18 }) }),
    h('h2', 'The page threw an error'),
    h('p', d.hint || 'The video page stopped before it was ready. This is the error it reported:'), pre,
    h('div.row',
      h('button.btn.sm.ghost', { type: 'button', onclick: () => navigator.clipboard?.writeText(`${d.message}\n${d.stack || src}`).then(() => toast('Copied the error', { kind: 'success', timeout: 1600 })), html: icon('copy', { size: 14 }) + 'Copy' }),
      !isEmptyEdit(S.saved.edit) ? h('button.btn.sm', { type: 'button', onclick: () => history('undo') , html: icon('undo', { size: 14 }) + 'Undo the last edit' }) : null,
      h('button.btn.sm', { type: 'button', onclick: () => askAgent({ text: `The video page throws an error in the studio: ${d.message}${src ? ` (${src})` : ''}. Please fix it.` }), html: icon('sparkle', { size: 14 }) + 'Ask the agent to fix it' }),
      h('button.btn.sm.primary', { type: 'button', onclick: () => { wellState(null); loadPage(); }, html: icon('refresh', { size: 14 }) + 'Reload' })));
  $('#frame').classList.add('empty');
  wellState(card);
  if (!S.loaded) { document.body.classList.add('no-page'); tl.idle = 'The timeline fills in once the page loads'; tl.draw(); emit('tracks'); }
}
function emptyCard() {
  $('#frame').classList.add('empty');
  document.body.classList.add('no-page'); tl.idle = 'No page to edit yet'; tl.draw();
  wellState(h('div.card', h('div.card-ic.neutral', { html: icon('film', { size: 18 }) }), h('h2', 'No video page yet'),
    h('p', 'The studio edits a trailerkit video page. Ask your coding agent to make one ("make a launch video for this project"): it writes ', h('code', 'trailerkit/video.html'), ' and it opens here.'),
    h('p', 'Or start one yourself with ', h('code', 'npx trailerkit init'), ', then run ', h('code', 'trailerkit studio'), ' again.'),
    h('div.row', h('button.btn.sm.primary', { type: 'button', onclick: () => location.reload(), html: icon('refresh', { size: 14 }) + 'Check again' }))));
}
function loadingChip(text) {
  const w = $('#well'); w.querySelector('.loading-chip')?.remove();
  if (text) w.append(h('div.loading-chip', { role: 'status', html: icon('spinner', { size: 14 }) + `<span>${text}</span>` }));
}
function chip(text) { const c = $('#frame-chip'); if (!c) return; if (text) { c.innerHTML = icon('scenes', { size: 12 }) + `<span>${text}</span>`; c.classList.add('on'); } else c.classList.remove('on'); }
function flashBig() {
  const b = $('#frame-big'); if (!b || reducedMotion()) return;
  b.innerHTML = icon(S.playing ? 'play' : 'pause', { size: 22 });
  b.classList.add('flash'); requestAnimationFrame(() => requestAnimationFrame(() => b.classList.remove('flash')));
}
function banner(text, kind = 'warn', { spin } = {}) {
  const b = $('#banner');
  if (!text) { b.hidden = true; b.replaceChildren(); return; }
  b.hidden = false; b.className = 'banner' + (kind === 'err' ? ' err' : '');
  b.replaceChildren(h('span', { class: spin ? 'spin' : '', html: icon(spin ? 'spinner' : kind === 'err' ? 'offline' : 'info', { size: 15 }) }), h('span.grow', text));
}

// ---------------------------------------------------------------- chrome: transport, toolbar, splitter
let tcNow, tcDur, tcFrame, tcRate, playBtn, loopBtn, zoomRange, zoomLabel, snapBtn, scaleLabel;
function buildTransport() {
  tcNow = h('span.tc-now', '00:00:00'); tcDur = h('span.tc-dur', '/ 00:00:00'); tcFrame = h('span.tc-frame', 'f 0'); tcRate = h('span.tc-rate');
  const ib = (ic, label, keys, fn) => h('button.icon-btn', { type: 'button', 'aria-label': label, 'data-tip': label, 'data-keys': keys, html: icon(ic), onclick: fn });
  playBtn = h('button.play', { type: 'button', 'aria-label': 'Play', 'data-tip': 'Play / pause', 'data-keys': 'Space', html: icon('play', { cls: 'ic-play' }) + icon('pause', { cls: 'ic-pause' }), onclick: toggle });
  loopBtn = h('button.icon-btn', { type: 'button', 'aria-label': 'Loop', 'aria-pressed': 'false', 'data-tip': 'Loop (set range with I and O)', 'data-keys': '⇧ L', html: icon('loop'), onclick: toggleLoop });
  const safe = h('button.icon-btn', { type: 'button', 'aria-label': 'Safe area', 'aria-pressed': 'false', 'data-tip': 'Safe area', 'data-keys': 'G', html: icon('safe'), onclick: () => overlay('safe') });
  const thirds = h('button.icon-btn', { type: 'button', 'aria-label': 'Rule of thirds', 'aria-pressed': 'false', 'data-tip': 'Rule of thirds', 'data-keys': '⇧ G', html: icon('thirds'), onclick: () => overlay('thirds') });
  scaleLabel = h('span.scale-label', { 'aria-label': 'Preview scale' }, '');
  $('#transport').append(
    h('div.tc', { 'aria-label': 'Timecode' }, tcNow, tcDur, tcFrame, tcRate),
    h('div.ctl', ib('toStart', 'Go to start', 'Home', () => { step(-1e9); }), ib('stepBack', 'Previous frame', '←', () => step(-1 / FPS)), playBtn, ib('stepFwd', 'Next frame', '→', () => step(1 / FPS)), ib('toEnd', 'Go to end', 'End', () => step(1e9)), h('span.vsep'), loopBtn),
    h('div.tr-r', safe, thirds, scaleLabel));
  on('view', (v) => { if (v?.previewScale) scaleLabel.textContent = `${Math.round(v.previewScale * 100)}%`; if (v?.pps != null) syncZoom(); });
  on('play', () => { playBtn.classList.toggle('is-playing', S.playing); playBtn.setAttribute('aria-label', S.playing ? 'Pause' : 'Play'); });
  on('loop', () => { loopBtn.setAttribute('aria-pressed', S.loop.on ? 'true' : 'false'); tl.draw(); });
  on('overlays', () => { safe.setAttribute('aria-pressed', S.overlays.safe ? 'true' : 'false'); thirds.setAttribute('aria-pressed', S.overlays.thirds ? 'true' : 'false'); });
}
let lastTc = '';
function updateTransport() {
  if (!tcNow) return;
  const tc = timecode(S.time); if (tc === lastTc && !updateTransport.force) return; lastTc = tc;
  tcNow.textContent = tc; tcDur.textContent = `/ ${timecode(duration())}`; tcFrame.textContent = `f ${frameOf(S.time)}`;
  tcRate.textContent = S.playing && S.rate !== 1 ? `${S.rate > 0 ? '' : '−'}${Math.abs(S.rate)}×` : '';
}
function buildToolbar() {
  const ib = (ic, label, keys, fn) => h('button.icon-btn.sm', { type: 'button', 'aria-label': label, 'data-tip': label, 'data-keys': keys, html: icon(ic), onclick: fn });
  snapBtn = h('button.btn.sm.ghost', { type: 'button', 'aria-pressed': 'true', 'data-tip': 'Snap to the playhead, clips, cuts and beats', 'data-keys': 'N', onclick: toggleSnap });
  zoomRange = h('input', { type: 'range', min: '0', max: '1000', value: '0', 'aria-label': 'Timeline zoom', oninput: () => { const k = +zoomRange.value / 1000; tl.zoomTo(Math.exp(Math.log(tl.minPps()) + k * (Math.log(tl.maxPps()) - Math.log(tl.minPps()))), null, false); } });
  zoomLabel = h('span.zoom-label', '');
  $('#tl-toolbar').append(
    ib('split', 'Split at the playhead', 'S', split), ib('duplicate', 'Duplicate', `${MOD} D`, duplicate), ib('trash', 'Ripple delete', 'Del', remove),
    h('span.vsep'), snapBtn,
    h('span.hint', { id: 'tl-hint', html: '<b>Drag</b> to reorder · <b>edges</b> trim · <b>Alt</b>-drag retimes · <b>⇧</b> skips snapping' }),
    h('span.grow'),
    h('div.zoom', ib('zoomOut', 'Zoom out', '−', () => tl.zoomBy(1 / 1.5)), zoomRange, ib('zoomIn', 'Zoom in', '+', () => tl.zoomBy(1.5)), ib('fit', 'Zoom to fit', '\\', () => tl.fit()), zoomLabel));
  syncSnap();
}
function syncSnap() { snapBtn.setAttribute('aria-pressed', S.snapping ? 'true' : 'false'); snapBtn.innerHTML = icon('magnet', { size: 14 }) + `<span>Snap ${S.snapping ? 'on' : 'off'}</span>`; snapBtn.style.color = S.snapping ? 'var(--ink)' : 'var(--ink4)'; }
function syncZoom() {
  if (!zoomRange || !tl) return;
  const k = (Math.log(tl.pps) - Math.log(tl.minPps())) / (Math.log(tl.maxPps()) - Math.log(tl.minPps()));
  zoomRange.value = String(Math.round(clamp(k, 0, 1) * 1000)); zoomRange.style.setProperty('--p', `${(clamp(k, 0, 1) * 100).toFixed(1)}%`);
  const pps = tl.pps; zoomLabel.textContent = pps >= FPS * 6 ? `${Math.round(pps / FPS)} px/f` : Math.abs(pps - tl.lastFit) < 0.01 ? 'fit' : `${Math.round(pps)} px/s`;
}
function buildSplitter() {
  const sp = $('#splitter'), root = document.documentElement;
  const saved = +localStorage.getItem('tk-studio-tl-h'); if (saved > 0) root.style.setProperty('--tl-h', saved + 'px');
  const set = (px) => { px = clamp(px, 250, Math.max(260, innerHeight - 300)); root.style.setProperty('--tl-h', px + 'px'); localStorage.setItem('tk-studio-tl-h', String(Math.round(px))); };
  let d = null;
  sp.addEventListener('pointerdown', (e) => { d = { y: e.clientY, hgt: $('#timeline').getBoundingClientRect().height }; sp.setPointerCapture(e.pointerId); sp.classList.add('drag'); });
  sp.addEventListener('pointermove', (e) => { if (d) set(d.hgt - (e.clientY - d.y)); });
  sp.addEventListener('pointerup', () => { d = null; sp.classList.remove('drag'); });
  sp.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); set($('#timeline').getBoundingClientRect().height + (e.key === 'ArrowUp' ? 24 : -24)); } });
}
function overlay(k) { S.overlays[k] = !S.overlays[k]; $('#frame').classList.toggle('show-' + k, S.overlays[k]); placeGuides(); emit('overlays'); }
function placeGuides() {
  const W = preview.W, H = preview.H, P = H > W, k = preview.k;
  const a = P ? { t: 0.12, b: 0.2, l: 0.06, r: 0.06 } : { t: 0.05, b: 0.05, l: 0.05, r: 0.05 };
  Object.assign($('.g-safe').style, { left: `${a.l * 100}%`, right: `${a.r * 100}%`, top: `${a.t * 100}%`, bottom: `${a.b * 100}%` }); void k;
}
function toggleLoop() {
  const L = S.loop;
  if (!L.on && (L.in == null || L.out == null)) { const k = S.sel.size === 1 ? view?.lay[[...S.sel][0]] : null; if (k) { L.in = k.start; L.out = k.start + k.len; } }
  L.on = !L.on; emit('loop'); announce(L.on ? 'Loop on' : 'Loop off');
}
function toggleSnap() { S.snapping = !S.snapping; syncSnap(); announce(S.snapping ? 'Snapping on' : 'Snapping off'); }

// ---------------------------------------------------------------- the agent and renders
async function askAgent(o) {
  try {
    const r = await api.ask(o);
    S.requests.push({ id: r.id, kind: o.kind || 'change', text: o.text || 'Bake the studio edit into the page, then reset edit.json.', scene: o.scene ?? null, at: o.at ?? null, state: r.state || 'pending', note: null, created: new Date().toISOString() });
    emit('requests');
    toast(o.kind === 'bake' ? 'Asked your agent to bake the edit' : 'Sent to your agent', { kind: 'success', detail: 'It picks requests up with studio_requests; the status updates here.', timeout: 3600 });
    return true;
  } catch (err) { toast(err.message, { kind: 'error' }); return false; }
}
function upsertRender(r) {
  const i = S.renders.findIndex((x) => x.id === r.id), prev = i >= 0 ? S.renders[i] : null;
  if (i >= 0) S.renders[i] = { ...prev, ...r }; else S.renders.push(r);
  if (prev && prev.state !== 'done' && r.state === 'done') toast('Render finished', { kind: 'success', detail: (r.file || '').split(/[\\/]/).pop(), action: () => top.play(S.renders.find((x) => x.id === r.id)), actionLabel: 'Play', timeout: 8000 });
  if (prev && prev.state !== 'failed' && r.state === 'failed' && !r.cancelled) toast('The render failed', { kind: 'error', detail: String(r.error || '').split('\n')[0], action: () => top.drawer(), actionLabel: 'Details', timeout: 10000 });
  emit('renders');
}
async function startRender(o = {}) {
  try { const r = await api.render({ format: S.format, ...(motionBlur ? { motionBlur } : {}), ...o }); upsertRender({ id: r.id, state: r.state || 'queued', format: o.format || S.format, at: Date.now(), progress: null, motionBlur: o.motionBlur ?? motionBlur }); announce('Render started'); }
  catch (err) { toast(err.message, { kind: 'error' }); }
}

// ---------------------------------------------------------------- start
async function boot() {
  $('#logo').innerHTML = logo(22);
  installTooltips();
  buildTransport(); buildToolbar(); buildSplitter();
  const frame = $('#frame');
  frame.append(h('div.frame-chip', { id: 'frame-chip' }), h('div.frame-big', { id: 'frame-big' }));
  frame.addEventListener('click', () => { if (S.loaded && !S.pageError) toggle(); });
  preview = new Preview($('#well'), frame);
  mixer = new Mixer();
  const hooks = {
    clips, loadedClips, project: projected, roleOf, beatOf: (id) => sceneOf(id)?.beat || null, peaks: (k) => mixer.peaks[k],
    scoreBuilding: () => scoreBuilding, frameAspect: () => 16 / 9,
    select: setSelection, seek: (T, o) => { setTime(T); if (o?.scrub && performance.now() - lastBlip > 70) { lastBlip = performance.now(); mixer.blip(S.time); } },
    scrubStart: () => { wasPlaying = S.playing; if (S.playing) pause(); }, scrubEnd: () => { if (wasPlaying) play(1); wasPlaying = false; },
    previewNative: (p) => { preview.showNative(p); chip(`Showing page ${p.toFixed(2)}s`); }, trimStart: () => { if (S.playing) pause(); }, trimEnd: () => { chip(null); showFrame(); },
    commit: (cl, o) => commit(withClips(cl), o), loopChanged: () => emit('loop'),
    toggleMute: (k) => setMute(k, !S.edit?.mute?.[k]), toggleSolo: (k) => { S.solo.has(k) ? S.solo.delete(k) : S.solo.add(k); mixer.applyMix(); emit('mixer'); },
  };
  tl = new Timeline($('#tl-host'), hooks);
  tl.canvasBox.id = 'tl-focus';
  insp = new Inspector($('#inspector'), {
    clips, layout: () => view?.lay || [], native: nativeD, duration, roleOf, beatOf: (id) => sceneOf(id)?.beat || null, scenes: () => scenes,
    liveClip, commitClip, split, duplicate, remove, select: setSelection, setText, setMute, ask: askAgent,
    bake: () => askAgent({ kind: 'bake', text: '' }),
    resetEdit: () => { if (isEmptyEdit(S.edit)) { announce('Nothing to reset'); return; } if (commit(emptyEdit(), { label: 'Edit reset', select: [] })) toast('The edit is reset to the page as it is', { action: () => history('undo'), actionLabel: 'Undo' }); },
    selectScene: (id) => { const k = view?.lay.findIndex((c) => c.scene === id) ?? -1; if (k >= 0) { setSelection(new Set([k])); setTime(view.lay[k].start); tl.reveal(view.lay[k].start); } },
  });
  top = new TopBar($('#top-c'), $('#top-r'), {
    setFormat: (f) => { if (f === S.format) return; S.format = f; emit('project'); scheduleReload(); announce(`Format ${f}`); },
    setStyle: (s) => commit({ ...S.edit, style: s }, { label: s ? `Style ${s}` : 'The page’s own style' }),
    setScore: (sc) => commit({ ...S.edit, score: sc }, { label: 'Score changed' }),
    undo: () => history('undo'), redo: () => history('redo'), shortcuts: shortcutSheet,
    render: startRender, cancelRender: (r) => api.cancelRender(r.id).then(upsertRender).catch((e) => toast(e.message, { kind: 'error' })),
    reveal: async (r) => { try { await navigator.clipboard.writeText(r.file); toast('Copied the path', { kind: 'success', detail: r.file, timeout: 3000 }); } catch { toast(r.file, { detail: 'The file is here' }); } },
    motionBlur: () => motionBlur > 0, setMotionBlur: (v) => { motionBlur = v ? 4 : 0; },
  });
  const actions = {
    toggle, stop: () => pause(), shuttle, step, home: () => step(-1e9), end: () => step(1e9),
    markIn: () => { S.loop.in = S.time; if (S.loop.out != null && S.loop.out <= S.time) S.loop.out = null; emit('loop'); announce(`Loop in at ${timecode(S.time)}`); },
    markOut: () => { S.loop.out = S.time; if (S.loop.in != null && S.loop.in >= S.time) S.loop.in = null; emit('loop'); announce(`Loop out at ${timecode(S.time)}`); },
    toggleLoop, clearLoop: () => { S.loop = { on: false, in: null, out: null }; emit('loop'); },
    undo: () => history('undo'), redo: () => history('redo'), split, remove, duplicate, render: () => startRender(),
    selectAll: () => setSelection(new Set(view?.lay.map((_, i) => i) || [])), selectStep,
    escape: () => { if (tl.cancel()) return; closePopover(); if (S.sel.size) setSelection(new Set()); },
    zoom: (f) => tl.zoomBy(f), fit: () => tl.fit(), toggleSnap, overlay, shortcuts: shortcutSheet,
  };
  addEventListener('keydown', (e) => { if (document.querySelector('.modal-back')) return; handleKey(e, actions); });
  addEventListener('resize', () => placeGuides());

  // the project
  let p;
  try { p = await api.project(); }
  catch (err) {
    document.body.classList.remove('is-loading');
    banner(err.status === 0 ? 'Cannot reach the trailerkit studio server. Is `trailerkit studio` still running?' : err.message, 'err');
    wellState(h('div.card', h('div.card-ic', { html: icon('offline', { size: 18 }) }), h('h2', 'The studio server is not answering'), h('p', 'Start it again with ', h('code', 'trailerkit studio'), ' in your project, then reload this tab.'), h('div.row', h('button.btn.sm.primary', { type: 'button', onclick: () => location.reload(), html: icon('refresh', { size: 14 }) + 'Reload' }))));
    $('#frame').classList.add('empty'); document.body.classList.add('no-page'); tl.idle = 'Waiting for the studio server'; tl.draw();
    return;
  }
  S.project = p;
  S.renders = p.renders || [];
  adoptState({ edit: p.edit || emptyEdit(), revision: p.revision ?? 0, canUndo: p.canUndo, canRedo: p.canRedo });
  S.edit = S.saved.edit;
  if (p.native?.duration) { S.native = { duration: p.native.duration, scenes: p.native.scenes || [] }; scenes = baseScenes(S.native.scenes, p.storyboard, S.native.duration); }
  document.title = `${p.storyboard?.product?.name || p.title || 'Video'} · trailerkit studio`;
  $('#proj-title').textContent = p.storyboard?.product?.name || p.title || p.page || 'Untitled';
  $('#proj-title').title = p.file || p.page || '';
  emit('project'); emit('renders');
  setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited');
  if (p.editError) toast('edit.json could not be read', { kind: 'warn', detail: p.editError, timeout: 9000 });
  if (!p.page) { document.body.classList.remove('is-loading'); emptyCard(); insp.render(); tl.root.classList.add('tl-empty'); return; }
  if (S.native) refreshView();
  insp.render();
  api.requests().then((list) => { S.requests = list || []; emit('requests'); }).catch(() => {});
  loadPage();

  // the server's events
  events({
    hello: () => {},
    edit: (d) => { if (!d || d.revision <= S.saved.revision) return; if (inflight) { laterEvent = d; return; } adoptRemote(d); },
    page: () => { toast('The page changed: reloading', { timeout: 1800 }); api.project().then((np) => { S.project = { ...S.project, ...np }; scenes = baseScenes(S.native?.scenes || [], np.storyboard, nativeD()); emit('project'); }).catch(() => {}); lookKey = null; scheduleReload(); },
    render: (r) => r?.id && upsertRender(r),
    thumbs: (d) => {
      if (!d || d.t == null) { if (d?.done) fetchThumbs(); return; }
      if (d.hash && d.hash !== thumbHash) { thumbHash = d.hash; thumbMap = new Map(); }
      thumbMap.set(d.t, d.url); clearTimeout(events.tt); events.tt = setTimeout(syncThumbs, 60);
    },
    request: (d) => {
      if (!d?.id) return;
      const r = S.requests.find((x) => x.id === d.id);
      if (r) { const was = r.state; Object.assign(r, { state: d.state, note: d.note ?? r.note }); if (was !== 'done' && d.state === 'done') toast('Your agent finished a request', { kind: 'success', detail: d.note || r.text, timeout: 6000 }); if (was !== 'failed' && d.state === 'failed') toast('Your agent could not do a request', { kind: 'error', detail: d.note || r.text, timeout: 8000 }); emit('requests'); }
      else api.requests().then((list) => { S.requests = list || []; emit('requests'); }).catch(() => {});
    },
  }, async (online, wasDown) => {
    S.online = online; emit('online');
    if (!online) { banner('Lost the connection to trailerkit studio. Reconnecting…', 'warn', { spin: true }); return; }
    banner(null);
    if (wasDown) {
      try { const r = await fetch('/api/edit', { cache: 'no-store' }).then((x) => x.json()); if (r.revision !== S.saved.revision) adoptRemote({ ...r, by: 'reconnect' }); } catch {}
      api.renders().then((list) => { S.renders = list; emit('renders'); }).catch(() => {});
      toast('Reconnected', { kind: 'success', timeout: 1600 });
    }
  });
}

window.__studio = { state, get view() { return view; }, get preview() { return preview; }, get timeline() { return tl; }, commit, setTime, play, pause };
boot().catch((e) => { console.error(e); toast('The studio failed to start', { kind: 'error', detail: e.message, timeout: 0 }); });
