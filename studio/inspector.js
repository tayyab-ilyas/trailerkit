// The inspector: what is selected. A clip shows its timing (numeric fields that scrub by dragging
// their label), its beat from storyboard.json and the texts its scene animates, editable in place.
// With nothing selected, the video as a whole. Below, always: ask the agent, with its requests.
import { state, on, FPS, clamp, clock, timecode, secs, parseTime, roleColor, moodColor, ago, MOD } from './state.js';
import { CLIP_MIN, SPEED_MIN, SPEED_MAX, isEmptyEdit as isEmpty } from './edit.js';
import { icon } from './icons.js';
import { h } from './ui.js';

/** A number field: type a value, drag its label to scrub (Shift: fine), arrows to step. */
export function numField({ label, value, fmt = (v) => v.toFixed(2), parse = parseTime, step = 1 / FPS, min = -Infinity, max = Infinity, unit = 's', onLive, onCommit, ro = false, aria }) {
  const input = h('input', { type: 'text', inputmode: 'decimal', spellcheck: 'false', 'aria-label': aria || label, readonly: ro || null });
  const lab = h('label', { title: ro ? '' : `Drag to change · Shift for fine steps` }, label);
  const el = h('div.num' + (ro ? '.ro' : ''), lab, input, unit ? h('span.unit', unit) : null);
  let v = value, scrub = null;
  const show = () => { if (document.activeElement !== input) input.value = fmt(v); };
  const set = (x, commit) => { x = clamp(x, min, max); if (!Number.isFinite(x)) return; v = x; input.value = fmt(v); (commit ? onCommit : onLive)?.(v); };
  show();
  if (!ro) {
    lab.addEventListener('pointerdown', (e) => { e.preventDefault(); lab.setPointerCapture(e.pointerId); scrub = { x: e.clientX, v0: v, moved: false }; el.classList.add('scrubbing'); });
    lab.addEventListener('pointermove', (e) => { if (!scrub) return; const dx = e.clientX - scrub.x; if (Math.abs(dx) > 1) scrub.moved = true; if (scrub.moved) set(scrub.v0 + Math.round(dx / 2) * step * (e.shiftKey ? 0.2 : 1), false); });
    lab.addEventListener('pointerup', () => { if (!scrub) return; const moved = scrub.moved; scrub = null; el.classList.remove('scrubbing'); if (moved) onCommit?.(v); else input.focus(); });
    input.addEventListener('focus', () => { input.value = fmt(v); setTimeout(() => input.select(), 0); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); const x = parse(input.value); if (Number.isFinite(x)) set(x, true); else input.value = fmt(v); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); input.value = fmt(v); input.blur(); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); set(v + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1), true); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => { const x = parse(input.value); if (Number.isFinite(x) && Math.abs(x - v) > 1e-9) set(x, true); else input.value = fmt(v); });
  }
  return { el, set: (x) => { v = x; if (!scrub) show(); }, get scrubbing() { return !!scrub; }, input };
}

export class Inspector {
  constructor(root, hooks) {
    this.root = root; this.hooks = hooks; this.id = null; this.sig = null; this.fields = null; this.textRows = []; this.textFilter = '';
    this.scroll = h('div.insp-scroll');
    this.askEl = h('div.ask');
    root.append(this.scroll, this.askEl);
    this.buildAsk();
    this.render();
    on('selection edit tracks project review', () => this.render());
    on('requests', () => this.renderRequests());
    on('time', () => this.updateContext());
    // the view is recomputed after an edit lands (a proposal accepted, the page reloaded): its length follows
    on('view', () => this.updateVideoSub());
  }

