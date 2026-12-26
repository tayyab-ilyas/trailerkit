// What the timeline draws, derived from the page in the preview (its tracks(), in the video time of
// the edit it was loaded with) and the clips the timeline shows now (which, mid-drag or before the
// reload, can differ). Every event is taken back to page time and through the new clips, so the
// whole timeline follows a drag at once; the page's own report takes over after the reload.
import { layout, warp, unwarp, clipCuts, clipsFromScenes, videoToNative, nativeToVideo } from './edit.js';
import { sameVideo } from './preview.js';

/** The scenes to start from: the page's own, else the storyboard's beats (ids made from roles). */
export function baseScenes(nativeScenes, storyboard, native) {
  const beats = storyboard?.beats || [];
  if (nativeScenes?.length) return nativeScenes.map((s) => ({ ...s, beat: beats.find((b) => b.id === s.id) || null }));
  if (!beats.length) return [];
  const seen = new Map();
  return beats.filter((b) => Number.isFinite(+b.at)).map((b, i) => {
    let id = b.id || String(b.role || 'beat').toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'beat';
    if (!b.id) { const n = (seen.get(id) || 0) + 1; seen.set(id, n); if (n > 1) id += '-' + n; }
    const end = Number.isFinite(+b.end) ? +b.end : beats[i + 1]?.at ?? native;
    return { id, at: +b.at, end: Math.min(native ?? end, end), beat: b };
  });
}

/** The clips the timeline shows: the edit's, else one per scene (the same video as no edit). */
export function effectiveClips(edit, native, scenes) {
  if (edit?.clips?.length) return edit.clips;
  if (!(native > 0)) return [];
  return clipsFromScenes(scenes.map(({ id, at, end }) => ({ id, at, end })), native);
}

/**
 * The timeline's view of `clips`: layout, duration and every track, in video time.
 * `loaded` = { clips, tracks } of the page in the preview.
 */
export function project(clips, loaded, native) {
  const lay = layout(clips, native), D = lay.length ? lay.at(-1).start + lay.at(-1).len : native;
  const tr = loaded?.tracks;
  const base = { lay, D, camera: [], fx: [], sfx: [], cuts: clipCuts(clips, native), lines: [], captions: null, sections: [], drop: null, score: tr?.score || null, texts: tr?.texts || [], media: [] };
  if (!tr) return base;
  const lc = loaded.clips || [];
  if (sameVideo(clips, lc, native)) {
    return { ...base, camera: tr.camera || [], fx: tr.fx || [], sfx: tr.sfx || [], cuts: [...new Set([...(tr.cuts || []), ...base.cuts])].sort((a, b) => a - b),
      lines: tr.voice?.lines || [], captions: tr.captions || null, sections: tr.score?.sections || [], drop: tr.score?.drop ?? null, media: tr.media || [], direct: true };
  }
  const pt = (T) => unwarp(warp(T, lc, native), clips, native);
  const rng = (a, b) => videoToNative(a, b, lc, native).flatMap((s) => nativeToVideo(s.a, s.b, clips, native));
  const loadedCuts = new Set(clipCuts(lc, native).map((t) => t.toFixed(4)));
  const cuts = (tr.cuts || []).filter((t) => !loadedCuts.has((+t).toFixed(4))).flatMap(pt);
  const sections = [];
  for (const s of tr.score?.sections || []) for (const r of rng(s.at, s.end)) sections.push({ at: r.a, end: r.b, mood: s.mood });
  sections.sort((a, b) => a.at - b.at);
  const merged = []; for (const s of sections) { const p = merged.at(-1); if (p && p.mood === s.mood && Math.abs(p.end - s.at) < 1e-3) p.end = s.end; else merged.push({ ...s }); }
  const span = (m) => (m.dur > 1e-3 ? rng(m.at, m.at + m.dur).map((r) => ({ ...m, at: r.a, dur: r.b - r.a })) : pt(m.at).map((t) => ({ ...m, at: t })));
  return {
    ...base,
    camera: (tr.camera || []).flatMap(span).sort((a, b) => a.at - b.at),
    fx: (tr.fx || []).flatMap(span).sort((a, b) => a.at - b.at),
    sfx: (tr.sfx || []).flatMap((s) => pt(s.at).map((t) => ({ ...s, at: t }))).sort((a, b) => a.at - b.at),
    cuts: [...new Set([...cuts, ...base.cuts].map((t) => +t.toFixed(4)))].sort((a, b) => a - b),
    lines: (tr.voice?.lines || []).flatMap((l) => rng(l.at, l.end).map((r) => ({ text: l.text, at: r.a, end: r.b, words: (l.words || []).flatMap((w) => pt(w.at).filter((t) => t >= r.a - 1e-6 && t <= r.b + 1e-6).map((t) => ({ w: w.w, at: t, end: t + (w.end - w.at) }))) }))).sort((a, b) => a.at - b.at),
    captions: tr.captions ? (() => { const r = rng(tr.captions.at, tr.captions.end); return r.length ? { at: r[0].a, end: r.at(-1).b } : null; })() : null,
    sections: merged.map((s, i) => ({ ...s })),
    drop: tr.score?.drop != null ? pt(tr.score.drop)[0] ?? null : null,
    media: (tr.media || []).flatMap((m) => pt(m.at).map((t) => ({ ...m, at: t }))),
  };
}

/** Video time T of the timeline's clips → video time of the page in the preview (null when cut there). */
export function toLoaded(T, clips, loadedClips, native) {
  const p = warp(T, clips, native);
  return unwarp(p, loadedClips, native)[0] ?? null;
}
