// `trailerkit mcp`: an MCP server (stdio) that lets any MCP client (Claude Desktop, Claude Code,
// Cursor, VS Code, ...) make launch videos with trailerkit, without the skill system.
//
// Tools: init, doctor, guide, check_storyboard, analyze_music, snap (returns the contact sheet as an image), render and
// render_status (renders take minutes, so they run as jobs the agent polls; render with hyperframes exports a
// HyperFrames project instead, as the same kind of job), and for changing one scene: list_beats and
// preview_beat (render with beat renders just that scene), and list_packs (installed premium packs, docs/packs.md).
// studio_requests and studio_resolve work the requests the user sends from `trailerkit studio` (skill/studio.md);
// studio_state, studio_edit, studio_look and studio_proposals put the agent on the studio's timeline: it
// reads it, proposes edits with the editor's own operations, looks at the result, and the user accepts
// or rejects each proposal in the studio (studio/AGENTIC.md).
// Resources: the skill's docs at trailerkit://docs/<name>. Prompt: launch_video.
//
// stdout carries the protocol: nothing in this process may print to it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import ffmpegStatic from 'ffmpeg-static';
import { init, skillDocs } from './init.mjs';
import { doctor, describeDoctor } from './doctor.mjs';
import { render, snap, listBeats, look } from './render.mjs';
import { readEdit, editSummary } from './applyedit.mjs';
import { describeBeats } from './scenes.mjs';
import { exportHyperFrames } from './hyperframes.mjs';
import { storyboardSnaps } from './storyboard.mjs';
import { analyzeMusic, scoreFromRef, describe } from './musicref.mjs';
import { RIGHTS_NOTICE } from './sync.mjs';
import { beatMap, writeBeatMap, describeMap } from './beatmap.mjs';
import { describeSync } from './syncscore.mjs';
import { parseSize, withSuffix } from './formats.mjs';
import { generateVoice, writeVoice, describeVoice, providers as voiceProviders } from './voice.mjs';
import { listPacks, describePacks, scoreFromPreset, packsDir } from './packs.mjs';
import { findPageDir, readRequests, resolvePage, resolveRequest, studioDir } from './studio.mjs';
import { ctxFor, linkProposals, propose, readCurrent, readNative, readProposals, withdrawProposals, writeJsonAtomic } from './proposals.mjs';
import { notesWithState } from './notes.mjs';
import { applyOps, describeTimeline, diffEdits, timelineRows } from '../studio/ops.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const INSTRUCTIONS = `trailerkit makes short launch videos for software projects. The agent reads the project, \
writes a storyboard for the user to approve, rebuilds the product's UI as one HTML page with the trailerkit \
runtime, checks its own frames, and renders an MP4 with a generated soundtrack. Start with the launch_video \
prompt, or call init and then guide with topic "workflow", and follow that workflow exactly. When the user edits the \
video in trailerkit studio (a local timeline editor), work on the same timeline: studio_state reads it, studio_edit \
proposes a change made of the editor's own operations (cuts, trims, order, speed, texts, style, score, mutes; \
variants for open-ended asks), studio_look shows you the frames, and the user accepts or rejects each proposal in \
the studio. Their requests come through studio_requests; follow guide topic "studio".`;

const TOPICS = {
  workflow: 'SKILL.md',
  style: 'style.md',
  styles: 'styles.md',
  storyboard: 'storyboard.md',
  review: 'review.md',
  music: 'music.md',
  voice: 'voice.md',
  motion: 'motion.md',
  revise: 'revise.md',
  studio: 'studio.md',
  components: 'components.md',
  'page-contract': 'page-contract.md',
  template: 'template.html',
  example: 'example.html',
};

const MCP_PREFACE = `> You are using trailerkit through its MCP server. Follow the workflow below with these substitutions:
> - Install the files with the \`init\` tool.
> - Check \`storyboard.json\` with the \`check_storyboard\` tool before showing it to the user.
> - Instead of \`snap … --storyboard …\`, call the \`snap\` tool with \`page\` and \`storyboard\`. It returns the contact
>   sheet as an image: look at it and go through the review checklist.
> - Instead of \`render\`, call the \`render\` tool, then \`render_status\` with \`wait_seconds\` until it is done.
> - For \`motion <spec>\` (optional; topic "motion"), run the CLI: \`npx ${PKG.name} motion <spec> --out trailerkit/motion.js\`.
> - Instead of \`music <song>\`, call \`analyze_music\` (\`--map\` is its \`map\`); instead of \`render --music-ref\`, pass \`music_ref\` to \`render\`.
> - To change one scene (guide topic "revise"): instead of \`beats\`, call \`list_beats\`; instead of \`snap --beat <id>\`,
>   call \`preview_beat\`; instead of \`render --beat <id>\`, pass \`beat\` to \`render\`.
> - Requests from \`trailerkit studio\` (guide topic "studio"): read them with \`studio_requests\` and mark each one with \`studio_resolve\`.
>   Timeline changes go through \`studio_state\`, \`studio_edit\` (a proposal the user accepts) and \`studio_look\`.
> - The references this file links to are available from the \`guide\` tool (topics: style, styles, storyboard,
>   review, music, voice, motion, revise, studio, components, page-contract, template, example) and as resources at trailerkit://docs/<file>.

`;

// ---------------------------------------------------------------- helpers
const abs = (p) => resolve(process.cwd(), p);
const text = (t) => ({ type: 'text', text: t });
const fail = (e) => ({ isError: true, content: [text(e instanceof Error ? e.message : String(e))] });
const ffmpegPath = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  return p && existsSync(p) ? p : null;
};

function requireFile(p, what, exts) {
  const f = abs(p);
  if (!existsSync(f) || !statSync(f).isFile()) throw new Error(`${what} not found: ${f}`);
  if (exts && !exts.includes(extname(f).toLowerCase())) throw new Error(`${what} must be ${exts.join(' or ')}: ${f}`);
  return f;
}

function stripFrontmatter(md) {
  return md.replace(/^---\n[\s\S]*?\n---\n+/, '');
}

/** A JPEG of the contact sheet, small enough for a model to look at (falls back to the PNG). */
function sheetImage(sheetPng) {
  const ff = ffmpegPath();
  if (ff) {
    const jpg = sheetPng.replace(/\.png$/i, '.jpg');
    const r = spawnSync(ff, ['-y', '-loglevel', 'error', '-i', sheetPng, '-vf', "scale='min(1440,iw)':-2", '-q:v', '4', jpg], { encoding: 'utf8' });
    if (r.status === 0 && existsSync(jpg)) return { type: 'image', data: readFileSync(jpg).toString('base64'), mimeType: 'image/jpeg' };
  }
  return { type: 'image', data: readFileSync(sheetPng).toString('base64'), mimeType: 'image/png' };
}