  /**
   * The inspector is a function of the selected clip, the edit and the view: what it shows is drawn
   * again whenever any of it changes. `id` is the view (a clip by index, several, the video) and
   * `sig` what its structure shows (the clip's scene, its beat, the texts it lists, the look);
   * a change of either rebuilds it, keeping the text box being typed in. Everything else (timing,
   * tags, the text in each box) is set by update() on every render.
   */
  render() {
    const p = state.project;
    if (!p) { this.id = null; this.scroll.replaceChildren(this.skeleton()); return; }
    if (!p.page || (!state.loaded && state.pageError)) {
      this.id = null;
      this.scroll.replaceChildren(h('div.insp-idle', h('div.idle-ic', { html: icon(p.page ? 'warning' : 'film', { size: 18 }) }),
        h('b', p.page ? 'Nothing to inspect yet' : 'No video page yet'),
        h('span', p.page ? 'Once the page loads, select a clip in the timeline to edit its timing, words and look.' : 'When your agent writes one, it opens here: its scenes, words and sound, ready to cut.')));
      return;
    }
    if (!state.loaded) { this.id = null; this.scroll.replaceChildren(this.skeleton()); return; }
    // reviewing a proposal (review.js): its panel stands in for the clip's fields, so nothing is edited
    if (state.review && this.reviewPanel) {
      if (this.id !== 'review') { this.id = 'review'; this.sig = null; this.fields = null; this.textRows = []; this.scroll.replaceChildren(this.reviewPanel()); this.scroll.scrollTop = 0; }
      this.root.classList.add('reviewing'); return;
    }
    this.root.classList.remove('reviewing');
    const lay = this.hooks.layout(), n = lay.length, sel = [...state.sel].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
    const k = sel.length === 1 ? sel[0] : null;
    const id = k != null ? `clip:${k}` : sel.length > 1 ? 'multi' : 'video';
    const sig = k != null ? this.clipSig(k, lay) : sel.length > 1 ? JSON.stringify([sel, sel.map((i) => +(lay[i]?.len ?? 0).toFixed(4))]) : this.videoSig();
    if (id === this.id && sig === this.sig) { this.update(k); return; }
    const keep = this.focused(), sameView = id === this.id, scroll = this.scroll.scrollTop;
    this.id = id; this.sig = sig; this.fields = null; this.textRows = [];
    this.scroll.replaceChildren(...(k != null ? this.clipView(k) : sel.length > 1 ? this.multiView(sel) : this.videoView()));
    if (sameView) this.scroll.scrollTop = scroll;
    this.update(k);
    this.refocus(keep);
    this.updateContext();
  }

  /** What a clip's view is built from (not its timing, tags or text values: update() sets those). */
  clipSig(k, lay) {
    const c = lay[k], beat = this.hooks.beatOf(c.scene);
    return JSON.stringify([lay.length, c.scene, this.hooks.roleOf(c.scene), beat, this.textList(c.scene).sig, c.media ?? null, c.fit ?? null, c.media ? !!state.edit?.mute?.media : null]);
  }
  videoSig() {
    const p = state.project, tr = state.loaded?.tracks, e = state.edit || {};
    return JSON.stringify([p.storyboard?.product?.name || p.title, +this.hooks.duration().toFixed(3), +this.hooks.native().toFixed(3), tr?.W, tr?.H, state.format,
      this.hooks.clips().length, tr?.style, tr?.score?.genre, tr?.score?.bpm, !!e.clips?.length, e.mute, isEmpty(e),
      this.hooks.scenes().map((b) => [b.id, b.at, b.beat?.role, b.beat?.caption, b.beat?.shows]), this.textList(null).sig]);
  }

  /** The text box (or search) being typed in, to put back after a rebuild. */
  focused() {
    const a = document.activeElement;
    if (!a || !this.scroll.contains(a)) return null;
    if (a.type === 'search') return { search: true, start: a.selectionStart, end: a.selectionEnd };
    const row = this.textRows.find((r) => r.ta === a);
    if (!row) return null;
    row.cancel();
    return { key: row.key, value: a.value, shown: row.shown(), start: a.selectionStart, end: a.selectionEnd };
  }
  refocus(keep) {
    if (!keep) return;
    if (keep.search) { const s = this.scroll.querySelector('input[type="search"]'); if (s) { s.focus({ preventScroll: true }); try { s.setSelectionRange(keep.start, keep.end); } catch {} } return; }
    const row = this.textRows.find((r) => r.key === keep.key);
    if (row) row.restore(keep);
  }

