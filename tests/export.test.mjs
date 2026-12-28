// Export presets (lib/export.mjs, `trailerkit export`, POST /api/render/<id>/export): a short test
// video made with ffmpeg, exported for each preset and checked against the platforms' limits.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportVideo, parsePresets, fitInside, PRESETS, PRESET_NAMES } from '../lib/export.mjs';
import { ffmpegBin, probeMedia } from '../lib/media.mjs';

const skip = (() => { try { ffmpegBin(); return false; } catch { return 'no ffmpeg (npm ci --ignore-scripts skips its download)'; } })();
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-export-'));
const video = join(tmp, 'clip.mp4');
before(() => {
  if (skip) return;
  // 6 s of moving test pattern with a tone: enough motion to make a GIF work for its budget
  const r = spawnSync(ffmpegBin(), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test('presets: names, all, and readable errors', () => {
  assert.deepEqual(parsePresets('all'), PRESET_NAMES);
  assert.deepEqual(parsePresets('gif, x,gif'), ['gif', 'x']);
  assert.throws(() => parsePresets('tiktok'), /No export preset tiktok/);
  assert.throws(() => parsePresets(''), /--preset is one or more/);
  assert.deepEqual(fitInside(3840, 2160, [1920, 1200]), [1920, 1080]);
  assert.deepEqual(fitInside(1080, 1920, [1200, 1920]), [1080, 1920]);
  assert.deepEqual(fitInside(1280, 720, [1920, 1080]), [1280, 720], 'never upscaled');
});

test('every preset makes a file within its platform\'s limits', { skip }, async () => {
  const seen = [];
  const files = await exportVideo(video, PRESET_NAMES, { outDir: join(tmp, 'out'), onProgress: (p, k) => seen.push([p, k]) });
  const by = (p) => files.filter((f) => f.preset === p);
  for (const p of ['gif', 'ph-gif']) {
    const [f] = by(p), info = probeMedia(f.path);
    assert.ok(f.bytes <= PRESETS[p].budget, `${p}: ${f.bytes} bytes`);
    assert.equal(statSync(f.path).size, f.bytes);
    assert.ok(info.width >= 640 || f.trimmed === false, `${p} stays at least 640 px wide`);
  }
  assert.ok(Math.abs(by('ph-gif')[0].width / by('ph-gif')[0].height - 1270 / 760) < 0.02, 'the Product Hunt gallery shape');
  for (const p of ['x', 'linkedin']) {
    const [f] = by(p), info = probeMedia(f.path);
    assert.deepEqual([info.video, info.audio, info.width, info.height], ['h264', 'aac', 1920, 1080], p);
    assert.equal(info.fps, 30);
    assert.ok(Math.abs(info.duration - 6) < 0.2);
  }
  assert.deepEqual(by('thumbnail').map((f) => [f.width, f.height]), [[1280, 720], [1200, 630]]);
  assert.ok(by('thumbnail').every((f) => f.at > 0.5 && f.at < 5.5), 'a frame from the middle');
  assert.ok(PRESET_NAMES.every((p) => seen.some(([q]) => q === p)), 'progress for each');
});

test('a GIF budget it can\'t meet at full length gets a shorter loop; X keeps to 2:20', { skip }, async () => {
  const [f] = await exportVideo(video, ['gif'], { outDir: join(tmp, 'small'), maxMB: 0.75 });
  assert.ok(f.bytes <= 0.75 * 1024 * 1024 && f.trimmed && f.seconds < 6, JSON.stringify(f));
  assert.equal(PRESETS.x.maxSeconds, 140);
  await assert.rejects(exportVideo(join(tmp, 'nope.mp4'), ['x']), /No video/);
});
