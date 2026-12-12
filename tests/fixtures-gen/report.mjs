// Prints expected vs detected for every synthetic fixture: the numbers behind tests/musicref.test.mjs.
//   node tests/fixtures-gen/report.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as F from './audio.mjs';
import { analyzeMusic, scoreFromRef } from '../../lib/musicref.mjs';

if (!F.hasFfmpeg) { console.error('ffmpeg-static binary is missing'); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'trailerkit-musicref-report-'));
const rows = [];
const row = (fixture, want, a, extra = '') => rows.push({ fixture, expected: want,
  detected: `${a.bpm} bpm · ${a.key} ${a.scale} · drops [${a.drops.join(', ')}]`,
  conf: `bpm ${a.confidence.bpm} key ${a.confidence.key}`, extra });
try {
  for (const b of [72, 85, 100, 124, 140]) row(`click ${b}`, `${b} bpm`, analyzeMusic(F.clickTrack(dir, b)));
  for (const [k, v] of Object.entries(F.KEYS)) row(`chords ${k}`, `${v.key} ${v.mode}`, analyzeMusic(F.chordTrack(dir, k)));
  const d = analyzeMusic(F.dropTrack(dir)), ds = scoreFromRef(d, { duration: d.duration, style: 'hype' });
  row('drop', '124 bpm · A minor · drop 8.0', d, `score: drop ${ds.score.drop} (song from ${ds.start}), ${ds.score.scale}, ${ds.score.genre}`);
  const t = analyzeMusic(F.twoSectionTrack(dir));
  row('two-section', '100 bpm · C major · low 0-15, high 15-30', t, t.sections.map((s) => `${s.level} ${s.at}-${s.end}`).join(' · '));
} finally { rmSync(dir, { recursive: true, force: true }); }
console.table(rows);