  skeleton() {
    return h('div', h('div.insp-head', h('span.sk.sk-text', { style: { width: '80px' } }), h('div', { style: { height: '10px' } }), h('span.sk.sk-text', { style: { width: '160px', height: '16px' } })),
      ...[0, 1, 2].map(() => h('div.sec', h('span.sk.sk-text', { style: { width: '64px' } }), h('div', { style: { height: '12px' } }), h('div.grid2', h('span.sk', { style: { height: '30px' } }), h('span.sk', { style: { height: '30px' } })))));
  }

  // ---------------------------------------------------------------- a clip
  clipView(k) {
    if (this.hooks.layout()[k]?.media && this.hooks.mediaView) return this.hooks.mediaView(this, k); // footage (footage.js)
    const lay = this.hooks.layout(), c = lay[k], beat = this.hooks.beatOf(c.scene), role = this.hooks.roleOf(c.scene), col = roleColor(role);
    const native = this.hooks.native();
    const sub = h('div.insp-sub'), tags = h('div.tags');
    const head = h('div.insp-head',
      h('div.insp-kicker', h('span.role-dot', { style: { background: col } }), role || 'clip', h('span', { style: { color: 'var(--ink5)' } }, '·'), `clip ${k + 1} of ${lay.length}`),
      h('div.insp-title', h('span', c.scene || 'Untitled range')),
      sub, tags);
    // timing
    const live = (x) => this.hooks.liveClip(k, x), commit = (x) => this.hooks.commitClip(k, x);
    const cur = () => this.hooks.layout()[k];
    const fIn = numField({ label: 'In', value: c.in, min: 0, max: c.out - CLIP_MIN, aria: 'In point, page seconds', onLive: (v) => live({ ...cur(), in: v }), onCommit: (v) => commit({ ...cur(), in: clamp(v, 0, cur().out - CLIP_MIN) }) });
    const fOut = numField({ label: 'Out', value: c.out, min: c.in + CLIP_MIN, max: native, aria: 'Out point, page seconds', onLive: (v) => live({ ...cur(), out: v }), onCommit: (v) => commit({ ...cur(), out: clamp(v, cur().in + CLIP_MIN, native) }) });
    const fLen = numField({ label: 'Dur', value: c.len, min: CLIP_MIN, aria: 'Duration in the video', onLive: (v) => { const x = cur(); live({ ...x, out: Math.min(native, x.in + v * x.speed) }); }, onCommit: (v) => { const x = cur(); commit({ ...x, out: clamp(x.in + v * x.speed, x.in + CLIP_MIN, native) }); } });
    const fSpd = numField({ label: 'Speed', value: c.speed, unit: '×', step: 0.05, min: SPEED_MIN, max: SPEED_MAX, fmt: (v) => v.toFixed(2), parse: (s) => +String(s).replace(/[x×]/gi, ''), aria: 'Speed', onLive: (v) => live({ ...cur(), speed: v }), onCommit: (v) => commit({ ...cur(), speed: v }) });
    const presets = [0.5, 1, 1.5, 2].map((s) => h('button.chip', { type: 'button', 'aria-pressed': Math.abs(c.speed - s) < 1e-6 ? 'true' : 'false', onclick: () => commit({ ...cur(), speed: s }) }, `${s}×`));
    this.fields = { fIn, fOut, fLen, fSpd, presets, k, sub, tags, beat };
    const timing = h('div.sec',
      h('div.sec-h', h('h3', 'Timing'), h('span.aside', 'page seconds')),
      h('div.grid2', fIn.el, fOut.el, fLen.el, fSpd.el),
      h('div.chips', presets),
      h('div', { style: { display: 'flex', gap: '6px', marginTop: '12px' } },
        h('button.btn.sm', { type: 'button', onclick: () => this.hooks.split(), 'data-tip': 'Split at the playhead', 'data-keys': 'S', html: icon('split', { size: 14 }) + 'Split' }),
        h('button.btn.sm', { type: 'button', onclick: () => this.hooks.duplicate(), 'data-tip': 'Duplicate', 'data-keys': `${MOD} D`, html: icon('duplicate', { size: 14 }) + 'Duplicate' }),
        h('div', { style: { flex: 1 } }),
        h('button.btn.sm.ghost.danger', { type: 'button', onclick: () => this.hooks.remove(), 'data-tip': 'Ripple delete', 'data-keys': 'Del', 'aria-label': 'Delete clip', html: icon('trash', { size: 14 }) })));
    const out = [head, timing];
    // the beat
    if (beat) {
      const kv = h('dl.kv');
      const add = (k2, v) => { if (v == null || (Array.isArray(v) && !v.length) || v === '') return; kv.append(h('dt', k2), h('dd', Array.isArray(v) ? v.map((x, i) => [i ? h('br') : null, h('q', x)]) : k2 === 'Caption' || k2 === 'Voice' ? h('q', v) : v)); };
      add('Caption', beat.caption); add('Voice', beat.vo); add('Shows', beat.shows); add('Camera', beat.camera);
      add('Beat', `${secs(beat.at ?? 0)} → ${secs(beat.end ?? 0)} in the page`);
      out.push(h('div.sec', h('div.sec-h', h('h3', 'Storyboard'), h('span.aside', 'storyboard.json')), kv));
    }
    out.push(this.textsSection(c.scene));
    return out;
  }
  /** Everything that follows the edit without a rebuild: timing, tags, and the words in each text box. */
  videoSubText() {
    const tr = state.loaded?.tracks, D = this.hooks.duration(), native = this.hooks.native();
    return `${clock(D)}${Math.abs(D - native) > 0.01 ? ` · page ${clock(native)}` : ''} · ${tr ? `${tr.W}×${tr.H}` : state.format}`;
  }
  updateVideoSub() { if (this.id === 'video' && this.videoSub?.isConnected) this.videoSub.textContent = this.videoSubText(); }

