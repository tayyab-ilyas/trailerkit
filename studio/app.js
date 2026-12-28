// trailerkit studio: the editor. Wires the server (api.js), the page in the preview (preview.js), the
// sound and the clock (audio.js), the timeline (timeline.js), the inspector and the top bar.
// Edits are optimistic: the UI changes at once, PUT /api/edit saves them with the revision they were
// made on, and the page reloads into a hidden frame that replaces the visible one when it is ready.
import { state, on, emit, FPS, clamp, timecode, frameOf, MOD, reducedMotion } from './state.js';
import { api, events, OFFLINE } from './api.js';
import { validateEdit, emptyEdit, isEmptyEdit, layout, splitAt, removeClips, duplicateClip, clipAt, warp, mediaDurations } from './edit.js';
import { Preview, sameVideo, SIZES, DEFAULT } from './preview.js';
import { Mixer, peaksOf } from './audio.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { TopBar } from './topbar.js';
import { mountAgent, agentEvent, askedDetail } from './agent.js';
import * as R from './review.js';
import { baseScenes, effectiveClips, project as projectView } from './model.js';
import { handleKey, shortcutSheet } from './keys.js';
import { STEM_KINDS, stemSig, stemKey, b64ToBytes } from './stems.js';
import { icon, logo } from './icons.js';
import { mountFootage, mediaStrip, mediaView, MEDIA_COLOR } from './footage.js';
import { mountNotes, notes as notesNow, noteFocus, focusNote, notesEvent, addAtPlayhead } from './notes.js';
import { h, $, toast, announce, installTooltips, closePopover, modal, ensureUiStyle, toastsShown } from './ui.js';

const S = state;
let preview, mixer, tl, insp, top, footage;
let scenes = [], view = null, scoreBuilding = false, motionBlur = 0, thumbHash = null, thumbMap = new Map(), thumbSeq = 0, thumbAspect = 16 / 9;
let loadToken = 0, lookKey = null, wasPlaying = false, lastBlip = 0, pageSeq = 0;
// the review (review.js): the proposal's page in the second frame, its sound, and what the page told us
let altWant = null, altTimer = null, altLoaded = null, altUnsupported = false, mainStems = null, nativeSig = null, pageTexts = [];
const pageOwn = {};

// ---------------------------------------------------------------- derived
const nativeD = () => S.native?.duration || S.project?.native?.duration || 0;
/** The edit on screen: the current one, or while reviewing the side shown (the proposal's for After). */
const shownEdit = () => (S.review ? R.shownEdit() : S.edit);
const clips = () => (nativeD() > 0 ? effectiveClips(shownEdit(), nativeD(), scenes) : []);
/** The page on screen: the proposal's (the review's second frame) or the main one. */
const loadedNow = () => (S.review && preview?.showing === 'alt' && preview.alt && altLoaded ? altLoaded : S.loaded);
const loadedClips = () => loadedNow()?.clips || [];
/** What ops.js needs to know about the page (AGENTIC.md §1). */
const opsCtx = () => ({ native: nativeD(), scenes: scenes.map(({ id, at, end }) => ({ id, at, end })), texts: pageTexts, media: Object.fromEntries(mediaDurations) });
const duration = () => view?.D || nativeD() || 0;
const sceneOf = (id) => scenes.find((s) => s.id === id);
const roleOf = (id) => (id == null ? 'none' : sceneOf(id)?.beat?.role || (scenes.length ? 'moment' : 'none'));
const projected = (cl) => { const v = projectView(cl, { clips: loadedClips(), tracks: loadedNow()?.tracks }, nativeD()); v.native = nativeD(); v.clipsNow = cl; return v; };
function refreshView() {
  if (!(nativeD() > 0)) return;
  view = projected(clips());
  tl.setView(view);
  emit('view');
  const v = view, tr = loadedNow()?.tracks;
  tl.setMeta({
    scenes: `${v.lay.length} clip${v.lay.length === 1 ? '' : 's'} · ${v.D.toFixed(1)}s`,
    camera: v.camera.length ? `${v.camera.length} move${v.camera.length === 1 ? '' : 's'}` : 'none',
    text: tr?.texts?.length ? `${tr.texts.length} editable` : 'captions',
    effects: `${v.sfx.length} sfx · ${v.cuts.length} cut${v.cuts.length === 1 ? '' : 's'}${v.fx?.length ? ` · ${v.fx.length} fx` : ''}`,
    voice: v.lines.length ? `${v.lines.length} lines` : 'none',
    music: v.score ? `${Math.round(v.score.bpm)} bpm${v.score.key ? ` · ${v.score.key}${v.score.scale === 'minor' ? 'm' : ''}` : ''}` : 'none',
  });
  // the loop stays inside the video
  const L = S.loop; let looped = false;
  if (L.in != null && L.in > v.D - 1 / FPS) { L.in = null; looped = true; }
  if (L.out != null && L.out > v.D) { L.out = v.D; looped = true; }
  if (L.in != null && L.out != null && L.out <= L.in) { L.out = null; looped = true; }
  if (L.on && (L.in == null || L.out == null) && looped) L.on = false;
  if (looped) emit('loop');
  expectStems();
  if (S.time > v.D) setTime(v.D);
  updateTransport();
}
/** The stems the timeline wants now: one made for another page or edit stays silent until the reload. */
function expectStems() {
  if (!mixer) return;
  const n = nativeD();
  mixer.expect(Object.fromEntries(STEM_KINDS.map((k) => [k, stemSig(shownEdit(), k, S.pageHash, n)])));
}

