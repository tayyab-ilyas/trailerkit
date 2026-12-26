// The inspector: what is selected. A clip shows its timing (numeric fields that scrub by dragging
// their label), its beat from storyboard.json and the texts its scene animates, editable in place.
// With nothing selected, the video as a whole. Below, always: ask the agent, with its requests.
import { state, on, FPS, clamp, clock, timecode, secs, parseTime, roleColor, moodColor, ago, MOD } from './state.js';
import { CLIP_MIN, SPEED_MIN, SPEED_MAX } from './edit.js';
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
    this.root = root; this.hooks = hooks; this.key = null; this.fields = null;
    this.scroll = h('div.insp-scroll');
    this.askEl = h('div.ask');
    root.append(this.scroll, this.askEl);
    this.buildAsk();
    this.render();
    on('selection edit tracks project', () => this.render());
    on('requests', () => this.renderRequests());
    on('time', () => this.updateContext());
  }

  render() {
    const p = state.project;
    if (!p) { this.scroll.replaceChildren(this.skeleton()); return; }
    if (!p.page || (!state.loaded && state.pageError)) {
      this.key = null;
      this.scroll.replaceChildren(h('div.insp-idle', h('div.idle-ic', { html: icon(p.page ? 'warning' : 'film', { size: 18 }) }),
        h('b', p.page ? 'Nothing to inspect yet' : 'No video page yet'),
        h('span', p.page ? 'Once the page loads, select a clip in the timeline to edit its timing, words and look.' : 'When your agent writes one, it opens here: its scenes, words and sound, ready to cut.')));
      return;
    }
    if (!state.loaded) { this.scroll.replaceChildren(this.skeleton()); return; }
    const clips = this.hooks.clips(), sel = [...state.sel].filter((i) => i < clips.length);
    const k = sel.length === 1 ? sel[0] : null;
    const key = k != null ? `clip:${k}:${clips.length}:${clips[k]?.scene}` : sel.length > 1 ? `multi:${sel.join(',')}` : 'video';
    if (key === this.key && this.fields) { this.update(k); return; }
    this.key = key; this.fields = null;
    const scroll = this.scroll.scrollTop;
    this.scroll.replaceChildren(...(k != null ? this.clipView(k) : sel.length > 1 ? this.multiView(sel) : this.videoView()));
    if (key === this.lastKey) this.scroll.scrollTop = scroll;
    this.lastKey = key;
    this.updateContext();
  }

  skeleton() {
    return h('div', h('div.insp-head', h('span.sk.sk-text', { style: { width: '80px' } }), h('div', { style: { height: '10px' } }), h('span.sk.sk-text', { style: { width: '160px', height: '16px' } })),
      ...[0, 1, 2].map(() => h('div.sec', h('span.sk.sk-text', { style: { width: '64px' } }), h('div', { style: { height: '12px' } }), h('div.grid2', h('span.sk', { style: { height: '30px' } }), h('span.sk', { style: { height: '30px' } })))));
  }

  // ---------------------------------------------------------------- a clip
  clipView(k) {
    const lay = this.hooks.layout(), c = lay[k], beat = this.hooks.beatOf(c.scene), role = this.hooks.roleOf(c.scene), col = roleColor(role);
    const native = this.hooks.native();
    const head = h('div.insp-head',
      h('div.insp-kicker', h('span.role-dot', { style: { background: col } }), role || 'clip', h('span', { style: { color: 'var(--ink5)' } }, '·'), `clip ${k + 1} of ${lay.length}`),
      h('div.insp-title', h('span', c.scene || 'Untitled range')),
      h('div.insp-sub', `${clock(c.start)} → ${clock(c.start + c.len)} · ${c.len.toFixed(2)}s in the video`),
      h('div.tags', beat?.mood ? h('span.tag', h('i', { style: { background: moodColor(beat.mood) } }), beat.mood) : null,
        c.speed !== 1 ? h('span.tag', { html: icon('speed', { size: 12 }) + `<span>${+c.speed.toFixed(2)}×</span>` }) : null,
        Math.abs(c.out - c.in - (beat ? beat.end - beat.at : c.out - c.in)) > 0.02 && beat ? h('span.tag', 'trimmed') : null));
    // timing
    const live = (x) => this.hooks.liveClip(k, x), commit = (x) => this.hooks.commitClip(k, x);
    const cur = () => this.hooks.layout()[k];
    const fIn = numField({ label: 'In', value: c.in, min: 0, max: c.out - CLIP_MIN, aria: 'In point, page seconds', onLive: (v) => live({ ...cur(), in: v }), onCommit: (v) => commit({ ...cur(), in: clamp(v, 0, cur().out - CLIP_MIN) }) });
    const fOut = numField({ label: 'Out', value: c.out, min: c.in + CLIP_MIN, max: native, aria: 'Out point, page seconds', onLive: (v) => live({ ...cur(), out: v }), onCommit: (v) => commit({ ...cur(), out: clamp(v, cur().in + CLIP_MIN, native) }) });
    const fLen = numField({ label: 'Dur', value: c.len, min: CLIP_MIN, aria: 'Duration in the video', onLive: (v) => { const x = cur(); live({ ...x, out: Math.min(native, x.in + v * x.speed) }); }, onCommit: (v) => { const x = cur(); commit({ ...x, out: clamp(x.in + v * x.speed, x.in + CLIP_MIN, native) }); } });
    const fSpd = numField({ label: 'Speed', value: c.speed, unit: '×', step: 0.05, min: SPEED_MIN, max: SPEED_MAX, fmt: (v) => v.toFixed(2), parse: (s) => +String(s).replace(/[x×]/gi, ''), aria: 'Speed', onLive: (v) => live({ ...cur(), speed: v }), onCommit: (v) => commit({ ...cur(), speed: v }) });
    const presets = [0.5, 1, 1.5, 2].map((s) => h('button.chip', { type: 'button', 'aria-pressed': Math.abs(c.speed - s) < 1e-6 ? 'true' : 'false', onclick: () => commit({ ...cur(), speed: s }) }, `${s}×`));
    this.fields = { fIn, fOut, fLen, fSpd, presets, k };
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
  update(k) {
    const f = this.fields; if (!f || k == null) return;
    const c = this.hooks.layout()[k]; if (!c) return;
    for (const [fld, v] of [[f.fIn, c.in], [f.fOut, c.out], [f.fLen, c.len], [f.fSpd, c.speed]]) if (!fld.scrubbing && document.activeElement !== fld.input) fld.set(v);
    f.presets.forEach((b) => b.setAttribute('aria-pressed', Math.abs(c.speed - parseFloat(b.textContent)) < 1e-6 ? 'true' : 'false'));
    const sub = this.scroll.querySelector('.insp-sub'); if (sub) sub.textContent = `${clock(c.start)} → ${clock(c.start + c.len)} · ${c.len.toFixed(2)}s in the video`;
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
      h('div.insp-sub', `${clock(D)}${Math.abs(D - native) > 0.01 ? ` · page ${clock(native)}` : ''} · ${tr ? `${tr.W}×${tr.H}` : state.format}`),
      h('div.tags', h('span.tag', `${this.hooks.clips().length} clips`), tr?.style ? h('span.tag', tr.style) : null, tr?.score?.genre ? h('span.tag', `${tr.score.genre} · ${Math.round(tr.score.bpm)} bpm`) : null, e.clips?.length ? h('span.tag', { style: { color: '#ffb08f' } }, 'edited') : null));
    const mute = h('div.toggles', ...[['music', 'Music', 'music'], ['sfx', 'Sound effects', 'effects'], ['voice', 'Voiceover', 'voice']].map(([k, label, ic]) => {
      const sw = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': e.mute?.[k] ? 'false' : 'true', 'aria-label': label });
      const row = h('div.tg', { onclick: (ev) => { ev.preventDefault(); this.hooks.setMute(k, !e.mute?.[k]); } }, h('span.tg-l', { html: icon(ic, { size: 14 }) + `<span>${label}</span>` }), sw);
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
    return [head,
      h('div.sec', h('div.sec-h', h('h3', 'Sound'), h('span.aside', 'preview and render')), mute),
      beats.length ? h('div.sec', h('div.sec-h', h('h3', 'Beats'), h('span.aside', `${beats.length} in storyboard`)), list) : null,
      this.textsSection(null),
      h('div.sec', h('div.sec-h', h('h3', 'Edit')),
        h('p.muted-note', { style: { margin: '0 0 10px' } }, 'The edit is a layer over the page (edit.json). Bake it to make the page play it natively.'),
        h('div', { style: { display: 'flex', gap: '6px' } },
          h('button.btn.sm', { type: 'button', onclick: () => this.hooks.bake(), html: icon('sparkle', { size: 14 }) + 'Bake into page' }),
          h('button.btn.sm.ghost', { type: 'button', onclick: () => this.hooks.resetEdit(), html: icon('reset', { size: 14 }) + 'Reset edit' })))].filter(Boolean);
  }

  // ---------------------------------------------------------------- texts
  textsSection(scene) {
    const all = (state.loaded?.tracks?.texts || []).filter((t) => (t.original ?? t.text ?? '').replace(/[^\p{L}]/gu, '').length >= 2);
    let list = scene ? all.filter((t) => t.scene === scene) : all;
    const unmarked = scene && !list.length && all.length && all.every((t) => t.scene == null);
    if (unmarked) { list = all; scene = null; }
    const sec = h('div.sec', h('div.sec-h', h('h3', 'Text'), h('span.aside', scene ? `${list.length} in this scene` : `${list.length} on the page`)));
    if (unmarked) sec.append(h('p.muted-note', { style: { margin: '-2px 0 10px' } }, 'The page does not mark its scenes, so this is all of its text.'));
    if (!list.length) { sec.append(h('p.muted-note', scene ? 'No editable text is animated in this scene.' : 'The page reports no editable text.')); return sec; }
    const box = h('div.texts');
    let filter = '';
    const draw = () => {
      box.replaceChildren(...list.filter((t) => !filter || (t.text + ' ' + (state.edit?.text?.[t.key] || '')).toLowerCase().includes(filter)).slice(0, scene ? 40 : 60).map((t) => this.textRow(t)));
    };
    if (!scene && list.length > 6) {
      const inp = h('input', { type: 'search', placeholder: 'Find text', 'aria-label': 'Find text', oninput: () => { filter = inp.value.trim().toLowerCase(); draw(); }, onkeydown: (e) => e.stopPropagation() });
      sec.append(h('div.search', { html: icon('zoomIn', { size: 14 }) }, inp));
    }
    draw(); sec.append(box);
    return sec;
  }
  textRow(t) {
    const orig = t.original ?? t.text, edited = state.edit?.text?.[t.key];
    const ta = h('textarea', { rows: '1', spellcheck: 'true', 'aria-label': `Text ${t.key}` });
    ta.value = edited ?? orig;
    const row = h('div.tx' + (edited != null && edited !== orig ? '.changed' : ''));
    const was = h('span.k', { title: orig }, `was “${orig.length > 40 ? orig.slice(0, 39) + '…' : orig}”`);
    const reset = h('button.icon-btn.sm.reset', { type: 'button', 'aria-label': 'Restore the original text', 'data-tip': 'Restore original', html: icon('reset', { size: 13 }), onclick: () => { ta.value = orig; flush(); } });
    let timer = null;
    const flush = () => { clearTimeout(timer); timer = null; const v = ta.value; const cur = state.edit?.text?.[t.key] ?? orig; if (v === cur) return; row.classList.toggle('changed', v !== orig); this.hooks.setText(t.key, v === orig ? null : v); };
    ta.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(flush, 800); });
    ta.addEventListener('blur', flush);
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); flush(); ta.blur(); } if (e.key === 'Escape') { ta.value = state.edit?.text?.[t.key] ?? orig; ta.blur(); } });
    row.append(h('div.tx-meta', h('span.tagname', t.tag || 'text'), was, reset), ta);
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
    this.reqList.replaceChildren(...list.slice(0, 20).map((r) => h('div.req', { dataset: { id: r.id } },
      h('div.req-top', h('span.state.' + (r.state || 'pending'), { 'aria-label': `State: ${r.state}` }, ({ pending: 'Waiting for agent', working: 'Working', done: 'Done', failed: 'Failed' })[r.state] || r.state),
        r.kind === 'bake' ? h('span.tag', 'bake') : null, r.scene ? h('span', r.scene) : null, h('span.grow'), h('span', ago(r.created))),
      h('div.req-text', r.text),
      r.note ? h('div.req-note', r.note) : null)));
  }
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