  update(k) {
    if (k == null) this.updateVideoSub();
    const f = this.fields;
    if (f && k != null) {
      const c = this.hooks.layout()[k];
      if (c) {
        for (const [fld, v] of [[f.fIn, c.in], [f.fOut, c.out], [f.fLen, c.len], [f.fSpd, c.speed]]) if (!fld.scrubbing && document.activeElement !== fld.input) fld.set(v);
        f.presets.forEach((b) => b.setAttribute('aria-pressed', Math.abs(c.speed - parseFloat(b.textContent)) < 1e-6 ? 'true' : 'false'));
        f.sub.textContent = `${clock(c.start)} → ${clock(c.start + c.len)} · ${c.len.toFixed(2)}s in the video`;
        const beat = f.beat, trimmed = beat && Math.abs(c.out - c.in - (beat.end - beat.at)) > 0.02;
        f.tags.replaceChildren(...[beat?.mood ? h('span.tag', h('i', { style: { background: moodColor(beat.mood) } }), beat.mood) : null,
          c.speed !== 1 ? h('span.tag', { dataset: { tag: 'speed' }, html: icon('speed', { size: 12 }) + `<span>${+c.speed.toFixed(2)}×</span>` }) : null,
          trimmed ? h('span.tag', { dataset: { tag: 'trimmed' } }, 'trimmed') : null].filter(Boolean));
      }
    }
    for (const r of this.textRows) r.sync();
  }

  multiView(sel) {
    const lay = this.hooks.layout(), total = sel.reduce((s, i) => s + (lay[i]?.len || 0), 0);
    return [h('div.insp-head', h('div.insp-kicker', 'selection'), h('div.insp-title', h('span', `${sel.length} clips`)), h('div.insp-sub', `${total.toFixed(2)}s together`)),
      h('div.sec', h('div', { style: { display: 'flex', gap: '6px' } },
        h('button.btn.sm', { type: 'button', onclick: () => this.hooks.remove(), html: icon('trash', { size: 14 }) + 'Delete all' }),
        h('button.btn.sm.ghost', { type: 'button', onclick: () => this.hooks.select(new Set()) }, 'Clear')))];
  }