// ---------------------------------------------------------------- the clock
function setTime(T, { show = true } = {}) {
  S.time = clamp(T, 0, duration());
  if (show) showFrame();
  emit('time'); updateTransport();
}
function showFrame() {
  const cl = clips(), n = nativeD();
  preview?.show(S.time, { same: sameVideo(cl, loadedClips(), n), clips: cl, native: n });
  if (S.review?.after && preview?.alt && !S.playing) {
    // reviewing: the side not on screen is kept at the same moment, so B shows it at once
    const onAlt = preview.showing === 'alt', other = effectiveClips(S.review.side === 'after' ? S.edit : S.review.after, n, scenes);
    preview.showBehind(S.time, { same: sameVideo(other, onAlt ? loadedClipsMain() : altLoaded?.clips || [], n), clips: other, native: n });
  }
}
const loadedClipsMain = () => S.loaded?.clips || [];
function play(rate = 1) {
  if (!S.loaded) return;
  const D = duration(), L = S.loop;
  if (rate > 0 && S.time >= D - 1 / FPS) S.time = L.on && L.in != null ? L.in : 0;
  if (rate > 0 && L.on && L.out != null && L.in != null && (S.time >= L.out || S.time < L.in)) S.time = L.in;
  S.playing = true; S.rate = rate;
  // the voice file is in page time: it plays through the clips the timeline shows (an edit not reloaded yet too)
  mixer.setTimeline({ clips: clips(), native: nativeD(), lines: view?.lines || S.loaded?.tracks?.voice?.lines || [] });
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
// an edit made while the server was gone: kept on screen, saved when it is back
const offline = { edit: null, told: false };
function setStatus(s, text) {
  const el = $('#status'); S.status = s;
  clearTimeout(setStatus.t);
  const label = { saving: 'Saving…', saved: 'Saved', error: text || 'Not saved', edited: 'Edited', idle: '' }[s] ?? '';
  el.dataset.s = s; el.textContent = label;
  if (s === 'error' && text) el.title = text === 'Offline' ? OFFLINE : text; else el.removeAttribute('title');
  if (s === 'saved') setStatus.t = setTimeout(() => settleStatus(), 1400);
  emit('status');
}
/** The pill at rest: offline, an edit not saved yet, edited, or nothing. */
function settleStatus() {
  if (!S.online) return setStatus('error', offline.edit ? 'Offline · not saved' : 'Offline');
  if (offline.edit) return setStatus('error', 'Not saved');
  setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited');
}

// The selection is of clips, not of places: when the clips change under it (undo, redo, an edit
// from disk, a save that failed) it follows the same clips, by what they are, else by their scene.
const near = (a, b) => Math.abs(a - b) < 1e-6;
function selectedClips() { const cl = clips(); return [...S.sel].filter((i) => cl[i]).map((i) => ({ ...cl[i], i })); }
function reselect(prev) {
  if (!prev.length) return;
  const cl = clips(), used = new Set();
  for (const p of prev) {
    let k = cl.findIndex((c, j) => !used.has(j) && c.scene === p.scene && near(c.in, p.in) && near(c.out, p.out) && near(c.speed, p.speed));
    if (k < 0) cl.forEach((c, j) => { if (!used.has(j) && c.scene === p.scene && (k < 0 || Math.abs(j - p.i) < Math.abs(k - p.i))) k = j; });
    if (k >= 0) used.add(k);
  }
  const same = used.size === S.sel.size && [...used].every((k) => S.sel.has(k));
  if (!same) setSelection(used, { quiet: true });
}
/** Show another edit (the server's): the view first, then the selection on the same clips, then everyone else. */
function showEdit(e) {
  const prev = selectedClips();
  S.edit = e; refreshView(); reselect(prev); emit('edit');
}

/** Editing is paused while a proposal is reviewed: say so, once. */
function paused() { toast('Editing is paused while you review', { kind: 'info', id: 'review-paused', detail: 'Accept or reject the suggestion, or press Esc to leave the review.', action: () => R.close(), actionLabel: 'Leave review', timeout: 3600 }); return false; }
function commit(next, { label, select, quiet } = {}) {
  if (S.review) return paused();
  let e;
  try { e = validateEdit(next, { native: nativeD() || undefined }); } catch (err) { toast(err.message.replace(/^edit: /, ''), { kind: 'error' }); return false; }
  S.edit = e;
  // the view before the selection, so whoever draws the selection sees the clips it is of
  refreshView();
  if (select) setSelection(new Set(select.filter((i) => i >= 0 && i < (e.clips.length || clips().length))), { quiet: true });
  emit('edit'); setStatus('saving');
  if (label && !quiet) announce(label);
  inflight++;
  saving = saving.then(() => save(e, label)).finally(() => { inflight--; if (!inflight && laterEvent) { const d = laterEvent; laterEvent = null; if (d.revision > S.saved.revision) adoptRemote(d); } });
  return true;
}
async function save(e, label) {
  try {
    const r = await api.putEdit(e, S.saved.revision);
    adoptState(r);
    if (offline.edit === e || S.edit === e) offline.edit = null;
    if (S.edit === e) S.edit = r.edit;
    setStatus('saved'); scheduleReload('edit');
  } catch (err) {
    if (err.status === 409 && err.body?.edit) {
      adoptState({ ...err.body, canUndo: S.canUndo, canRedo: S.canRedo });
      showEdit(S.saved.edit); setStatus('saved'); scheduleReload('edit');
      toast('The edit changed somewhere else', { kind: 'conflict', detail: 'You are looking at the latest version. Your last change was not saved.', action: () => commit(e, { label }), actionLabel: 'Apply mine again', timeout: 9000 });
    } else if (err.status === 400 && err.body?.buy) {
      showEdit(S.saved.edit); settleStatus();
      toast(err.message.replace(/^edit: /, ''), { kind: 'warn', detail: 'It comes with a Pro pack: install it to use it here.', action: () => window.open(err.body.buy, '_blank', 'noopener'), actionLabel: 'Get it', timeout: 8000 });
    } else if (err.status === 0) {
      // the server is gone: keep the change on screen and save it when it is back
      if (S.edit === e) offline.edit = e;
      settleStatus();
      if (!offline.told) { offline.told = true; toast(OFFLINE, { kind: 'error', id: 'offline-edit', detail: 'Your change is kept here and saved when the studio server is back.', timeout: 9000 }); }
    } else {
      showEdit(S.saved.edit); setStatus('error', 'Not saved');
      toast(`Not saved: ${err.message.replace(/^edit: /, '')}`, { kind: 'error' });
    }
  }
}
/** Back online: save the edit made while it was gone, unless the server's changed meanwhile. */
async function resync() {
  let r;
  try { r = await api.edit(); } catch { return; }
  const mine = offline.edit; offline.told = false;
  if (mine) {
    offline.edit = null;
    if (r.revision === S.saved.revision) { if (commit(mine, { label: 'Saved', quiet: true })) toast('Reconnected: your change is saved', { kind: 'success', id: 'reconnected', timeout: 2400 }); return; }
    adoptRemote({ ...r, by: 'reconnect' });
    toast('The edit changed while the server was away', { kind: 'conflict', detail: 'You are looking at its latest version. Your change was not saved.', action: () => commit(mine, { label: 'Applied again' }), actionLabel: 'Apply mine again', timeout: 0 });
    return;
  }
  if (r.revision !== S.saved.revision) adoptRemote({ ...r, by: 'reconnect' });
  else settleStatus();
  toast('Reconnected', { kind: 'success', id: 'reconnected', timeout: 1600 });
}
function adoptState(r) {
  S.saved = { edit: validateEdit(r.edit || emptyEdit()), revision: r.revision };
  if (r.canUndo != null) S.canUndo = !!r.canUndo;
  if (r.canRedo != null) S.canRedo = !!r.canRedo;
  if ('undoLabel' in r) S.undoLabel = r.undoLabel ?? null;
  if ('redoLabel' in r) S.redoLabel = r.redoLabel ?? null;
  emit('edit');
}
function adoptRemote(d) {
  adoptState(d); showEdit(S.saved.edit); scheduleReload('edit');
  settleStatus();
  if (d.by === 'file') toast('edit.json changed on disk', { id: 'edit-disk', detail: 'The timeline shows it now.' });
}
async function history(dir) {
  if (S.review) return paused();
  await saving; closePopover();
  if (dir === 'undo' ? !S.canUndo : !S.canRedo) { announce(`Nothing to ${dir}`); return; }
  try {
    const r = await (dir === 'undo' ? api.undo() : api.redo());
    adoptState(r); showEdit(S.saved.edit); scheduleReload('edit');
    settleStatus(); announce(dir === 'undo' ? 'Undone' : 'Redone');
  } catch (err) { toast(err.status === 0 ? OFFLINE : err.message, { kind: 'error', id: 'history-error' }); }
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
// a clip with new timing (a media clip keeps its file, and takes a new fit)
const retimed = (x, c) => (x.media ? { media: x.media, scene: null, in: c.in, out: c.out, speed: c.speed, fit: c.fit || x.fit || 'contain' } : { scene: x.scene, in: c.in, out: c.out, speed: c.speed });
// the frame under a trim: the page's, or for footage the file's
const frameAt = (c, p) => { if (c?.media && footage?.showFile(c, p)) chip(`File frame ${p.toFixed(2)} s`); else { preview.showNative(p); chip(`Page frame ${p.toFixed(2)} s`); } };
function liveClip(k, c) {
  const cl = clips().map((x, i) => (i === k ? retimed(x, c) : x));
  const prev = clips()[k];
  S.edit = withClips(cl); refreshView(); emit('edit');
  if (Math.abs(prev.in - c.in) > 1e-9) frameAt(prev, c.in);
  else if (Math.abs(prev.out - c.out) > 1e-9) frameAt(prev, Math.max(c.in, c.out - 1 / FPS));
}
function commitClip(k, c) { chip(null); const cl = clips().map((x, i) => (i === k ? retimed(x, c) : x)); if (!commit(withClips(cl), { label: 'Clip changed', select: [k] })) showEdit(S.saved.edit); showFrame(); }
function setText(key, v) { const text = { ...(S.edit.text || {}) }; if (v == null) delete text[key]; else text[key] = v; commit({ ...S.edit, text }, { label: 'Text changed' }); }
function setMute(kind, v) { commit({ ...S.edit, mute: { ...S.edit.mute, [kind]: !!v } }, { label: `${kind === 'sfx' ? 'Effects' : kind[0].toUpperCase() + kind.slice(1)} ${v ? 'muted' : 'on'}` }); mixer.applyMix(); }
function setSelection(sel, { quiet } = {}) { S.sel = sel; emit('selection'); if (sel.size === 1 && !quiet) { const c = view?.lay[[...sel][0]]; if (c) announce(`Selected ${c.scene || 'clip'}, ${c.len.toFixed(2)} seconds`); } }
function selectStep(d) {
  const n = view?.lay.length || 0; if (!n) return;
  const cur = S.sel.size ? [...S.sel][0] : clipAt(S.time, clips(), nativeD()) - (d > 0 ? 1 : -1);
  const k = clamp(cur + d, 0, n - 1); setSelection(new Set([k])); tl.reveal(view.lay[k].start);
}

// ---------------------------------------------------------------- the page in the preview
// Why the page reloads: 'page' (one of its files changed on disk) outranks 'edit' (the edit changed),
// which outranks 'format' and a plain 'reload'. A failure then blames the right thing.
const REASONS = ['reload', 'format', 'edit', 'page'];
let reloadTimer = null, reloadReason = null;
function scheduleReload(reason = 'reload') {
  if (!reloadReason || REASONS.indexOf(reason) > REASONS.indexOf(reloadReason)) reloadReason = reason;
  clearTimeout(reloadTimer); reloadTimer = setTimeout(() => { const r = reloadReason; reloadReason = null; loadPage(r); }, 90);
}
async function loadPage(reason = 'reload') {
  const p = S.project; if (!p?.page) return;
  const token = ++loadToken, seq = pageSeq;
  const slow = setTimeout(() => token === loadToken && loadingChip(S.loaded ? 'Updating the preview' : 'Loading the page'), S.loaded ? 350 : 0);
  try {
    const cur = await preview.load(p.page);
    if (!cur || token !== loadToken) return;
    const tr = cur.tracks;
    const first = !S.loaded;
    // the page's fingerprint as the server served it (unless the page has changed again since)
    let ph = null; try { ph = cur.win.__trailerkitPageHash || null; } catch { /* gone */ }
    if (ph && seq === pageSeq) S.pageHash = ph;
    S.loaded = { tracks: tr, clips: (tr.clips || []).map(({ scene, in: i, out, speed, media, fit }) => (media ? { media, scene: null, in: i, out, speed, fit } : { scene, in: i, out, speed })), studio: cur.studio, W: tr.W, H: tr.H, basic: !!cur.studio.basic };
    const nat = cur.studio.native;
    const changed = !S.native || Math.abs(S.native.duration - nat.duration) > 1e-6 || JSON.stringify(S.native.scenes) !== JSON.stringify(nat.scenes);
    S.native = { duration: nat.duration, scenes: nat.scenes || [] };
    scenes = baseScenes(S.native.scenes, p.storyboard, S.native.duration);
    // what the page told us, for the agent (AGENTIC.md §2): its own words (never the edited ones), and
    // its own style and score when this load shows them (no edit of its own over them)
    pageTexts = (tr.texts || []).map((t) => ({ key: t.key, text: t.original ?? t.text ?? '', scene: t.scene ?? null }));
    let le = null; try { le = cur.win.TRAILERKIT_EDIT || null; } catch { le = null; }
    if (!le?.style && tr.style) pageOwn.style = tr.style;
    if (!le?.score && tr.score) pageOwn.score = Object.fromEntries(['genre', 'bpm', 'key', 'scale'].filter((k) => tr.score[k] != null).map((k) => [k, tr.score[k]]));
    // the scenes are the timeline's (the page's own, else the storyboard's beats), so the agent names the clips the user sees
    const nb = { duration: S.native.duration, scenes: scenes.map(({ id, at, end }) => ({ id, at, end })), texts: pageTexts, ...pageOwn };
    const ns = JSON.stringify(nb);
    if (changed || ns !== nativeSig) { nativeSig = ns; api.native(nb).catch(() => { nativeSig = null; }); }
    S.pageError = null; wellState(null); document.body.classList.remove('no-page'); tl.idle = null;
    notice('page', null);
    $('#frame').classList.remove('empty');
    refreshView(); emit('tracks');
    setTime(Math.min(S.time, duration()));
    if (first) {
      document.body.classList.remove('is-loading'); tl.fit(false); restoreZoom();
      if (cur.studio.basic) notice('basic', 'This trailerkit runtime has no studio support yet: the edit is saved, but the preview shows the page as it is.');
    }
    const look = JSON.stringify([S.saved.edit.style, S.saved.edit.text, S.saved.edit.score, S.format]);
    if (look !== lookKey) { lookKey = look; fetchThumbs(); }
    if (S.review) { R.editChanged(); ensureAlt(); }
    loadAudio(cur, token);
  } catch (err) {
    if (token !== loadToken) return;
    const d = err.detail || { message: err.message };
    S.pageError = d;
    const msg = cleanUrls(d.message), at = pageLoc(d);
    if (!S.loaded) { document.body.classList.remove('is-loading'); pageErrorCard(d); }
    else if (reason === 'page' || notices.has('page') || isEmptyEdit(S.saved.edit)) {
      // a file of the page changed and broke it (or there is no edit to blame): a lasting banner, no Undo
      notice('page', `The page has an error: ${msg}${at ? ` (${at})` : ''}. The preview shows it as it was before; it reloads when the file changes again.`, { kind: 'err',
        actions: [['Copy', () => copyError(d)], ['Ask the agent to fix it', () => askAgent({ text: `The video page throws an error in the studio: ${msg}${at ? ` (${at})` : ''}. Please fix it.` })]] });
    } else toast('The page failed to load with this edit', { kind: 'error', id: 'edit-broke-page', detail: `${msg}${at ? ` (${at})` : ''}`, action: () => history('undo'), actionLabel: 'Undo', timeout: 10000 });
  } finally { clearTimeout(slow); if (token === loadToken) loadingChip(null); }
}
/**
 * The sound of the page just loaded. Each stem has a cache key (stems.js): the same key as the stem
 * playing keeps it (a text edit, a format the sound ignores); else the server's cache, else the page
 * synthesises it (seconds, for the music) and the result goes to the cache for next time. A stem made
 * for anything else is dropped at once, so a changed page or edit never plays the old sound.
 */
/**
 * A stem from the server: cached, or baked for us in the server's own headless tab (so the editor's
 * thread never synthesises it), waiting for the bake. null when the server can't (no browser there):
 * then the page in the preview makes it, as before.
 */
const bakeAsks = new Map();
async function serverStem(kind, key, le) {
  if (!key) return null;
  const got = await api.stem(kind, key);
  if (got) return got;
  const size = SIZES[S.format] || null, id = JSON.stringify([le, size]);
  if (!bakeAsks.has(id)) { if (bakeAsks.size > 24) bakeAsks.clear(); bakeAsks.set(id, api.bake({ edit: le, size })); }
  const job = await bakeAsks.get(id);
  if (!job?.id || job.state === 'off') { if (!job) bakeAsks.delete(id); return null; }
  noteBake(job);
  return api.stem(kind, key, { wait: 150 });
}
/** The server's bakes, for the music lane's progress (SSE "stems"). */
const bakes = new Map();
function noteBake(d) {
  if (!d?.id) return;
  bakes.set(d.id, { ...d, seen: performance.now() - (d.started ? Math.max(0, Date.now() - d.started) : 0) });
  if (bakes.size > 30) bakes.delete(bakes.keys().next().value);
  tl?.draw();
}
/** How far the bake of the sound being loaded is (0–1), or null when none is under way. */
function bakeProgress() {
  let best = null;
  for (const b of bakes.values()) {
    if (b.state !== 'building' && b.state !== 'queued') continue;
    const p = b.state === 'queued' || !b.est ? 0.02 : Math.min(0.95, (performance.now() - b.seen) / 1000 / b.est);
    if (best == null || p > best) best = p;
  }
  return best;
}
async function loadAudio(cur, token) {
  restoreMainStems(); // the main page's sound is worked out on the main side
  const voiceUrl = preview.voiceUrl();
  mixer.setTimeline({ clips: loadedClips(), native: nativeD(), lines: cur.tracks.voice?.lines || [] });
  mixer.setVoice(voiceUrl).then(() => tl.draw()).catch((e) => console.warn(e));
  let le = emptyEdit(), ph = S.pageHash, runtime = null, score = null;
  try {
    const w = cur.win;
    le = w.TRAILERKIT_EDIT ? validateEdit(w.TRAILERKIT_EDIT) : emptyEdit();
    ph = w.__trailerkitPageHash || S.pageHash || null; runtime = w.Trailerkit?.version ?? null; score = w.__trailerkitScore ?? null;
  } catch { /* the frame went away: keys from what we know */ }
  const n = cur.studio.native?.duration || nativeD();
  const stem = async (kind) => {
    const sig = stemSig(le, kind, ph, n);
    let key = null;
    try { key = ph ? await stemKey({ kind, pageHash: ph, runtime, native: n, edit: le, score, tracks: cur.tracks }) : null; } catch { key = null; }
    if (token !== loadToken) return;
    if (key && mixer.key[kind] === key) { mixer.resign(kind, sig); return; }
    mixer.clearStem(kind);
    if (kind === 'music') { scoreBuilding = true; tl.draw(); }
    const fn = cur.api.stems?.[kind];
    let data = null, made = false;
    if (fn && !le.mute[kind]) {
      const got = await serverStem(kind, key, le);
      if (token !== loadToken) return;
      if (got?.bytes) data = got.bytes;
      else if (!got?.none) {
        let b64 = null;
        try { b64 = await fn(); } catch (e) { console.warn('stem', kind, e); }
        if (b64) { data = b64ToBytes(b64); made = true; if (key) api.putStem(kind, key, data); }
        if (token !== loadToken) return;
      }
    }
    const buf = data ? await mixer.decode(data.slice(0)) : null;
    if (token !== loadToken) return;
    mixer.useStem(kind, buf, { key, sig });
    if (kind === 'music') S.stemSource = made ? 'page' : data ? 'cache' : null;
  };
  await Promise.all(STEM_KINDS.map((k) => stem(k).catch((e) => console.warn('stems', k, e))));
  if (token === loadToken) { scoreBuilding = false; tl.draw(); emit('stems'); if (S.review) pickFrame(); }
}

// ---------------------------------------------------------------- the review's second frame
/**
 * Keep the proposal's edit loaded in the preview's second frame (/page/…?edit=), so After shows its
 * text, style and score, and plays its sound. Until it is ready (and for a partial accept being
 * worked out), After is the main page seen through the proposal's clips.
 */
function ensureAlt() {
  const r = S.review, p = S.project; if (!r?.after || !p?.page || altUnsupported) return;
  if (JSON.stringify(r.after) === JSON.stringify(S.saved.edit)) return; // nothing to load: it is the edit on screen
  const want = JSON.stringify([r.after, S.format, pageSeq, S.saved.revision]);
  if (want === altWant) return;
  const first = altWant == null; altWant = want;
  if (JSON.stringify(r.after).length > 12000) { altUnsupported = 'long'; R.editChanged(); return; }
  clearTimeout(altTimer);
  altTimer = setTimeout(async () => {
    const edit = r.after;
    try {
      const alt = await preview.loadAlt(p.page, edit);
      if (want !== altWant || !S.review) return;
      let got = emptyEdit(); try { got = alt.win.TRAILERKIT_EDIT ? validateEdit(alt.win.TRAILERKIT_EDIT) : emptyEdit(); } catch { /* none */ }
      const lookOf = (e) => JSON.stringify([e.text || {}, e.style ?? null, e.score ?? null, e.mute || {}]);
      if (lookOf(got) !== lookOf(validateEdit(edit))) { altUnsupported = 'server'; preview.dropAlt(); R.editChanged(); return; } // the server ignored ?edit=
      altLoaded = { tracks: alt.tracks, clips: (alt.tracks.clips || []).map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })), edit, want, stems: null };
      pickFrame(); refreshView(); showFrame();
      altStems(alt, want);
    } catch (e) { if (!e.detail?.superseded) console.warn('review preview:', e.message); }
  }, first ? 0 : 240);
}
/** Which frame (and sound) After shows: the second frame once it holds exactly the proposal's edit. */
function pickFrame() {
  const r = S.review;
  const exact = !!(r && r.side === 'after' && altLoaded && preview.alt && JSON.stringify(altLoaded.edit) === JSON.stringify(r.after));
  preview.useAlt(exact);
  if (exact && altLoaded.stems) { if (!mainStems) mainStems = mixer.snapshot(); mixer.restore(altLoaded.stems); }
  else restoreMainStems();
  expectStems();
}
function restoreMainStems() { if (mainStems) { const m = mainStems; mainStems = null; mixer.restore(m); } }
/** The proposal's sound: the server's cache, else its page makes it (as loadAudio does for the main page). */
async function altStems(alt, want) {
  const w = alt.win; let le = emptyEdit(), ph = S.pageHash, runtime = null, score = null;
  try { le = w.TRAILERKIT_EDIT ? validateEdit(w.TRAILERKIT_EDIT) : emptyEdit(); ph = w.__trailerkitPageHash || S.pageHash || null; runtime = w.Trailerkit?.version ?? null; score = w.__trailerkitScore ?? null; } catch { /* gone */ }
  const n = nativeD(), main = mainStems || mixer.snapshot(), set = { buf: {}, peaks: {}, key: {}, sig: {} };
  await Promise.all(STEM_KINDS.map(async (kind) => {
    const sig = stemSig(le, kind, ph, n);
    let key = null; try { key = ph ? await stemKey({ kind, pageHash: ph, runtime, native: n, edit: le, score, tracks: alt.tracks }) : null; } catch { key = null; }
    if (key && main.key[kind] === key) { Object.assign(set, { buf: { ...set.buf, [kind]: main.buf[kind] }, peaks: { ...set.peaks, [kind]: main.peaks[kind] } }); set.key[kind] = key; set.sig[kind] = sig; return; }
    let data = null; const fn = alt.api.stems?.[kind];
    if (fn && !le.mute[kind]) {
      const got = await serverStem(kind, key, le);
      if (got?.bytes) data = got.bytes;
      else if (!got?.none) { let b64 = null; try { b64 = await fn(); } catch { b64 = null; } if (b64) { data = b64ToBytes(b64); if (key) api.putStem(kind, key, data); } }
    }
    const buf = data ? await mixer.decode(data.slice(0)).catch(() => null) : null;
    set.buf[kind] = buf; set.peaks[kind] = buf ? peaksOf(buf) : null; set.key[kind] = key; set.sig[kind] = sig;
  }));
  if (want !== altWant || !altLoaded || altLoaded.want !== want) return;
  altLoaded.stems = set; pickFrame(); tl.draw();
}
/** The review started, moved (side, variant, picks) or ended. */
function onReview() {
  if (!S.review) {
    clearTimeout(altTimer); altWant = null; altLoaded = null;
    preview.dropAlt(); restoreMainStems();
  } else { ensureAlt(); pickFrame(); }
  refreshView(); showFrame(); tl.draw();
  if (S.playing) { mixer.setTimeline({ clips: clips(), native: nativeD(), lines: view?.lines || [] }); mixer.restart(); }
}
const previewNote = () => (altUnsupported === 'server' ? 'This studio server previews clip changes only: text, style and score changes show once accepted.' : altUnsupported === 'long' ? 'This proposal is too large to preview its look: clip changes show exactly.' : null);
/** The filmstrip for the format on screen: frames of its shape, about 180 px tall. */
async function fetchThumbs() {
  const seq = ++thumbSeq, [W, H] = S.loaded ? [S.loaded.W, S.loaded.H] : DEFAULT[S.format];
  const aspect = W / H, w = clamp(Math.round(180 * aspect), 64, 320);
  try {
    const r = await api.thumbs(0.5, w, SIZES[S.format]);
    if (seq !== thumbSeq) return; // a newer request (another format) wins
    if (r.hash !== thumbHash) { thumbHash = r.hash; thumbMap = new Map(); } // a new look or shape: new frames
    thumbAspect = r.W && r.H ? r.W / r.H : aspect;
    for (const u of r.urls || []) thumbMap.set(u.t, u.url);
    syncThumbs();
  } catch (e) { /* no browser for thumbnails (503): placeholder frames */ if (seq === thumbSeq) { thumbAspect = aspect; syncThumbs(); } }
}
function syncThumbs() { S.thumbs = [...thumbMap].map(([t, url]) => ({ t, url })).sort((a, b) => a.t - b.t); emit('thumbs'); }