/** Duration, frame size and loudness of a finished MP4 (best effort). */
function mediaStats(file) {
  const stats = { bytes: statSync(file).size };
  const ff = ffmpegPath();
  if (!ff) return stats;
  const r = spawnSync(ff, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=framelog=quiet:peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
  const err = String(r.stderr);
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  if (d) stats.seconds = +d[1] * 3600 + +d[2] * 60 + +d[3];
  const size = err.match(/Video: .*?(\d{3,5})x(\d{3,5})/);
  if (size) stats.size = `${size[1]}×${size[2]}`;
  const I = err.match(/I:\s*(-?[\d.]+) LUFS/);
  if (I) stats.lufs = +I[1];
  const peak = err.match(/Peak:\s*(-?[\d.]+) dBFS/);
  if (peak) stats.peakDb = +peak[1];
  return stats;
}

const mins = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`; };

async function progress(ctx, done, total, message) {
  const token = ctx?.mcpReq?._meta?.progressToken;
  if (token === undefined) return;
  try {
    await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken: token, progress: done, total, message } });
  } catch {
    // the client went away; the work carries on
  }
}


// ---------------------------------------------------------------- the studio's timeline (studio/AGENTIC.md §4)
const OPS_CHEAT = `Ops (a clip is its number in studio_state, counting from 1, or a scene id; "demo#2" is that scene's second clip):
- {"op":"trim","clip":3,"in":4.2,"out":9}        page seconds, either end
- {"op":"speed","clip":"hook","speed":1.4}       0.25 to 4
- {"op":"length","clip":2,"seconds":3}           retime the clip to last this long
- {"op":"move","clip":"proof","to":1}            or "before" / "after": another clip
- {"op":"split","at":12.5}                       video seconds
- {"op":"delete","clip":4}   {"op":"duplicate","clip":2}
- {"op":"insert","scene":"demo","position":2}    or "in" + "out" in page seconds; optional "speed"
- {"op":"text","key":"#title","value":"Ship faster"}   a key from the texts list; null restores the page's
- {"op":"style","name":"keynote"}                null: the page's own
- {"op":"score","score":{"genre":"trap","bpm":124}}   or {"preset":"low-orbit"}; null: the page's own
- {"op":"mute","track":"music","on":true}        sfx, music or voice; on:false unmutes
They run in order, each on the result of the one before, all or nothing.`;
const NO_NATIVE = (dir) => `The studio doesn't know this page yet: open it in trailerkit studio once (\`trailerkit studio ${dir}\`), so it can read the page's scenes, length and texts. Until then, change the page's files as guide topic "studio" says.`;
const s2 = (x) => `${(+x).toFixed(2)} s`;

/** The page folder, the page and what the studio knows about it, for the studio_* tools. */
function studioPage(dir) {
  const given = abs(dir);
  const pageDir = findPageDir(given);
  const native = readNative(pageDir);
  let pagePath = null;
  try { pagePath = existsSync(given) && statSync(given).isFile() ? given : native?.page && existsSync(join(pageDir, native.page)) ? join(pageDir, native.page) : resolvePage(pageDir); } catch { /* none */ }
  return { pageDir, pagePath, native, ctx: ctxFor(pageDir, native) };
}
const changeLines = (p) => p.changes.map((c) => `    - ${c.summary}`).join('\n');
const proposalLine = (p) => `${p.id}${p.group ? ` (${p.group})` : ''} [${p.state}] "${p.title}" by ${p.author ?? 'agent'}${p.request ? ` for ${p.request}` : ''}: ${s2(p.before)} → ${s2(p.after)}, ${p.changes.length} change${p.changes.length === 1 ? '' : 's'}${p.state === 'accepted' && p.accepted ? ` (ops ${p.accepted.map((i) => i + 1).join(', ')} only)` : ''}${p.reason ? ` · ${p.reason}` : ''}`;
const brief = (p) => ({ id: p.id, group: p.group, title: p.title, note: p.note, author: p.author, request: p.request, answers: p.answers ?? null, state: p.state, base: p.base, ops: p.ops, steps: p.steps, changes: p.changes, before: p.before, after: p.after, created: p.created, decided: p.decided, accepted: p.accepted });
const authorOf = (server) => { const c = server.server.getClientVersion?.(); const n = c?.title || c?.name; return !n ? 'agent' : /^claude[-_ ]?code$/i.test(n) ? 'Claude Code' : n; };

/** The timeline as studio_state (and `trailerkit studio state`) shows it → { text, data }. */
export function studioState(dir) {
  const { pageDir, pagePath, native, ctx } = studioPage(dir);
  const cur = readCurrent(pageDir);
  const requests = readRequests(pageDir).filter((r) => r.state === 'pending' || r.state === 'working');
  const proposals = readProposals(pageDir);
  const open = proposals.filter((p) => p.state === 'open');
  const L = [`trailerkit studio timeline for ${pagePath ?? pageDir}${cur.revision != null ? ` (revision ${cur.revision})` : ''}`];
  if (!native) L.push('', NO_NATIVE(dir));
  else {
    L.push('', describeTimeline(cur.edit, ctx));
    L.push(`Page scenes: ${ctx.scenes.map((s) => `${s.id} ${(+s.at).toFixed(2)}–${(+s.end).toFixed(2)}`).join(', ') || 'none (one clip: the whole page)'} · the page alone is ${s2(native.duration)}${native.style ? ` · its own style ${native.style}` : ''}${native.score?.genre ? ` · its own score ${[native.score.genre, native.score.bpm && `${native.score.bpm} bpm`, native.score.key].filter(Boolean).join(' ')}` : ''}`);
    if (!ctx.texts.length) L.push('Texts: not known yet (the studio learns them when it shows the page); a text op accepts any key.');
  }
  L.push('', requests.length ? `Open requests:\n${requests.map((r) => `  ${r.id} [${r.state}${r.kind === 'bake' ? ', bake' : ''}] ${JSON.stringify(r.text)}${r.scene ? ` · scene ${r.scene}` : ''}${r.at != null ? ` · at ${r.at} s` : ''}${r.proposals?.length ? ` · proposals ${r.proposals.join(', ')}` : ''}`).join('\n')}` : 'Open requests: none');
  const notes = notesWithState(pageDir, proposals).filter((n) => n.state !== 'done');
  if (notes.length) L.push(`Notes pinned on the timeline (answer one with studio_edit "answers": its id):\n${notes.map((n) => `  ${n.id} [${n.state}] at ${n.at} s${n.pageAt != null ? ` (page ${n.pageAt} s)` : ''}${n.scene ? ` · scene ${n.scene}` : ''}: ${JSON.stringify(n.text)}${n.proposals.length ? ` · answered by ${n.proposals.join(', ')}` : ''}`).join('\n')}`);
  L.push(open.length ? `Open proposals (the user hasn't decided):\n${open.map((p) => `  ${proposalLine(p)}\n${changeLines(p)}`).join('\n')}` : 'Open proposals: none');
  const decided = proposals.filter((p) => p.state !== 'open').slice(-5);
  if (decided.length) L.push(`Recently decided:\n${decided.map((p) => `  ${proposalLine(p)}`).join('\n')}`);
  if (native) L.push('', 'Change it with studio_edit (ops, a title, a note): it becomes a proposal the user reviews in the studio. Look at it with studio_look.');
  const data = {
    page: pagePath, dir: pageDir, revision: cur.revision, edit: cur.edit,
    native: native ? { duration: native.duration, scenes: ctx.scenes, style: native.style ?? null, score: native.score ?? null } : null,
    clips: native ? timelineRows(cur.edit, ctx) : [], length: native ? diffEdits(cur.edit, cur.edit, ctx).after : null,
    texts: ctx.texts.map((t) => ({ ...t, edited: cur.edit.text[t.key] ?? null })),
    requests: requests.map((r) => ({ id: r.id, state: r.state, kind: r.kind, text: r.text, scene: r.scene, at: r.at, proposals: r.proposals ?? [] })),
    proposals: open.map(brief),
    notes: notes.map((n) => ({ id: n.id, state: n.state, at: n.at, pageAt: n.pageAt, scene: n.scene, text: n.text, proposals: n.proposals })),
  };
  return { text: L.join('\n'), data };
}

/**
 * studio_edit (and `trailerkit studio propose`): a proposal, variants, or with apply edit.json
 * itself → { text, data }. Throws with the op that failed and the timeline it ran on.
 */
export function studioEdit(dir, { title, ops, note, request, variants, apply, replaces, answers, author = 'agent' }) {
  let where;
  try {
    where = studioPage(dir);
    const { pageDir, native, ctx } = where;
    if (!native) throw new Error(NO_NATIVE(dir));
    if (request && !readRequests(pageDir).some((r) => r.id === request)) throw new Error(`No studio request "${request}" (open ones: ${readRequests(pageDir).filter((r) => r.state === 'pending' || r.state === 'working').map((r) => r.id).join(', ') || 'none'})`);
    const cur = readCurrent(pageDir);
    if (apply) {
      if (variants) throw new Error('apply writes one edit: pass ops, not variants');
      if (!ops?.length) throw new Error('apply needs ops');
      const { edit, summaries } = applyOps(cur.edit, ops, ctx);
      const d = diffEdits(cur.edit, edit, ctx);
      writeJsonAtomic(join(pageDir, 'edit.json'), edit);
      return { text: `Applied to ${join(pageDir, 'edit.json')} (no proposal): ${s2(d.before)} → ${s2(d.after)}\n${summaries.map((x) => `  - ${x}`).join('\n')}\n\nA running studio shows it at once and can undo it.`, data: null };
    }
    if (replaces?.length) {
      const mine = readProposals(pageDir).filter((p) => replaces.includes(p.id) && p.author !== author);
      if (mine.length) throw new Error(`replaces: ${mine.map((p) => p.id).join(', ')} ${mine.length > 1 ? 'are' : 'is'} not yours (by ${mine[0].author}): only your own proposals can be replaced`);
    }
    const stored = propose(pageDir, { title, note, ops, variants, request, author, replaces, answers }, { base: cur, ctx });
    const L = [stored.length > 1 ? `Proposed ${stored.length} variants${title ? ` of "${title}"` : ''} (group ${stored[0].group}); the user picks one in the studio:` : 'Proposed it; the user accepts or rejects it in the studio:'];
    for (const p of stored) L.push(`  ${p.id} "${p.title}"${p.answers ? ` (answers note ${p.answers})` : ''}: ${s2(p.before)} → ${s2(p.after)}\n${changeLines(p)}`);
    if (replaces?.length) L.push(`Withdrew ${replaces.join(', ')}: the studio no longer shows ${replaces.length > 1 ? 'them' : 'it'}.`);
    L.push('', `Look at it with studio_look { dir, proposal: "${stored[0].id}" }${stored.length > 1 ? ' (and the others)' : ''}. studio_proposals tells you later what the user decided.${request ? ` Request ${request} lists ${stored.length > 1 ? 'them' : 'it'}.` : ''}`);
    return { text: L.join('\n'), data: stored.map(brief) };
  } catch (e) {
    let msg = e instanceof Error ? e.message : String(e);
    // a failed op: show the timeline it ran on, so the next try can name the right clip
    if (/^(variant \d+.*?: )?op \d+ \(/.test(msg) && where?.native) { try { msg += `\n\nNothing was stored. The timeline it ran on:\n${describeTimeline(readCurrent(where.pageDir).edit, where.ctx)}\n\n${OPS_CHEAT}`; } catch { /* the message alone */ } }
    throw new Error(msg);
  }
}

// ---------------------------------------------------------------- render jobs
const jobs = new Map();
let jobCounter = 0;

function describeJob(job) {
  const elapsed = (job.finished ?? Date.now()) - job.started;
  if (job.state === 'running') {
    if (job.kind === 'hyperframes') return `Export ${job.id} is running (${job.page} → ${job.out}), ${mins(elapsed)} elapsed. Call render_status again to wait for it.`;
    if (!job.total) return `Render ${job.id} is starting (loading ${job.page}), ${mins(elapsed)} elapsed.`;
    const pct = Math.round((job.frames / job.total) * 100);
    const left = job.frames ? ((elapsed / job.frames) * (job.total - job.frames)) : null;
    return `Render ${job.id} is running: frame ${job.frames}/${job.total} (${pct}%), ${mins(elapsed)} elapsed${left ? `, about ${mins(left)} left` : ''}. Call render_status again to wait for it.`;
  }
  if (job.state === 'failed') return `Render ${job.id} failed after ${mins(elapsed)}: ${job.error}`;
  if (job.kind === 'hyperframes') {
    const r = job.result;
    const music = r.music === 'track' ? 'your track as its own clip' : r.music === 'generate' ? 'generated music' : 'no music';
    let msg = `Exported a HyperFrames project to ${r.dir} in ${mins(elapsed)} (${r.width}×${r.height}, ${r.duration} s, ${music}; audio: ${r.audio.join(', ') || 'none'}). Files: ${r.files.join(', ')}.` +
      `\n\nTo preview or edit it: cd into the folder and run npx hyperframes preview (HyperFrames needs Node 22.19+, FFmpeg and FFprobe). To render it: npx hyperframes render --output video.mp4.`;
    if (r.notes.length) msg += `\n\nNotes:\n${r.notes.map((n) => '- ' + n).join('\n')}`;
    if (r.music === 'track') msg += `\n\nTell the user: ${RIGHTS_NOTICE}`;
    return msg;
  }
  const s = job.stats ?? {};
  const music = job.result.music === 'track' ? `your track (${job.result.track})` : job.result.music === 'generate' ? 'generated music' : 'no music';
  const parts = [
    s.seconds != null ? `${s.seconds.toFixed(1)} s` : null,
    s.size ?? null,
    s.lufs != null ? `${s.lufs} LUFS` : null,
    s.peakDb != null ? `peak ${s.peakDb} dBFS` : null,
    s.bytes != null ? `${(s.bytes / 1048576).toFixed(1)} MB` : null,
  ].filter(Boolean);
  let msg = `Rendered ${job.result.out} in ${mins(elapsed)}: ${parts.join(', ')}, with ${music}${job.result.sfx ? ' and sound effects' : ''}.`;
  const bt = job.result.beat;
  if (bt) msg += ` This is beat ${bt.n} "${bt.id}" alone (${bt.at.toFixed(2)}–${bt.end.toFixed(2)} s of the video), with its slice of the soundtrack. Render the whole video once the scene is right.`;
  const y = job.result.sync;
  if (y) msg += ` Synced to the track: the page plays at ${y.songBpm} bpm (${y.rate === 1 ? 'unchanged' : `x${y.rate.toFixed(3)}`}) and the song starts at ${y.start} s${y.songDrop != null ? `, so the page's drop (${y.dropAt} s) lands on the song's drop at ${y.songDrop} s` : ''}.${y.notes.map((n) => ' Note: ' + n + '.').join('')}`;
  if (job.result.voice) msg += ` Voiceover: ${job.result.voice}${job.result.subtitles ? `; subtitles in ${job.result.subtitles}` : ''}.`;
  if (job.result.captions) msg += ` Captions: ${job.result.captions.chunks} burned in (${job.result.captions.size} px, ${job.result.captions.position}).`;
  if (job.result.captionNote) msg += ` Captions: ${job.result.captionNote}.`;
  if (job.result.voiceNotes?.length) msg += `\n\nVoice checks (fix these in the page, then render again):\n${job.result.voiceNotes.map((n) => '- ' + n).join('\n')}`;
  if (job.result.beatSync) msg += `\n\nPicture ${describeSync(job.result.beatSync)}`;
  if (job.result.music === 'track') msg += `\n\nTell the user: ${RIGHTS_NOTICE}`;
  if (job.edit) msg += `\n\nThe studio's edit was applied (${job.edit}).${job.result.edit?.notes?.map((n) => ' Note: ' + n + '.').join('') ?? ''} Pass edit: false to render the page as it is.`;
  return msg;
}

function startRender({ page, out, fps, music, music_start, music_gain, music_ref, sfx, voice, voice_gain, motion_blur, shutter, sync, captions, hyperframes, beat, storyboard, size, edit }) {
  if (hyperframes) {
    const unsupported = Object.entries({ out, fps, motion_blur, shutter, sync, beat, size }).filter(([, v]) => v != null && v !== false && v !== 0).map(([k]) => k);
    if (unsupported.length) throw new Error(`${unsupported.join(', ')} ${unsupported.length > 1 ? 'don\'t' : 'doesn\'t'} apply to a HyperFrames export (fps and motion blur are chosen when HyperFrames renders; see docs/hyperframes.md)`);
  }
  if (sync && (!music || music === 'generate' || music === 'none')) throw new Error('sync fits the video to the user\'s own track: pass music as the path to an audio file');
  const running = [...jobs.values()].find((j) => j.state === 'running');
  if (running) throw new Error(`${running.kind === 'hyperframes' ? 'Export' : 'Render'} ${running.id} is still running (one at a time). Check it with render_status.`);
  const pagePath = requireFile(page, 'Page', ['.html', '.htm']);
  // the studio's edit.json next to the page, unless edit is false
  const E = readEdit(pagePath, edit === false ? false : undefined);
  if (hyperframes && E) throw new Error('the studio\'s edit isn\'t baked into the page: ask your agent to bake edit.json, or export with edit: false');
  const frame = size ? parseSize(size) : undefined;
  // without out, another shape gets its own name next to the 16:9 cut: out/video-vertical.mp4
  const outPath = abs(out ?? withSuffix(join(dirname(pagePath), 'out', 'video.mp4'), frame?.suffix));
  if (extname(outPath).toLowerCase() !== '.mp4') throw new Error(`out must end in .mp4: ${outPath}`);
  if (music_ref && music && music !== 'generate') throw new Error('music_ref re-shapes the generated score, so it can\'t be used with music "none" or a track');
  const override = { start: music_ref ? undefined : music_start, gain: music_gain };
  if (music === 'generate' || music === 'none') override.mode = music;
  else if (music) Object.assign(override, { mode: 'track', src: requireFile(music, 'Music file') });
  const musicRef = music_ref ? { src: requireFile(music_ref, 'Reference song'), start: music_start } : undefined;
  if (musicRef) override.mode = 'generate';

  const voiceOver = voice === 'none' ? false : voice || voice_gain != null ? { src: voice ? requireFile(voice, 'Voice file') : undefined, gain: voice_gain } : undefined;

  const job = { id: `render-${++jobCounter}`, page: pagePath, out: outPath, state: 'running', frames: 0, total: 0, started: Date.now(), edit: E ? editSummary(E) : null };
  if (hyperframes) {
    Object.assign(job, { kind: 'hyperframes', out: abs(hyperframes) });
    jobs.set(job.id, job);
    exportHyperFrames(pagePath, { dir: job.out, music: override, musicRef, sfx: sfx !== false, voice: voiceOver, captions, edit: false }).then((result) => {
      Object.assign(job, { result, state: 'done', finished: Date.now() });
    }, (e) => {
      Object.assign(job, { state: 'failed', error: e?.message ?? String(e), finished: Date.now() });
    });
    return job;
  }
  jobs.set(job.id, job);
  render(pagePath, {
    out: outPath, fps, music: override, musicRef, sfx: sfx !== false, voice: voiceOver, motionBlur: motion_blur ?? 0, shutter: shutter ?? 0.5, sync: !!sync, captions, size: frame,
    beat, storyboard: storyboard ? requireFile(storyboard, 'Storyboard', ['.json']) : undefined, edit: E ?? false,
    onProgress: (f, n) => { job.frames = f; job.total = n; },
  }).then((result) => {
    job.result = result;
    try { job.stats = mediaStats(result.out); } catch { job.stats = {}; }
    job.state = 'done';
    job.finished = Date.now();
  }, (e) => {
    job.state = 'failed';
    job.error = e?.message ?? String(e);
    job.finished = Date.now();
  });
  return job;
}

// ---------------------------------------------------------------- server
/** Builds the server (exported for tests, which connect it to an in-memory client). */
export function createServer() {
  const server = new McpServer({ name: 'trailerkit', title: 'trailerkit', version: PKG.version }, { instructions: INSTRUCTIONS });
  const docs = () => skillDocs();

  server.registerTool('init', {
    title: 'Install trailerkit into a project',
    description: 'Installs the trailerkit skill (.claude/skills/trailerkit/) and runtime (trailerkit/runtime/) into a project. Run it once per project before building a video. Existing files you changed are left alone unless force is true.',
    inputSchema: z.object({
      project_dir: z.string().describe('The project root. Absolute, or relative to the server\'s working directory.'),
      force: z.boolean().optional().describe('Overwrite installed files that differ (default false).'),
    }),
    annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ project_dir, force }) => {
    try {
      const dir = abs(project_dir);
      const res = init(dir, { force: !!force });
      const lines = res.map((r) => `${r.status.padEnd(9)} ${r.path}`);
      const skipped = res.some((r) => r.status === 'skipped') ? '\nSome files already existed and differ; pass force: true to update them.' : '';
      return { content: [text(`Installed trailerkit into ${dir}:\n${lines.join('\n')}${skipped}\n\nNext: call guide with topic "workflow" and follow it. The video goes in trailerkit/video.html.`)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('doctor', {
    title: 'Check what making a video needs',
    description: 'Checks Node 22.12+, a browser to render with, ffmpeg and the skill in the project, and the optional voice pieces (kokoro-js, whether ELEVENLABS_API_KEY is set; never its value). Returns one line per check with the fix for each one missing. Call it when snap or render fails to start.',
    inputSchema: z.object({
      project_dir: z.string().optional().describe('The project root to look for the skill in (default: the server\'s working directory).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ project_dir }) => {
    try {
      const res = doctor({ dir: abs(project_dir ?? '.') });
      return { content: [text(describeDoctor(res))] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('guide', {
    title: 'trailerkit instructions',
    description: 'Returns trailerkit\'s instructions. "workflow" is the full process (read the repo, storyboard, approval, build, review, render); the other topics are its references: style rules, the style presets (classic, keynote, pitch, hype, studio), the storyboard format, the review checklist, the component API, the page contract, the page template, a complete example video page, voiceovers, the product\'s real motion, "revise": changing one scene of a finished video in plain words, and "studio": working on the timeline in trailerkit studio with the user (proposing edits with studio_edit) and the requests they send from it.',
    inputSchema: z.object({ topic: z.enum(Object.keys(TOPICS)).describe('Which document to return.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ topic }) => {
    try {
      const body = docs()[TOPICS[topic]];
      return { content: [text(topic === 'workflow' ? MCP_PREFACE + stripFrontmatter(body) : body)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('check_storyboard', {
    title: 'Check a storyboard',
    description: 'Checks a trailerkit storyboard.json: beats in order without gaps, known roles, moods, style and music genre, the beat, video and caption lengths the style allows, banned words, full stops and repeated captions, a camera note on every moment and proof beat, and an end card long enough. Returns the problems and the moments snap will capture.',
    inputSchema: z.object({ storyboard: z.string().describe('Path to storyboard.json.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ storyboard }) => {
    try {
      const { times, warnings } = storyboardSnaps(requireFile(storyboard, 'Storyboard', ['.json']));
      const head = warnings.length ? `${warnings.length} problem${warnings.length > 1 ? 's' : ''}:\n${warnings.map((w) => `- ${w}`).join('\n')}` : 'No problems found.';
      return { content: [text(`${head}\n\nsnap will capture ${times.length} moments: ${times.map((t) => t.label).join(', ')}.`)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('snap', {
    title: 'Snap stills and a contact sheet',
    description: 'Renders stills of a video page at chosen moments and returns a labelled contact sheet image to review. Pass storyboard to capture the start, middle and end of every beat (and check the storyboard), and/or times in seconds. Needs Chrome, Edge, Chromium or Brave (or BROWSER_PATH).',
    inputSchema: z.object({
      page: z.string().describe('The video page, e.g. trailerkit/video.html.'),
      storyboard: z.string().optional().describe('storyboard.json: snap every beat.'),
      times: z.array(z.number().min(0)).max(60).optional().describe('Extra moments in seconds.'),
      out_dir: z.string().optional().describe('Where to write stills and sheet.png (default: out/ next to the page).'),
      size: z.string().optional().describe('The frame: "9:16" (1080x1920, the vertical cut for TikTok, Reels and Shorts), "1:1", "4:5", "16:9" or WxH such as "1080x1920". Another shape\'s stills go to snaps-vertical/ and sheet-vertical.png. Default: the page\'s own size, usually 1920x1080. The page lays itself out for it (reel.portrait); a page that pins width and height in Trailerkit.create() can\'t be resized.'),
      captions: z.boolean().optional().describe('As render\'s captions: true shows the voice\'s burned-in captions on a page without its own, false hides them.'),
      edit: z.boolean().optional().describe('Apply the studio\'s edit.json next to the page (its clips, texts, style, score and mutes), as render does; times are then in the edited video. Default true; false snaps the page as it is.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async ({ page, storyboard, times, out_dir, captions, size, edit }, ctx) => {
    try {
      const pagePath = requireFile(page, 'Page', ['.html', '.htm']);
      let shots = (times ?? []).map(Number);
      let warnings = [];
      if (storyboard) {
        const sb = storyboardSnaps(requireFile(storyboard, 'Storyboard', ['.json']));
        warnings = sb.warnings;
        shots = [...sb.times, ...shots];
      }
      if (!shots.length) throw new Error('Pass storyboard and/or times.');
      if (shots.length > 60) throw new Error(`That's ${shots.length} moments; snap at most 60 at a time.`);
      const outDir = abs(out_dir ?? join(dirname(pagePath), 'out'));
      const frame = size ? parseSize(size) : undefined;
      const E = readEdit(pagePath, edit === false ? false : undefined);
      const { sheet, errors, stills, voiceNotes, width, height } = await snap(pagePath, shots, {
        outDir, captions, edit: E ?? false,
        size: frame,
        onProgress: (i, n) => { progress(ctx, i, n, `still ${i}/${n}`); },
      });
      const lines = [`Contact sheet: ${sheet} (${stills.length} stills, ${width}×${height}, in ${dirname(stills[0].path)}).`];
      if (E) lines.push(`The studio's edit (${E.file}) is applied: ${editSummary(E)}. Pass edit: false to snap the page as it is.`);
      if (errors.length) lines.push(`\nPage errors (fix every one):\n${[...new Set(errors)].map((e) => `- ${e}`).join('\n')}`);
      if (warnings.length) lines.push(`\nStoryboard problems:\n${warnings.map((w) => `- ${w}`).join('\n')}`);
      if (voiceNotes?.length) lines.push(`\nVoice timing (fix every one):\n${voiceNotes.map((w) => `- ${w}`).join('\n')}`);
      lines.push('\nLook at the sheet below and go through the review checklist (guide topic "review").');
      return { content: [text(lines.join('\n')), sheetImage(sheet)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('analyze_music', {
    title: 'Analyse a reference song',
    description: 'Reads a song the user wants the video to feel like (any audio file ffmpeg reads): tempo, beat grid, key and scale, energy per bar, sections and drops. With duration, returns a score for Trailerkit.create that follows that structure, the storyboard music block, and the beats to put the big cuts on (the biggest on the drop). None of the song\'s audio or melody is used.',
    inputSchema: z.object({
      file: z.string().describe('Path to the song.'),
      duration: z.number().positive().optional().describe('The video\'s length in seconds.'),
      start: z.number().min(0).optional().describe('Seconds into the song where the video\'s part starts (default: chosen so the biggest moment, a drop into the loudest section or else the first rise to it, lands about a third in).'),
      style: z.enum(['classic', 'keynote', 'pitch', 'hype', 'studio']).optional().describe('The video\'s style, used when the song has no clear beat.'),
      genre: z.enum(['pop', 'cinematic', 'lofi', 'trap', 'garage']).optional().describe('Force a genre instead of the one matched to the song.'),
      bpm: z.number().min(60).max(180).optional().describe('Force the tempo, e.g. when a fast half-time song reads at half speed.'),
      map: z.string().optional().describe('For a video cut to the user\'s own track: write its beat map here (e.g. trailerkit/beatmap.js) and return a summary to choreograph on: beats on the actual hits, bar lines, 4-bar phrases, drops on their impact, every kick, snare and hat hit, and each band\'s level per frame, in video time from start. The page loads it and calls reel.react(window.TRAILERKIT_BEATMAP); see guide topic "music".'),
    }),
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, async ({ file, duration, start, style, genre, bpm, map }) => {
    try {
      const src = requireFile(file, 'Song');
      if (map) {
        const m = beatMap(src, { start, duration });
        writeBeatMap(map, m);
        return { content: [text(`${describeMap(m)}\n\nWrote ${map}. Load it with <script src="${basename(map)}"></script> and call const rx = reel.react(window.TRAILERKIT_BEATMAP). Create the page with duration ${m.duration} (or end on a bar line), score: false, sfx: false, music: { mode: 'track', src: <the song, relative to the page>, start: ${m.start} }, and render without --sync: the page is already on the song's time.\n\nTell the user: ${RIGHTS_NOTICE}`)] };
      }
      const a = analyzeMusic(src);
      const s = duration ? scoreFromRef(a, { duration, start, style, genre, bpm }) : null;
      let out = describe(a, s);
      if (s) {
        const block = { mode: 'generate', bpm: s.score.bpm, key: s.score.key, scale: s.score.scale, genre: s.score.genre, ...(s.score.drop != null ? { drop: s.score.drop } : {}), ref: { src: file, start: s.start } };
        out += `\n\nstoryboard "music": ${JSON.stringify(block)}\n\nPass score: ${JSON.stringify(s.score)} to Trailerkit.create. To try the song's shape on an existing page, call render with music_ref.`;
      } else out += '\n\nCall again with duration (the video\'s length) for a score, the storyboard music block and cut points.';
      return { content: [text(out)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('generate_voice', {
    title: 'Generate the voiceover',
    description: 'Speaks every beat\'s "vo" line in the storyboard with a text-to-speech voice and writes voice.wav, voicemap.js (each line and word with its start and end, for reel.voice in the page) and voice.srt next to the storyboard. Lines are cached: only new or changed lines are generated again (with ElevenLabs each generated character uses the user\'s credits). ElevenLabs reads ELEVENLABS_API_KEY from the server\'s environment; never ask the user to paste a key into the chat. With list: true, lists the voices instead.',
    inputSchema: z.object({
      storyboard: z.string().optional().describe('trailerkit/storyboard.json, whose beats carry the "vo" lines. Not needed with list.'),
      provider: z.enum(['elevenlabs', 'kokoro']).optional().describe('elevenlabs (default; best voices, word timings included) or kokoro (local and free, needs npm install kokoro-js; word timings estimated).'),
      voice: z.string().optional().describe('A voice name or id (see list). Default: the storyboard\'s voice.voice, else a stock voice.'),
      model: z.string().optional().describe('The provider\'s model id (ElevenLabs default eleven_multilingual_v2).'),
      speed: z.number().min(0.7).max(1.3).optional().describe('Scales the style\'s speaking speed: 1 is the style\'s own pace, 0.95 slows it 5%.'),
      dir: z.string().optional().describe('Where to write the files (default: next to the storyboard). Keep them in the video page\'s folder: the page loads voice.wav from there.'),
      list: z.boolean().optional().describe('List the provider\'s voices instead of generating.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async ({ storyboard, provider, voice, model, speed, dir, list }) => {
    try {
      if (list) {
        const P = voiceProviders[provider ?? 'elevenlabs'];
        const vs = await P.voices();
        return { content: [text(vs.map((v) => `${v.id}  ${v.name}${Object.values(v.labels ?? {}).filter(Boolean).length ? ' (' + Object.values(v.labels).filter(Boolean).join(', ') + ')' : ''}`).join('\n'))] };
      }
      if (!storyboard) throw new Error('generate_voice needs storyboard (or list: true)');
      let generated = 0, cached = 0;
      const res = await generateVoice(requireFile(storyboard, 'Storyboard', ['.json']), {
        provider, voice, model, outDir: dir ? abs(dir) : undefined, speed,
        onLine: (i, n, hit) => { hit ? cached++ : generated++; },
      });
      const files = writeVoice(res);
      let out = describeVoice(res.map, files, { generated, cached });
      if (res.notes.length) out += `\n\nChecks:\n${res.notes.map((n) => '- ' + n).join('\n')}`;
      out += `\n\nBuild the page on these times (guide topic "voice"): load <script src="voicemap.js"></script>, const vo = reel.voice(window.TRAILERKIT_VOICEMAP); change scenes in vo.pause(k), land moments on vo.word('…').at, and reel.captions() to burn in captions of the spoken words. The renderer mixes voice.wav and ducks the music under it.`;
      return { content: [text(out)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('list_beats', {
    title: 'List the beats',
    description: 'Lists a video\'s beats: number, id, start and end, role, caption and spoken line. Use it to find the one scene the user means ("the pricing scene", "scene 3", "where it says…") before changing only that scene (guide topic "revise"). Given storyboard.json it reads it as it is; given the page it also reads its reel.scene blocks (needs Chrome, Edge, Chromium or Brave) and says where they and the storyboard disagree.',
    inputSchema: z.object({
      path: z.string().describe('storyboard.json, or the video page (e.g. trailerkit/video.html).'),
      storyboard: z.string().optional().describe('With a page: the storyboard to compare it with (default: storyboard.json next to the page).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ path, storyboard }) => {
    try {
      const f = requireFile(path, 'Storyboard or page', ['.json', '.html', '.htm']);
      const res = await listBeats(f, { storyboard: storyboard ? requireFile(storyboard, 'Storyboard', ['.json']) : undefined });
      let out = describeBeats(res.beats, res.notes);
      if (res.errors?.length) out += `\n\nPage errors (fix every one):\n${[...new Set(res.errors)].map((e) => '- ' + e).join('\n')}`;
      return { content: [text(out)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('preview_beat', {
    title: 'Preview one beat',
    description: 'Snaps one beat of a video page: five stills (start, a quarter in, the middle, three quarters, the end; three for a beat under a second) and a contact sheet of just that beat, returned as an image. The fast check after changing one scene. The beat is named by its id, its number, or words from its caption or line; its times come from the page\'s reel.scene blocks, else the storyboard. Needs Chrome, Edge, Chromium or Brave (or BROWSER_PATH).',
    inputSchema: z.object({
      page: z.string().describe('The video page, e.g. trailerkit/video.html.'),
      beat: z.string().describe('The beat: its id (e.g. "pricing"), its number ("3"), or words from its caption or line.'),
      storyboard: z.string().optional().describe('storyboard.json (default: the one next to the page).'),
      times: z.array(z.number().min(0)).max(20).optional().describe('Extra moments in seconds to add to the sheet.'),
      out_dir: z.string().optional().describe('Where to write stills and sheet-<id>.png (default: out/ next to the page).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async ({ page, beat, storyboard, times, out_dir }, ctx) => {
    try {
      const pagePath = requireFile(page, 'Page', ['.html', '.htm']);
      const outDir = abs(out_dir ?? join(dirname(pagePath), 'out'));
      const res = await snap(pagePath, (times ?? []).map(Number), {
        outDir, beat, storyboard: storyboard ? requireFile(storyboard, 'Storyboard', ['.json']) : undefined,
        onProgress: (i, n) => { progress(ctx, i, n, `still ${i}/${n}`); },
      });
      const b = res.beat;
      const lines = [`Beat ${b.n} "${b.id}": ${b.at.toFixed(2)}–${b.end.toFixed(2)} s${b.role ? ` (${b.role})` : ''}.`];
      if (b.caption?.length) lines.push(`Caption: ${b.caption.join(' / ')}`);
      if (b.vo?.length) lines.push(`Line: ${b.vo.join(' ')}`);
      lines.push(`Sheet: ${res.sheet} (${res.stills.length} stills in ${join(outDir, 'snaps')}).`);
      if (res.beatNotes?.length) lines.push(`\nPage and storyboard disagree:\n${res.beatNotes.map((n) => `- ${n}`).join('\n')}`);
      if (res.errors.length) lines.push(`\nPage errors (fix every one):\n${[...new Set(res.errors)].map((e) => `- ${e}`).join('\n')}`);
      if (res.voiceNotes?.length) lines.push(`\nVoice timing (fix every one):\n${res.voiceNotes.map((w) => `- ${w}`).join('\n')}`);
      lines.push('\nLook at the sheet below: is the change there, and does the beat still pass the review checklist (guide topic "review")? Then check its neighbours\' edges, and render the whole video once at the end.');
      return { content: [text(lines.join('\n')), sheetImage(res.sheet)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('render', {
    title: 'Render the video to MP4',
    description: 'Starts rendering a video page to MP4 in the background (about 5 seconds per second of video) and returns a job id. Then call render_status with wait_seconds until it is done. One render runs at a time. With hyperframes, writes a HyperFrames project folder instead of an MP4 (the page, its files and the soundtrack mixed to WAV), for the user to open in HyperFrames Studio or render with npx hyperframes render.',
    inputSchema: z.object({
      page: z.string().describe('The video page, e.g. trailerkit/video.html.'),
      out: z.string().optional().describe('Output .mp4 (default: out/video.mp4 next to the page).'),
      fps: z.number().int().min(12).max(60).optional().describe('Frames per second (default 30).'),
      music: z.string().optional().describe('"generate" (the page\'s score, the default), "none", or a path to an audio file the user has the rights to.'),
      music_start: z.number().min(0).optional().describe('Seconds into the music file (or the music_ref song) to start from.'),
      music_ref: z.string().optional().describe('Path to a reference song: the page\'s generated score is re-shaped to its tempo, key, scale, energy and drop. None of the song\'s audio is used.'),
      music_gain: z.number().min(0).max(4).optional().describe('Music level relative to the default mix (1).'),
      sfx: z.boolean().optional().describe('Include the page\'s sound effects (default true).'),
      motion_blur: z.number().int().min(0).max(16).optional().describe('Sub-frames blended into each frame for camera-like motion blur on fast moves (0 = off, the default; 4-8 looks natural). The render takes about this many times as long.'),
      voice: z.string().optional().describe('"none" to leave the page\'s voiceover out, or a path to another voice track in video time. By default the page\'s own (reel.voice).'),
      voice_gain: z.number().min(0).max(4).optional().describe('Voice level relative to the default mix (1).'),
      sync: z.boolean().optional().describe('With music set to a file: fit the video to it. The page plays slightly faster or slower so its beats land on the song\'s, and the song starts where the page\'s drop lands on one of its drops.'),
      shutter: z.number().gt(0).max(1).optional().describe('With motion_blur: how much of a frame the shutter is open (default 0.5, a 180° shutter).'),
      captions: z.boolean().optional().describe('true burns captions of the spoken words into the picture (reel.captions with its defaults) on a page with a voice but no captions of its own; on by default for social cuts and vertical videos, which play muted. false leaves out the page\'s own captions. The .srt subtitles are written either way. Default: whatever the page does.'),
      hyperframes: z.string().optional().describe('Instead of an MP4, export the page as a HyperFrames project into this folder (a new folder, not the page\'s own). music, music_start, music_gain, music_ref, sfx, voice, voice_gain and captions apply; out, fps, motion_blur, shutter, sync, beat and size don\'t. See docs/hyperframes.md.'),
      beat: z.string().optional().describe('Render just this beat (its id, its number, or words from its caption or line; see list_beats) with its slice of the soundtrack, to <out>-<id>.mp4: a quick check of one changed scene. Render the whole video once at the end.'),
      storyboard: z.string().optional().describe('With beat: the storyboard.json to find it in (default: the one next to the page; the page\'s reel.scene blocks come first).'),
      edit: z.boolean().optional().describe('Apply the studio\'s edit.json next to the page (default true): its clips (order, trims, speeds), texts, style, score and mutes; the voice and subtitles follow the clips. false renders the page as it is. A HyperFrames export needs edit: false while there is an edit (bake it into the page first).'),
      size: z.string().optional().describe('The frame: "9:16" (1080x1920, the vertical cut for TikTok, Reels and Shorts), "1:1", "4:5", "16:9" or WxH such as "1080x1920". Without out, it is written as out/video-vertical.mp4 (video-square.mp4, ...) next to the page, so it doesn\'t replace the 16:9 cut; render once per shape. Default: the page\'s own size, usually 1920x1080. The page lays itself out for it (reel.portrait); a page that pins width and height in Trailerkit.create() can\'t be resized.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (args) => {
    try {
      const job = startRender(args);
      const what = job.kind === 'hyperframes' ? `exporting ${job.page} as a HyperFrames project in ${job.out}` : `${job.page} → ${job.out}`;
      return { content: [text(`Started ${job.id}: ${what}. Call render_status with job_id "${job.id}" and wait_seconds 50 until it is done.`)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('list_packs', {
    title: 'List installed packs',
    description: 'Lists the optional premium packs installed on this machine: their styles (use one like a built-in style; its notes are in guide topic "styles") and score presets (parameters for the generated score). With duration, also returns the score object each preset makes for a video that long, for Trailerkit.create({ score }). Packs are installed by the user with the CLI (trailerkit pack add), never through this server; init copies them into the project.',
    inputSchema: z.object({ duration: z.number().positive().max(600).optional().describe('Video length in seconds, to get each preset\'s score.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ duration }) => {
    try {
      const packs = listPacks();
      const data = packs.map((p) => p.error ? { name: p.name, error: p.error } : {
        name: p.name, version: p.version, kind: p.kind, title: p.title, licensed: !!p.licensed,
        styles: p.styles.map((s) => ({ name: s.name, title: s.title, summary: s.summary, extends: s.extends ?? 'classic', css: `trailerkit/packs/${p.name}/${s.css}`, js: `trailerkit/packs/${p.name}/${s.js}`, sample: s.sample ? `trailerkit/packs/${p.name}/${s.sample}` : null })),
        presets: p.presets.map((r) => ({ name: r.name, title: r.title, summary: r.summary, genre: r.genre, bpm: r.bpm, bpm_range: r.bpm_range ?? null, key: r.key ?? null, scale: r.scale ?? null, ...(duration ? scoreFromPreset(r, { duration }) : {}) })),
      });
      return { content: [text(`${describePacks(packs)}\n\npacks folder: ${packsDir()}\n\n${JSON.stringify(data, null, 2)}`)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_requests', {
    title: 'Read the studio\'s requests',
    description: 'Lists the requests the user sent from trailerkit studio (the local timeline editor) that are still open: pending, and working ones you started, oldest first. Each has an id, its words, the scene and video time the user was on, what they selected, and the studio edit\'s revision; a "bake" request also carries the edit to bake into the page. Work them as guide topic "studio" says, then mark each with studio_resolve.',
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder (e.g. trailerkit) or the page itself.'),
      all: z.boolean().optional().describe('Also list the finished ones (done and failed).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ dir, all }) => {
    try {
      const pageDir = findPageDir(abs(dir));
      const list = readRequests(pageDir).filter((r) => all || r.state === 'pending' || r.state === 'working');
      if (!list.length) return { content: [text(`No ${all ? '' : 'open '}studio requests in ${pageDir}.`)] };
      const head = `${list.length} ${all ? '' : 'open '}studio request${list.length > 1 ? 's' : ''} for ${pageDir} (oldest first):\n` +
        list.map((r) => `- ${r.id} [${r.state}${r.kind === 'bake' ? ', bake' : r.kind === 'notes' ? ', notes' : ''}] ${JSON.stringify(r.text)}${r.notes?.length ? ` · notes ${r.notes.map((n) => n.id).join(', ')}` : ''}${r.scene ? ` · scene ${r.scene}` : ''}${r.at != null ? ` · at ${r.at} s${r.pageAt != null ? ` (page time ${r.pageAt} s)` : ''}` : ''}`).join('\n');
      return { content: [text(`${head}\n\n${JSON.stringify(list, null, 2)}\n\nFor each one: studio_resolve with state "working"; then studio_state, and for what the timeline can do (cuts, trims, order, speed, texts, style, score, mutes) propose it with studio_edit (request: its id) and check it with studio_look; change the page's files only for what the timeline can't do (guide topic "studio"), checked with preview_beat. Then studio_resolve with state "done", a one-line note and the proposals (or "failed" and why).`)] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_resolve', {
    title: 'Answer a studio request',
    description: 'Marks a request from trailerkit studio: "working" when you start on it, then "done" with a one-line note of what you changed or proposed (the user reads it in the studio), or "failed" with the reason; pass proposals with the studio_edit ids that answer it. The studio shows the change at once.',
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder or the page, as for studio_requests.'),
      id: z.string().describe('The request id, e.g. "r3".'),
      state: z.enum(['working', 'done', 'failed']).describe('working, done or failed.'),
      note: z.string().max(2000).optional().describe('What you changed, in one line (or why it failed).'),
      proposals: z.array(z.string()).max(20).optional().describe('The proposals (studio_edit ids, e.g. ["p3", "p4"]) that answer it: the request lists them for the user.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ dir, id, state, note, proposals }) => {
    try {
      const pageDir = findPageDir(abs(dir));
      if (proposals?.length) {
        const known = new Set(readProposals(pageDir).map((p) => p.id));
        const missing = proposals.filter((p) => !known.has(p));
        if (missing.length) throw new Error(`No proposal ${missing.join(', ')} (there are ${[...known].join(', ') || 'none'})`);
      }
      let r = resolveRequest(pageDir, id, state, note);
      if (proposals?.length) r = linkProposals(pageDir, id, proposals) ?? r;
      return { content: [text(`Request ${r.id} is ${r.state}${r.note ? `: ${r.note}` : ''}.${r.proposals?.length ? ` Proposals: ${r.proposals.join(', ')}.` : ''}`)] };
    } catch (e) { return fail(e); }
  });


  server.registerTool('studio_state', {
    title: 'Read the studio\'s timeline',
    description: 'Reads the video\'s timeline in trailerkit studio (the user\'s local timeline editor): the clips in order with their video and page times and speeds, the length, the style, score and mutes, the page\'s scenes and its editable texts (keys for the text op), and the open requests and proposals. A second block has the same as JSON. Call it first, before studio_edit: clip numbers and keys come from here. Works with or without the studio running.',
    inputSchema: z.object({ dir: z.string().describe('The project root, the video page\'s folder (e.g. trailerkit) or the page itself.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ dir }) => {
    try {
      const r = studioState(dir);
      return { content: [text(r.text), text(JSON.stringify(r.data, null, 2))] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_edit', {
    title: 'Propose a change to the studio\'s timeline',
    description: `Changes the video's timeline in trailerkit studio with the editor's own operations, as a PROPOSAL: the user sees it in the studio (before and after, change by change) and accepts or rejects it; nothing changes until they accept. Use it for anything the timeline can express: cuts, trims, order, speed, texts on screen, style, score, mutes. Call studio_state first for clip numbers and text keys. For an open-ended ask ("make it punchier") pass 2-3 variants instead of ops, each a different idea with its own title; the user picks one. Then look at it with studio_look; to refine, propose again with replaces: [the old ids], so the user never sees your drafts. Answers with the changes and the new length, or which op failed and why (nothing is stored then). apply: true writes edit.json directly instead of proposing: only when the user asked for that outright.\n\n${OPS_CHEAT}`,
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder or the page, as for studio_state.'),
      title: z.string().max(120).optional().describe('What the user reads on the card, a few words: "Tighter hook". With variants, the name of the set ("Punchier opening").'),
      ops: z.array(z.record(z.string(), z.any())).max(50).optional().describe('The operations, in order (see the list above).'),
      note: z.string().max(2000).optional().describe('Why, in a sentence or two.'),
      request: z.string().max(40).optional().describe('The studio request this answers (e.g. "r2"): the request then lists the proposal.'),
      answers: z.string().max(20).optional().describe('The note pinned on the timeline this answers (e.g. "n2", from studio_state): the studio shows it on that note. One proposal (or one set of variants) per note.'),
      variants: z.array(z.object({
        title: z.string().max(120).describe('This variant\'s name: "Fast cut", "Hold the demo".'),
        note: z.string().max(2000).optional().describe('What makes it different.'),
        ops: z.array(z.record(z.string(), z.any())).min(1).max(50).describe('Its operations.'),
      })).min(2).max(6).optional().describe('2-6 alternatives instead of ops; accepting one rejects the others.'),
      apply: z.boolean().optional().describe('Write edit.json now instead of proposing (default false). A running studio records it as an outside change the user can undo.'),
      replaces: z.array(z.string().max(20)).max(20).optional().describe('Your earlier open proposals these take the place of (e.g. ["p1", "p2"]): they are withdrawn, so the user sees only the new ones. Use it whenever you refine what you proposed.'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async (args) => {
    try {
      const r = studioEdit(args.dir, { ...args, author: authorOf(server) });
      return { content: [text(r.text), ...(r.data ? [text(JSON.stringify(r.data, null, 2))] : [])] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_look', {
    title: 'Look at the edited video',
    description: 'Frames of the edited video, as the studio and render play it, on one labelled contact sheet returned as an image: the current edit (edit.json), or a proposal\'s edit (proposal: its id) to check a change before the user reviews it. at: video seconds to show (default: the middle of every clip). Needs Chrome, Edge, Chromium or Brave (or BROWSER_PATH); takes a few seconds.',
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder or the page, as for studio_state.'),
      at: z.array(z.number().min(0)).max(12).optional().describe('Video seconds (in the edited video) to show; default: the middle of each clip, at most 12.'),
      proposal: z.string().optional().describe('A proposal id (e.g. "p3"): show its edit instead of the current one.'),
      width: z.number().int().min(160).max(1280).optional().describe('Width of each frame in px (default 640).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async ({ dir, at, proposal, width }, ctx) => {
    try {
      const { pageDir, pagePath, native, ctx: octx } = studioPage(dir);
      if (!pagePath) throw new Error(`No video page in ${pageDir}`);
      let E, editNow, what;
      if (proposal) {
        const p = readProposals(pageDir).find((x) => x.id === proposal);
        if (!p) throw new Error(`No proposal "${proposal}" (there are ${readProposals(pageDir).map((x) => x.id).join(', ') || 'none'})`);
        E = { edit: p.edit, file: `proposal ${p.id}` };
        editNow = p.edit; what = `proposal ${p.id} "${p.title}" (${p.state})`;
      } else {
        editNow = readCurrent(pageDir).edit;
        E = { edit: editNow, file: join(pageDir, 'edit.json') };
        what = 'the current edit';
      }
      const rows = native ? timelineRows(editNow, octx) : [];
      const labelAt = (t) => rows.find((r) => t >= r.start - 1e-9 && t < r.end - 1e-9)?.label ?? rows.at(-1)?.label ?? '';
      let shots;
      if (at?.length) shots = at.map((t) => ({ t, label: `${t.toFixed(2)} s${rows.length ? ` · ${labelAt(t)}` : ''}` }));
      else if (rows.length) shots = rows.slice(0, 12).map((r) => { const t = (r.start + r.end) / 2; return { t, label: `${t.toFixed(2)} s · ${r.n}. ${r.label}` }; });
      else throw new Error(`Pass at (video seconds): ${NO_NATIVE(dir)}`);
      await progress(ctx, 0, shots.length, 'loading the page');
      const r = await look(pagePath, shots, { edit: E, width: width ?? 640 });
      const outDir = join(studioDir(pageDir), 'look');
      mkdirSync(outDir, { recursive: true });
      const file = join(outDir, `${proposal ?? 'current'}.jpg`);
      writeFileSync(file, r.sheet);
      const lines = [`${what}: ${shots.length} frame${shots.length === 1 ? '' : 's'} of the ${s2(r.DURATION)} video at ${r.times.map((t) => t.toFixed(2)).join(', ')} s (${r.width}×${r.height} each). Sheet: ${file}`];
      if (r.errors.length) lines.push(`\nPage errors:\n${[...new Set(r.errors)].map((x) => `- ${x}`).join('\n')}`);
      lines.push('\nIs the change there, and does each frame still read well? Adjust with another studio_edit if not.');
      return { content: [text(lines.join('\n')), { type: 'image', data: r.sheet.toString('base64'), mimeType: 'image/jpeg' }] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_withdraw', {
    title: 'Withdraw your proposals',
    description: 'Takes back proposals you made that are still open (the user hasn\'t accepted or rejected them): the studio stops showing them and they become "superseded". To replace them with better ones in one step, use studio_edit with replaces instead. Accepted or rejected proposals stay as they are.',
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder or the page, as for studio_state.'),
      ids: z.array(z.string().max(20)).min(1).max(20).describe('The proposal ids, e.g. ["p1", "p2"].'),
      reason: z.string().max(200).optional().describe('Why, in a few words (the request\'s history shows it).'),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async ({ dir, ids, reason }) => {
    try {
      const { pageDir } = studioPage(dir);
      const me = authorOf(server);
      const theirs = readProposals(pageDir).filter((p) => ids.includes(p.id) && p.author !== me);
      if (theirs.length) throw new Error(`${theirs.map((p) => p.id).join(', ')} ${theirs.length > 1 ? 'are' : 'is'} not yours (by ${theirs[0].author}): only your own proposals can be withdrawn`);
      const { withdrawn, kept } = withdrawProposals(pageDir, ids, { reason: reason ?? null });
      const L = [withdrawn.length ? `Withdrew ${withdrawn.map((p) => `${p.id} "${p.title}"`).join(', ')}.` : 'Nothing withdrawn.'];
      if (kept.length) L.push(`${kept.join(', ')} ${kept.length > 1 ? 'were' : 'was'} already decided by the user and stay${kept.length > 1 ? '' : 's'} as ${kept.length > 1 ? 'they are' : 'it is'}.`);
      return { content: [text(L.join(' '))] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('studio_proposals', {
    title: 'List the studio\'s proposals',
    description: 'Lists the proposals for the studio\'s timeline (yours and the user\'s saved variants), oldest first, with their state: open (waiting for the user), accepted (only some ops when the user picked them), rejected (by the user, or because another variant of the group was accepted) or superseded (withdrawn by its author). Call it to learn what the user decided before you propose more.',
    inputSchema: z.object({
      dir: z.string().describe('The project root, the video page\'s folder or the page, as for studio_state.'),
      state: z.enum(['open', 'accepted', 'rejected', 'superseded']).optional().describe('Only these.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ dir, state }) => {
    try {
      const { pageDir } = studioPage(dir);
      const list = readProposals(pageDir).filter((p) => !state || p.state === state).slice(-40);
      if (!list.length) return { content: [text(`No ${state ? state + ' ' : ''}proposals in ${pageDir}.`)] };
      return { content: [text(`${list.length} proposal${list.length === 1 ? '' : 's'} (oldest first):\n${list.map((p) => `- ${proposalLine(p)}\n${changeLines(p)}`).join('\n')}`), text(JSON.stringify(list.map(brief), null, 2))] };
    } catch (e) { return fail(e); }
  });

  server.registerTool('render_status', {
    title: 'Check a render',
    description: 'Reports a render job\'s progress, or the finished MP4 with its duration, size and loudness. wait_seconds waits for the render to finish (up to 55 s) before answering.',
    inputSchema: z.object({
      job_id: z.string().describe('The id render returned.'),
      wait_seconds: z.number().min(0).max(55).optional().describe('Wait up to this long for the render to finish (default 0).'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ job_id, wait_seconds }, ctx) => {
    try {
      const job = jobs.get(job_id);
      if (!job) throw new Error(`No render job "${job_id}". Known: ${[...jobs.keys()].join(', ') || 'none'}.`);
      const until = Date.now() + (wait_seconds ?? 0) * 1000;
      while (job.state === 'running' && Date.now() < until && !ctx?.mcpReq?.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 500));
        if (job.total) await progress(ctx, job.frames, job.total, `frame ${job.frames}/${job.total}`);
      }
      return { content: [text(describeJob(job))], ...(job.state === 'failed' ? { isError: true } : {}) };
    } catch (e) { return fail(e); }
  });

  for (const [topic, file] of Object.entries(TOPICS)) {
    const html = file.endsWith('.html');
    server.registerResource(file, `trailerkit://docs/${file}`, {
      title: `trailerkit: ${topic}`,
      description: topic === 'workflow' ? 'The full trailerkit workflow (the skill).' : `trailerkit reference: ${topic}.`,
      mimeType: html ? 'text/html' : 'text/markdown',
    }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: html ? 'text/html' : 'text/markdown', text: docs()[file] }] }));
  }

  server.registerPrompt('launch_video', {
    title: 'Make a launch video',
    description: 'Make a launch video for a project with trailerkit, end to end, stopping for your approval of the storyboard.',
    argsSchema: z.object({
      project_dir: z.string().optional().describe('The project root (default: the current directory).'),
      style: z.enum(['classic', 'keynote', 'pitch', 'hype', 'studio']).optional().describe('The style preset; without one, the agent suggests one.'),
    }),
  }, ({ project_dir, style }) => ({
    messages: [{
      role: 'user',
      content: text(`Make a launch video for the project at ${project_dir || '.'} with trailerkit${style ? `, in the ${style} style (guide topic "styles")` : ''}.

1. Call init on that directory.
2. Call guide with topic "workflow" and follow it exactly: read the project, write trailerkit/storyboard.json, check it with check_storyboard, then show me the storyboard and wait for my approval before you build anything.
3. Build trailerkit/video.html from the template, using the project's real UI, styles and copy.
4. Call snap with the page and the storyboard, look at the contact sheet, fix what fails the review checklist, and snap again.
5. Call render, wait for it with render_status, and tell me where the MP4 is and anything you couldn't check.`),
    }],
  }));

  return server;
}

/** Runs the server over stdio until the client disconnects. */
export async function serve() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}