  // ---------------------------------------------------------------- the video
  videoView() {
    const p = state.project, tr = state.loaded?.tracks, D = this.hooks.duration(), native = this.hooks.native();
    const e = state.edit || {};
    const head = h('div.insp-head',
      h('div.insp-kicker', 'video'),
      h('div.insp-title', h('span', p.storyboard?.product?.name || p.title || 'Video')),
      this.videoSub = h('div.insp-sub', this.videoSubText()),
      h('div.tags', h('span.tag', `${this.hooks.clips().length} clips`), tr?.style ? h('span.tag', tr.style) : null, tr?.score?.genre ? h('span.tag', `${tr.score.genre} · ${Math.round(tr.score.bpm)} bpm`) : null, e.clips?.length ? h('span.tag', { style: { color: '#ffb08f' } }, 'edited') : null));
    const mute = h('div.toggles', ...[['music', 'Music', 'music'], ['sfx', 'Sound effects', 'effects'], ['voice', 'Voiceover', 'voice']].map(([k, label, ic]) => {
      const sw = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': e.mute?.[k] ? 'false' : 'true', 'aria-label': label });
      const row = h('div.tg', { onclick: (ev) => { ev.preventDefault(); this.hooks.setMute(k, !state.edit?.mute?.[k]); } }, h('span.tg-l', { html: icon(ic, { size: 14 }) + `<span>${label}</span>` }), sw);
      return row;
    }));
    const beats = this.hooks.scenes();
    const list = h('div.beats', ...beats.map((b) => {
      const role = b.beat?.role || this.hooks.roleOf(b.id);
      return h('button.beat', { type: 'button', onclick: () => this.hooks.selectScene(b.id) },
        h('span.role-dot', { style: { background: roleColor(role) } }),
        h('span', h('span.b-id', b.id), h('span.b-sub', [].concat(b.beat?.caption || b.beat?.shows || '').join(' · ') || role || '')),
        h('span.b-t', clock(b.at, 1)));
    }));
    const empty = isEmpty(e);
    return [head,
      h('div.sec', h('div.sec-h', h('h3', 'Sound'), h('span.aside', 'preview and render')), mute),
      beats.length ? h('div.sec', h('div.sec-h', h('h3', 'Beats'), h('span.aside', `${beats.length} in storyboard`)), list) : null,
      this.textsSection(null),
      h('div.sec', h('div.sec-h', h('h3', 'Edit')),
        h('p.muted-note', { style: { margin: '0 0 10px' } }, empty ? 'Nothing is edited yet: the video is the page as it is. Cut, retime or change words, then bake it into the page.' : 'The edit is a layer over the page (edit.json). Bake it to make the page play it natively.'),
        h('div', { style: { display: 'flex', gap: '6px' } },
          h('button.btn.sm', { type: 'button', disabled: empty, 'aria-disabled': empty ? 'true' : null, title: empty ? 'Nothing to bake: the edit is empty' : 'Ask your agent to bake the edit into the page', onclick: () => this.hooks.bake(), html: icon('sparkle', { size: 14 }) + 'Bake into page' }),
          h('button.btn.sm.ghost', { type: 'button', disabled: empty, onclick: () => this.hooks.resetEdit(), html: icon('reset', { size: 14 }) + 'Reset edit' })))].filter(Boolean);
  }