// ---------------------------------------------------------------- states in the preview well
function wellState(el) { const w = $('#well-state'); w.replaceChildren(...(el ? [el] : [])); }
/** A URL the page reported, as the file it is: /page/video.html?studio=1&rev=3.2 → video.html. */
function fileOf(u) {
  try {
    const x = new URL(u, location.href);
    if (x.origin !== location.origin) return u;
    const m = /^\/(page|runtime|packs|studio)\/(.*)$/.exec(x.pathname);
    return decodeURIComponent(m ? (m[1] === 'page' ? m[2] : `${m[1]}/${m[2]}`) : x.pathname.slice(1));
  } catch { return u; }
}
/** Where an error is: `video.html:42`, or ''. */
const pageLoc = (d) => (d?.source ? `${fileOf(d.source)}${d.line ? `:${d.line}` : ''}` : '');
const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An error message with the studio's own URLs as file names. */
const cleanUrls = (m) => String(m ?? '').replace(new RegExp(reEsc(location.origin) + '/[^\\s)\'"]*', 'g'), (u) => fileOf(u));
function copyError(d) { const at = pageLoc(d); navigator.clipboard?.writeText(`${cleanUrls(d.message)}${at ? ` (${at})` : ''}\n${cleanUrls(d.stack || '')}`).then(() => toast('Copied the error', { kind: 'success', timeout: 1600 })).catch(() => {}); }
function pageErrorCard(d) {
  const src = pageLoc(d);
  const pre = h('pre', cleanUrls(d.message), src ? h('span.src', src) : null);
  const card = h('div.card', { role: 'alert' }, h('div.card-ic', { html: icon('warning', { size: 18 }) }),
    h('h2', 'The page threw an error'),
    h('p', d.hint || 'The video page stopped before it was ready. This is the error it reported:'), pre,
    h('div.row',
      h('button.btn.sm.ghost', { type: 'button', onclick: () => copyError(d), html: icon('copy', { size: 14 }) + 'Copy' }),
      !isEmptyEdit(S.saved.edit) ? h('button.btn.sm', { type: 'button', onclick: () => history('undo') , html: icon('undo', { size: 14 }) + 'Undo the last edit' }) : null,
      h('button.btn.sm', { type: 'button', onclick: () => askAgent({ text: `The video page throws an error in the studio: ${cleanUrls(d.message)}${src ? ` (${src})` : ''}. Please fix it.` }), html: icon('sparkle', { size: 14 }) + 'Ask the agent to fix it' }),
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
// Lasting notices under the top bar, one row each, until what they say is over: the connection
// ('offline'), a page that broke when a file changed ('page'), a broken edit.json ('editjson'), an old
// runtime ('basic'), the server gone at start ('server').
const notices = new Map();
const NOTICE_ORDER = ['server', 'offline', 'page', 'editjson', 'basic'];
function notice(id, text, { kind = 'warn', spin = false, actions = [] } = {}) {
  if (text) notices.set(id, { text, kind, spin, actions }); else if (!notices.delete(id)) return;
  const b = $('#banner'), list = NOTICE_ORDER.filter((k) => notices.has(k)).map((k) => [k, notices.get(k)]);
  if (!list.length) { b.hidden = true; b.replaceChildren(); b.className = 'banner'; return; }
  b.hidden = false;
  b.className = 'banner' + (list.length > 1 ? ' multi' : list[0][1].kind === 'err' ? ' err' : '');
  const row = ([k, n]) => h('div.brow' + (n.kind === 'err' && list.length > 1 ? '.err' : ''), { dataset: { notice: k } },
    h('span', { class: n.spin ? 'spin' : '', html: icon(n.spin ? 'spinner' : n.kind === 'err' ? (k === 'offline' || k === 'server' ? 'offline' : 'warning') : 'info', { size: 15 }) }),
    h('span.grow', n.text),
    ...n.actions.map(([label, fn]) => h('button.btn.sm.ghost', { type: 'button', onclick: fn }, label)));
  if (list.length === 1) { const r = row(list[0]); b.replaceChildren(...r.childNodes); b.dataset.notice = list[0][0]; }
  else { b.replaceChildren(...list.map(row)); delete b.dataset.notice; }
}
/** edit.json on disk is broken (or fine again, with null). */
function editFileNotice(error) {
  if (!error) return notice('editjson', null);
  const why = String(error).replace(/^.*?edit\.json:\s*/, '').replace(/\.$/, '');
  notice('editjson', `edit.json has an error: ${why}. The studio keeps your last good edit; fix the file, or press Undo or Overwrite to replace it with the studio's edit.`, { kind: 'warn',
    actions: [['Overwrite', async () => { try { const r = await api.putEdit(S.saved.edit, S.saved.revision); adoptState(r); notice('editjson', null); toast('edit.json is the studio\u2019s edit again', { kind: 'success', timeout: 2400 }); } catch (e) { toast(e.message, { kind: 'error' }); } }]] });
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
  // the total follows the edit, so it is part of what changed, not only the time
  const tc = timecode(S.time), dur = timecode(duration()), rate = S.playing ? S.rate : 1, key = `${tc}|${dur}|${rate}`;
  if (key === lastTc) return; lastTc = key;
  tcNow.textContent = tc; tcDur.textContent = `/ ${dur}`; tcFrame.textContent = `f ${frameOf(S.time)}`;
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
    h('span.hint', { id: 'tl-hint', html: '<b>Drag</b> to reorder · <b>edges</b> trim · <b>Alt</b>-drag retimes · <b>⇧</b>-click selects more · <b>⇧</b>-drag skips snapping' }),
    h('span.grow'),
    h('div.zoom', ib('zoomOut', 'Zoom out', '−', () => tl.zoomBy(1 / 1.5)), zoomRange, ib('zoomIn', 'Zoom in', '+', () => tl.zoomBy(1.5)), ib('fit', 'Zoom to fit', '\\', () => tl.fit()), zoomLabel));
  syncSnap();
}
function syncSnap() { snapBtn.setAttribute('aria-pressed', S.snapping ? 'true' : 'false'); snapBtn.innerHTML = icon('magnet', { size: 14 }) + `<span>Snap ${S.snapping ? 'on' : 'off'}</span>`; snapBtn.style.color = S.snapping ? 'var(--ink)' : 'var(--ink4)'; }
function syncZoom() {
  if (!zoomRange || !tl) return;
  const k = (Math.log(tl.pps) - Math.log(tl.minPps())) / (Math.log(tl.maxPps()) - Math.log(tl.minPps()));
  zoomRange.value = String(Math.round(clamp(k, 0, 1) * 1000)); zoomRange.style.setProperty('--p', `${(clamp(k, 0, 1) * 100).toFixed(1)}%`);
  const pps = tl.pps; zoomLabel.textContent = Math.abs(pps - tl.fitNow()) < 0.01 ? 'fit' : pps >= FPS * 6 ? `${Math.round(pps / FPS)} px/f` : `${Math.round(pps)} px/s`;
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
    if (!S.requests.some((x) => x.id === r.id)) S.requests.push({ id: r.id, kind: o.kind || 'change', text: r.text || o.text || 'Bake the studio edit into the page, then reset edit.json.', scene: o.scene ?? null, at: o.at ?? null, state: r.state || 'pending', note: null, created: new Date().toISOString(), ...(r.runner ? { runner: r.runner } : {}) });
    emit('requests');
    toast(o.kind === 'bake' ? 'Asked your agent to bake the edit' : o.kind === 'notes' ? 'Sent your notes to your agent' : 'Sent to your agent', { kind: 'success', detail: askedDetail(r), timeout: 3600 });
    return true;
  } catch (err) { toast(err.message, { kind: 'error' }); return false; }
}
const FINAL = new Set(['done', 'failed']);
/** A render's news. Done and failed are final: a late progress line (or a stale list) never brings one back. */
function upsertRender(r) {
  const i = S.renders.findIndex((x) => x.id === r.id), prev = i >= 0 ? S.renders[i] : null;
  if (prev && FINAL.has(prev.state) && !FINAL.has(r.state)) return;
  if (i >= 0) S.renders[i] = { ...prev, ...r }; else S.renders.push(r);
  if (prev && prev.state !== 'done' && r.state === 'done') toast('Render finished', { kind: 'success', detail: (r.file || '').split(/[\\/]/).pop(), action: () => top.play(S.renders.find((x) => x.id === r.id)), actionLabel: 'Play', timeout: 8000 });
  if (prev && prev.state !== 'failed' && r.state === 'failed' && !r.cancelled) toast('The render failed', { kind: 'error', detail: String(r.error || '').split('\n')[0], action: () => top.drawer(), actionLabel: 'Details', timeout: 10000 });
  emit('renders');
}
/** Takes a request out of the history (pending, manual, failed or done). */
async function dismissRequest(r) {
  try { await api.dismissRequest(r.id); }
  catch (err) { if (err.status !== 404) { toast(err.message, { kind: 'error' }); return; } }
  S.requests = S.requests.filter((x) => x.id !== r.id); emit('requests'); announce('Request dismissed');
}
/** What a bake would put into the page, in words: [[what, how], …]. */
function bakeSummary(e, base) {
  const out = [], same = (a, b) => a.scene === b.scene && near(a.in, b.in) && near(a.out, b.out) && near(a.speed, b.speed);
  if (e.clips?.length) {
    // a split plays the same video: clips that continue each other count as one
    const merged = [];
    for (const c of e.clips) { const p = merged.at(-1); if (p && p.scene === c.scene && near(p.out, c.in) && near(p.speed, c.speed)) p.out = c.out; else merged.push({ ...c }); }
    const splits = e.clips.length - merged.length;
    const changed = merged.filter((c) => !base.some((b) => same(b, c))).length, removed = base.filter((b) => !e.clips.some((c) => c.scene === b.scene)).length;
    const kept = merged.filter((c) => base.some((b) => same(b, c))), order = kept.map((c) => base.findIndex((b) => same(b, c)));
    const moved = order.some((x, i) => i && x < order[i - 1]);
    const bits = [splits && `${splits} split`, changed && `${changed} changed`, removed && `${removed} cut`, moved && 'reordered'].filter(Boolean);
    out.push(['Timeline', `${e.clips.length} clip${e.clips.length === 1 ? '' : 's'}${bits.length ? ` (${bits.join(', ')})` : ''}`]);
  }
  const nt = Object.keys(e.text || {}).length;
  if (nt) out.push(['Text', `${nt} text${nt === 1 ? '' : 's'} rewritten`]);
  if (e.style) out.push(['Style', e.style]);
  if (e.score) out.push(['Score', e.score.preset || [e.score.genre, e.score.bpm && `${e.score.bpm} bpm`, e.score.key].filter(Boolean).join(' · ') || 'changed']);
  const muted = ['music', 'sfx', 'voice'].filter((k) => e.mute?.[k]).map((k) => (k === 'sfx' ? 'effects' : k));
  if (muted.length) out.push(['Muted', muted.join(', ')]);
  return out;
}
/** Bake: say what will go into the page, then ask the agent. */
function confirmBake() {
  const e = S.saved.edit;
  if (isEmptyEdit(e)) { toast('Nothing to bake: the edit is empty', { kind: 'info', timeout: 2400 }); return; }
  const base = nativeD() > 0 ? effectiveClips(emptyEdit(), nativeD(), scenes) : [];
  const go = h('button.btn.sm.primary', { type: 'button', autofocus: true, html: icon('sparkle', { size: 14 }) + 'Ask the agent to bake it' });
  const cancel = h('button.btn.sm.ghost', { type: 'button' }, 'Cancel');
  const m = modal(h('div', { style: { maxWidth: '460px' } },
    h('div.modal-h', h('h2', 'Bake the edit into the page?')),
    h('div', { style: { padding: '4px 20px 0' } },
      h('p.muted-note', { style: { margin: '6px 0 12px' } }, 'Your agent rewrites the page so it plays this by itself, then empties edit.json. This is what it will bake:'),
      h('ul.bake-list', ...bakeSummary(e, base).map(([k, v]) => h('li', h('b', k), h('span', v))))),
    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', padding: '0 20px 18px' } }, cancel, go)), { label: 'Bake the edit into the page' });
  cancel.onclick = () => m.close();
  go.onclick = async () => { go.disabled = true; if (await askAgent({ kind: 'bake', text: '' })) m.close(); else go.disabled = false; };
}

// ---------------------------------------------------------------- what this tab keeps per project
// format, playhead, loop and zoom, in localStorage under the page's path
let viewKey = null, persistTimer = null, savedZoom = null;
function persistNow() {
  clearTimeout(persistTimer); persistTimer = null;
  if (!viewKey || !S.loaded) return;
  const fit = tl && Math.abs(tl.pps - tl.fitNow()) < 0.01;
  try { localStorage.setItem(viewKey, JSON.stringify({ v: 1, format: S.format, time: +S.time.toFixed(3), loop: S.loop, zoom: tl ? { fit, pps: tl.pps, scrollX: tl.scrollX } : null })); } catch { /* full or off */ }
}
function persist() { if (viewKey && !persistTimer) persistTimer = setTimeout(persistNow, 400); }
function restoreView(p) {
  viewKey = `tk-studio:view:${p.file || p.page}`;
  let v = null;
  try { v = JSON.parse(localStorage.getItem(viewKey) || 'null'); } catch { v = null; }
  if (!v || v.v !== 1) return;
  if (SIZES[v.format] !== undefined) S.format = v.format;
  if (Number.isFinite(v.time) && v.time >= 0) S.time = v.time;
  if (v.loop && typeof v.loop === 'object') S.loop = { on: !!v.loop.on, in: Number.isFinite(v.loop.in) ? v.loop.in : null, out: Number.isFinite(v.loop.out) ? v.loop.out : null };
  savedZoom = v.zoom && !v.zoom.fit && v.zoom.pps > 0 ? v.zoom : null;
}
function restoreZoom() {
  if (savedZoom) { tl.zoomTo(savedZoom.pps, 0, false, savedZoom.scrollX ?? null); savedZoom = null; }
  emit('loop');
}

async function startRender(o = {}) {
  try { const r = await api.render({ format: S.format, ...(motionBlur ? { motionBlur } : {}), ...o }); upsertRender({ id: r.id, state: r.state || 'queued', format: o.format || S.format, at: Date.now(), progress: null, motionBlur: o.motionBlur ?? motionBlur }); announce('Render started'); }
  catch (err) { toast(err.message, { kind: 'error' }); }
}

// ---------------------------------------------------------------- start
async function boot() {
  $('#logo').innerHTML = logo(22);
  ensureUiStyle(); installTooltips();
  buildTransport(); buildToolbar(); buildSplitter();
  const frame = $('#frame');
  frame.append(h('div.frame-chip', { id: 'frame-chip' }), h('div.frame-big', { id: 'frame-big' }));
  frame.addEventListener('click', () => { if (S.loaded && !S.pageError) toggle(); });
  preview = new Preview($('#well'), frame);
  mixer = new Mixer();
  const hooks = {
    clips, loadedClips, project: projected, roleOf, beatOf: (id) => sceneOf(id)?.beat || null, peaks: (k) => mixer.peaks[k],
    scoreBuilding: () => scoreBuilding, bakeProgress, frameAspect: () => thumbAspect,
    select: setSelection, seek: (T, o) => { setTime(T); if (o?.scrub && performance.now() - lastBlip > 70) { lastBlip = performance.now(); mixer.blip(S.time); } },
    scrubStart: () => { wasPlaying = S.playing; if (S.playing) pause(); }, scrubEnd: () => { if (wasPlaying) play(1); wasPlaying = false; },
    previewNative: (p, c) => frameAt(c, p), mediaColor: () => MEDIA_COLOR, mediaStrip, trimStart: () => { if (S.playing) pause(); }, trimEnd: () => { chip(null); showFrame(); },
    commit: (cl, o) => commit(withClips(cl), o), loopChanged: () => emit('loop'), announce,
    reviewing: () => !!S.review, locked: () => !!S.review, reviewMark: R.mark, reviewGaps: R.gaps,
    notes: notesNow, noteFocus, noteClick: (n) => { if (S.playing) pause(); focusNote(n); },
    toggleMute: (k) => setMute(k, !S.edit?.mute?.[k]), toggleSolo: (k) => { S.solo.has(k) ? S.solo.delete(k) : S.solo.add(k); mixer.applyMix(); emit('mixer'); },
  };
  tl = new Timeline($('#tl-host'), hooks);
  tl.canvasBox.id = 'tl-focus';
  insp = new Inspector($('#inspector'), {
    clips, layout: () => view?.lay || [], native: nativeD, duration, roleOf, beatOf: (id) => sceneOf(id)?.beat || null, scenes: () => scenes,
    liveClip, commitClip, split, duplicate, remove, select: setSelection, setText, setMute, ask: askAgent, mediaView,
    bake: confirmBake, dismiss: dismissRequest,
    resetEdit: () => { if (isEmptyEdit(S.edit)) { announce('Nothing to reset'); return; } if (commit(emptyEdit(), { label: 'Edit reset', select: [] })) toast('The edit is reset to the page as it is', { action: () => history('undo'), actionLabel: 'Undo' }); },
    selectScene: (id) => { const k = view?.lay.findIndex((c) => c.scene === id) ?? -1; if (k >= 0) { setSelection(new Set([k])); setTime(view.lay[k].start); tl.reveal(view.lay[k].start); } },
  });
  mountAgent(insp);
  R.mountReview({
    ctx: opsCtx, current: () => S.edit, revision: () => S.saved.revision,
    adopt: (res) => { if (res?.edit && res.revision != null && res.revision >= S.saved.revision) { adoptState(res); showEdit(S.saved.edit); scheduleReload('edit'); settleStatus(); } },
    saveEdit: (e) => commit(e, { label: 'Accepted' }), undo: () => history('undo'),
    seek: (T) => { if (S.playing) pause(); setTime(T); }, reveal: (T) => tl.reveal(T), pause: () => { if (S.playing) pause(); },
    select: (sel) => setSelection(sel, { quiet: true }), cancelDrag: () => tl.cancel(), focusTimeline: () => tl.canvasBox.focus({ preventScroll: true }),
    redrawTimeline: () => tl.draw(), previewNote, insp, toolbar: $('#tl-toolbar'), corner: tl.headCorner,
  });
  on('review', onReview);
  let editRev = null;
  on('edit', () => { if (S.review || S.saved.revision !== editRev) { editRev = S.saved.revision; R.editChanged(); } });
  mountNotes({ insp, ask: askAgent, seek: (T) => { if (S.playing) pause(); setTime(T); }, reveal: (T) => tl.reveal(T), pause: () => { if (S.playing) pause(); }, review: (id) => R.open(id), redraw: () => tl?.draw(), focusTimeline: () => tl.canvasBox.focus({ preventScroll: true }) });
  footage = mountFootage({ preview, mixer, timeline: tl, clips, native: nativeD, commit: (cl, o) => commit(withClips(cl), o), seek: (T) => { setTime(T); tl.reveal(T); } });
  top = new TopBar($('#top-c'), $('#top-r'), {
    setFormat: (f) => { if (f === S.format) return; S.format = f; emit('project'); scheduleReload('format'); announce(`Format ${f}`); persist(); },
    setStyle: (s) => commit({ ...S.edit, style: s }, { label: s ? `Style ${s}` : 'The page’s own style' }),
    setScore: (sc) => commit({ ...S.edit, score: sc }, { label: 'Score changed' }),
    undo: () => history('undo'), redo: () => history('redo'), shortcuts: shortcutSheet,
    render: startRender, cancelRender: (r) => api.cancelRender(r.id).then(upsertRender).catch((e) => toast(e.message, { kind: 'error' })),
    exportRender: (r, presets) => api.exportRender(r.id, presets).then(upsertRender).catch((e) => toast(`Not exported: ${e.message}`, { kind: 'error' })),
    reveal: async (r) => { try { await navigator.clipboard.writeText(r.file); toast('Copied the path', { kind: 'success', detail: r.file, timeout: 3000 }); } catch { toast(r.file, { detail: 'The file is here' }); } },
    motionBlur: () => motionBlur > 0, setMotionBlur: (v) => { motionBlur = v ? 4 : 0; },
  });
  const actions = {
    toggle, stop: () => pause(), shuttle, step, home: () => step(-1e9), end: () => step(1e9),
    note: () => addAtPlayhead(),
    markIn: () => { S.loop.in = S.time; if (S.loop.out != null && S.loop.out <= S.time) S.loop.out = null; emit('loop'); announce(`Loop in at ${timecode(S.time)}`); },
    markOut: () => { S.loop.out = S.time; if (S.loop.in != null && S.loop.in >= S.time) S.loop.in = null; emit('loop'); announce(`Loop out at ${timecode(S.time)}`); },
    toggleLoop, clearLoop: () => { S.loop = { on: false, in: null, out: null }; emit('loop'); },
    undo: () => history('undo'), redo: () => history('redo'), split, remove, duplicate, render: () => startRender(),
    selectAll: () => setSelection(new Set(view?.lay.map((_, i) => i) || [])), selectStep,
    escape: () => { if (tl.cancel()) return; closePopover(); if (S.sel.size) setSelection(new Set()); },
    zoom: (f) => tl.zoomBy(f), fit: () => tl.fit(), toggleSnap, overlay, shortcuts: shortcutSheet,
  };
  addEventListener('keydown', (e) => { if (document.querySelector('.modal-back')) return; if (R.key(e)) return; handleKey(e, actions); });
  addEventListener('resize', () => placeGuides());

  // the project
  let p;
  try { p = await api.project(); }
  catch (err) {
    document.body.classList.remove('is-loading');
    notice('server', err.status === 0 ? OFFLINE : err.message, { kind: 'err' });
    wellState(h('div.card', h('div.card-ic', { html: icon('offline', { size: 18 }) }), h('h2', 'The studio server is not answering'), h('p', 'Start it again with ', h('code', 'trailerkit studio'), ' in your project, then reload this tab.'), h('div.row', h('button.btn.sm.primary', { type: 'button', onclick: () => location.reload(), html: icon('refresh', { size: 14 }) + 'Reload' }))));
    $('#frame').classList.add('empty'); document.body.classList.add('no-page'); tl.idle = 'Waiting for the studio server'; tl.draw();
    return;
  }
  S.project = p;
  S.pageHash = p.pageHash || null;
  if (p.page) restoreView(p);
  S.renders = p.renders || [];
  adoptState({ edit: p.edit || emptyEdit(), revision: p.revision ?? 0, canUndo: p.canUndo, canRedo: p.canRedo, undoLabel: p.undoLabel ?? null, redoLabel: p.redoLabel ?? null });
  S.edit = S.saved.edit;
  if (p.native?.duration) { S.native = { duration: p.native.duration, scenes: p.native.scenes || [] }; scenes = baseScenes(S.native.scenes, p.storyboard, S.native.duration); }
  document.title = `${p.storyboard?.product?.name || p.title || 'Video'} · trailerkit studio`;
  $('#proj-title').textContent = p.storyboard?.product?.name || p.title || p.page || 'Untitled';
  $('#proj-title').title = p.file || p.page || '';
  emit('project'); emit('renders');
  setStatus(isEmptyEdit(S.saved.edit) ? 'idle' : 'edited');
  if (p.editError) editFileNotice(p.editError);
  if (!p.page) { document.body.classList.remove('is-loading'); emptyCard(); insp.render(); tl.root.classList.add('tl-empty'); return; }
  if (S.native) refreshView();
  insp.render();
  api.requests().then((list) => { S.requests = list || []; emit('requests'); }).catch(() => {});
  api.proposals().then(R.setList).catch(() => R.listFailed());
  loadPage();
  on('time loop view', persist);
  addEventListener('pagehide', persistNow);

  // the server's events
  events({
    hello: () => {},
    edit: (d) => {
      if (!d) return;
      // edit.json on disk: broken (the server keeps the last good edit), or fine again
      if (d.error) editFileNotice(d.error); else editFileNotice(null);
      if (d.revision <= S.saved.revision) return;
      if (inflight) { laterEvent = d; return; }
      adoptRemote(d);
    },
    page: (d) => {
      // the same files as the page on screen (a write that changed nothing): nothing to reload
      if (d?.pageHash && d.pageHash === S.pageHash && S.loaded && !S.pageError) return;
      pageSeq++;
      if (d?.pageHash && d.pageHash !== S.pageHash) { S.pageHash = d.pageHash; expectStems(); } // the old sound is not this page's
      const files = (d?.files || []).slice(0, 3).join(', ') + ((d?.files?.length || 0) > 3 ? ` and ${d.files.length - 3} more` : '');
      toast('The page changed: reloading', { id: 'page-changed', detail: files || null, timeout: 1800 });
      api.project().then((np) => { S.project = { ...S.project, ...np }; scenes = baseScenes(S.native?.scenes || [], np.storyboard, nativeD()); emit('project'); }).catch(() => {});
      lookKey = null; scheduleReload('page');
    },
    render: (r) => r?.id && upsertRender(r),
    proposal: (d) => R.event(d),
    stems: (d) => noteBake(d),
    notes: (d) => notesEvent(d),
    thumbs: (d) => {
      // only the set this tab asked for (another format, or another tab's, is not ours)
      if (!d || (d.hash && d.hash !== thumbHash)) return;
      if (d.t == null) { if (d.done) fetchThumbs(); return; }
      thumbMap.set(d.t, d.url); clearTimeout(events.tt); events.tt = setTimeout(syncThumbs, 60);
    },
    request: (d) => {
      if (!d?.id) return;
      const r = S.requests.find((x) => x.id === d.id);
      if (d.state === 'dismissed') { if (r) { S.requests = S.requests.filter((x) => x.id !== d.id); emit('requests'); } return; }
      if (r) { const was = r.state; Object.assign(r, { state: d.state, note: d.note ?? r.note }, Array.isArray(d.proposals) ? { proposals: d.proposals } : {}); agentEvent(r, d); if (was !== 'done' && d.state === 'done') { const sg = S.proposals.filter((p) => (p.request === r.id || r.proposals?.includes(p.id)) && p.state === 'open'); toast('Your agent finished a request', { kind: 'success', detail: sg.length ? `${sg.length} suggestion${sg.length === 1 ? '' : 's'} to review` : d.note || r.text, timeout: 6000, ...(sg.length ? { action: () => R.open(sg[0].id), actionLabel: 'Review' } : {}) }); } if (was !== 'failed' && d.state === 'failed') toast('Your agent could not do a request', { kind: 'error', detail: d.note || r.text, timeout: 8000 }); emit('requests'); }
      else api.requests().then((list) => { S.requests = list || []; emit('requests'); }).catch(() => {});
    },
  }, async (online, wasDown) => {
    S.online = online; emit('online');
    if (!online) { notice('offline', `${OFFLINE} Reconnecting…`, { spin: true }); if (S.status !== 'saving') settleStatus(); return; }
    notice('offline', null); notice('server', null);
    if (wasDown) {
      // what happened while it was gone: the edit (ours to save, or theirs to show), the renders
      await resync();
      api.renders().then((list) => {
        list = list || [];
        // the server's list wins, except that a render it knows is never moved back from done or failed;
        // a live one it no longer knows (it restarted) is gone
        S.renders = S.renders.filter((x) => FINAL.has(x.state) || list.some((y) => y.id === x.id));
        for (const r of list) upsertRender(r);
        emit('renders');
      }).catch(() => {});
      api.requests().then((list) => { S.requests = list || []; emit('requests'); }).catch(() => {});
      api.proposals().then(R.setList).catch(() => {});
    } else settleStatus();
  });
}

window.__studio = { state, review: R, get altLoaded() { return altLoaded; }, get view() { return view; }, get preview() { return preview; }, get timeline() { return tl; }, get mixer() { return mixer; }, commit, setTime, play, pause, notices, toast, toasts: toastsShown, upsertRender, persistNow };
boot().catch((e) => { console.error(e); toast('The studio failed to start', { kind: 'error', detail: e.message, timeout: 0 }); });