  // ---------------------------------------------------------------- texts
  /** The texts a scene (or, with null, the page) lists, and a signature of that list. */
  textList(scene) {
    const all = (state.loaded?.tracks?.texts || []).filter((t) => (t.original ?? t.text ?? '').replace(/[^\p{L}]/gu, '').length >= 2);
    let list = scene ? all.filter((t) => t.scene === scene) : all;
    const unmarked = !!(scene && !list.length && all.length && all.every((t) => t.scene == null));
    if (unmarked) { list = all; scene = null; }
    return { list, scene, unmarked, sig: list.map((t) => `${t.key}\u0001${t.original ?? t.text}\u0001${t.tag}`).join('\u0002') };
  }
  textsSection(scene0) {
    const { list, scene, unmarked } = this.textList(scene0);
    const sec = h('div.sec', h('div.sec-h', h('h3', 'Text'), h('span.aside', scene ? `${list.length} in this scene` : `${list.length} on the page`)));
    if (unmarked) sec.append(h('p.muted-note', { style: { margin: '-2px 0 10px' } }, 'The page does not mark its scenes, so this is all of its text.'));
    if (!list.length) { sec.append(h('p.muted-note', scene ? 'No editable text is animated in this scene.' : 'The page reports no editable text.')); return sec; }
    const box = h('div.texts');
    const searching = !scene && list.length > 6;
    const draw = () => {
      const filter = searching ? this.textFilter : '';
      for (const r of this.textRows.filter((x) => x.box === box)) r.cancel();
      this.textRows = this.textRows.filter((x) => x.box !== box);
      box.replaceChildren(...list.filter((t) => !filter || (t.text + ' ' + (t.original ?? '') + ' ' + (state.edit?.text?.[t.key] || '')).toLowerCase().includes(filter)).slice(0, scene ? 40 : 60).map((t) => this.textRow(t, box)));
    };
    if (searching) {
      const inp = h('input', { type: 'search', placeholder: 'Find text', 'aria-label': 'Find text', value: this.textFilter, oninput: () => { this.textFilter = inp.value.trim().toLowerCase(); draw(); }, onkeydown: (e) => e.stopPropagation() });
      inp.value = this.textFilter;
      sec.append(h('div.search', { html: icon('zoomIn', { size: 14 }) }, inp));
    }
    draw(); sec.append(box);
    return sec;
  }
  /**
   * A text box. It shows the edit's text for its key (or the page's); `shown` is what it last
   * showed, so focus and blur without typing never write anything, and an undo or a change on disk
   * puts the current text in it (unless it is being typed in).
   */
  textRow(t, box) {
    const orig = t.original ?? t.text;
    const current = () => state.edit?.text?.[t.key] ?? orig;
    const ta = h('textarea', { rows: '1', spellcheck: 'true', 'aria-label': `Text ${t.key}` });
    const row = h('div.tx');
    const was = h('span.k', { title: orig }, `was “${orig.length > 40 ? orig.slice(0, 39) + '…' : orig}”`);
    const warn = h('div.tx-warn', { role: 'status', hidden: true }, 'Empty: this text will disappear from the video. Restore it with ↺.');
    const reset = h('button.icon-btn.sm.reset', { type: 'button', 'aria-label': 'Restore the original text', 'data-tip': 'Restore original', html: icon('reset', { size: 13 }), onclick: () => { ta.value = orig; flush(); } });
    let shown = null, timer = null;
    const mark = (v) => { row.classList.toggle('changed', v !== orig); warn.hidden = !(v.trim() === '' && orig.trim() !== ''); };
    const sync = () => { if (timer || document.activeElement === ta) return; const v = current(); if (ta.value !== v) ta.value = v; shown = v; mark(v); };
    const flush = () => { clearTimeout(timer); timer = null; const v = ta.value; if (v === shown) return; shown = v; mark(v); this.hooks.setText(t.key, v === orig ? null : v); };
    ta.addEventListener('input', () => { mark(ta.value); clearTimeout(timer); timer = setTimeout(flush, 800); });
    ta.addEventListener('blur', () => { flush(); sync(); });
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); flush(); ta.blur(); } if (e.key === 'Escape') { clearTimeout(timer); timer = null; ta.value = shown ?? current(); mark(ta.value); ta.blur(); } });
    row.append(h('div.tx-meta', h('span.tagname', t.tag || 'text'), was, reset), ta, warn);
    this.textRows.push({
      key: t.key, ta, box, sync, shown: () => shown,
      cancel: () => { clearTimeout(timer); timer = null; },
      restore: (k) => { shown = k.shown; ta.value = k.value; mark(k.value); ta.focus({ preventScroll: true }); try { ta.setSelectionRange(k.start, k.end); } catch {} if (k.value !== k.shown) timer = setTimeout(flush, 800); },
    });
    sync();
    return row;
  }

  // ---------------------------------------------------------------- ask the agent
  // (the context chips are filled by updateContext)
  buildAsk() {
    this.askText = h('textarea', { placeholder: 'Ask your agent to change something…', 'aria-label': 'Ask the agent', rows: '2' });
    this.ctxScene = h('button.ctx', { type: 'button', 'aria-pressed': 'true', 'data-tip': 'Include the selected scene', hidden: true });
    this.ctxTime = h('button.ctx', { type: 'button', 'aria-pressed': 'true', 'data-tip': 'Include the playhead time' });
    for (const b of [this.ctxScene, this.ctxTime]) b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'));
    this.sendBtn = h('button.send', { type: 'button', 'aria-label': 'Send to the agent', 'data-tip': 'Send', 'data-keys': `${MOD} ↵`, disabled: true, html: icon('send', { size: 15 }) });
    this.askText.addEventListener('input', () => (this.sendBtn.disabled = !this.askText.value.trim()));
    this.askText.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.send(); } if (e.key === 'Escape') this.askText.blur(); });
    this.sendBtn.addEventListener('click', () => this.send());
    this.reqList = h('div.reqs', { role: 'log', 'aria-label': 'Requests to the agent' });
    this.reqCount = h('span.aside', { style: { fontSize: '11px', color: 'var(--ink4)' } });
    this.askEl.append(
      h('div.ask-h', h('h3', { html: icon('sparkle', { size: 14 }) + '<span>Ask the agent</span>' }), this.reqCount),
      h('div.ask-box', this.askText, h('div.ask-foot', this.ctxScene, this.ctxTime, h('div.grow'), this.sendBtn)),
      this.reqList);
    this.renderRequests();
    this.updateContext();
  }
  updateContext() {
    const k = state.sel.size === 1 ? [...state.sel][0] : null, c = k != null ? this.hooks.layout()[k] : null;
    if (c?.scene) { this.ctxScene.hidden = false; this.ctxScene.innerHTML = `${icon('scenes', { size: 12 })}<b>${esc(c.scene)}</b>`; } else this.ctxScene.hidden = true;
    const tc = `<b>${timecode(state.time)}</b>`; if (this.ctxTime.innerHTML !== icon('clock', { size: 12 }) + tc) this.ctxTime.innerHTML = icon('clock', { size: 12 }) + tc;
  }
  async send() {
    const text = this.askText.value.trim(); if (!text) return;
    const k = state.sel.size === 1 ? [...state.sel][0] : null, c = k != null ? this.hooks.layout()[k] : null;
    const scene = !this.ctxScene.hidden && this.ctxScene.getAttribute('aria-pressed') === 'true' ? c?.scene : null;
    const at = this.ctxTime.getAttribute('aria-pressed') === 'true' ? +state.time.toFixed(3) : null;
    this.sendBtn.disabled = true;
    const ok = await this.hooks.ask({ text, scene: scene ?? undefined, at: at ?? undefined, selection: c ? { clip: k, in: c.in, out: c.out, speed: c.speed } : undefined });
    if (ok) { this.askText.value = ''; } else this.sendBtn.disabled = false;
  }
  renderRequests() {
    const list = [...state.requests].sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const open = list.filter((r) => r.state === 'pending' || r.state === 'working').length;
    this.reqCount.textContent = open ? `${open} open` : list.length ? `${list.length} sent` : '';
    this.reqList.hidden = !list.length;
    // a request nobody is working on can be dismissed (✕): pending (manual or never picked up), failed or done
    const canDismiss = (r) => r.state !== 'working' && !(r.runner && r.runner.started && !r.runner.finished);
    this.reqList.replaceChildren(...list.slice(0, 20).map((r) => h('div.req', { dataset: { id: r.id } },
      h('div.req-top', h('span.state.' + (r.state || 'pending'), { 'aria-label': `State: ${r.state}` }, ({ pending: 'Waiting for agent', working: 'Working', done: 'Done', failed: 'Failed' })[r.state] || r.state),
        r.kind === 'bake' ? h('span.tag', 'bake') : r.kind === 'notes' ? h('span.tag', 'notes') : null, r.scene ? h('span', r.scene) : null, h('span.grow'), h('span', ago(r.created)),
        canDismiss(r) && this.hooks.dismiss ? h('button.icon-btn.sm.req-x', { type: 'button', 'aria-label': `Dismiss this request: ${String(r.text || '').slice(0, 60)}`, 'data-tip': 'Dismiss', html: icon('close', { size: 12 }), onclick: () => this.hooks.dismiss(r) }) : null),
      h('div.req-text', r.text),
      r.note ? h('div.req-note', r.note) : null)));
  }
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
