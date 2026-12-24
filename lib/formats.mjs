// Frame sizes for render and snap: --size WxH, --vertical and --formats 16:9,9:16.
// A size reaches the page as ?size=WxH; Trailerkit.create() uses it unless the page pins its own
// width and height (docs/page-contract.md).

/** The named shapes, their frame size and the suffix their files get (none for 16:9). */
export const SHAPES = {
  '16:9': { width: 1920, height: 1080, suffix: '' },
  '9:16': { width: 1080, height: 1920, suffix: 'vertical' },
  '1:1': { width: 1080, height: 1080, suffix: 'square' },
  '4:5': { width: 1080, height: 1350, suffix: '4x5' },
};
const ALIASES = { landscape: '16:9', horizontal: '16:9', wide: '16:9', vertical: '9:16', portrait: '9:16', story: '9:16', reel: '9:16', square: '1:1' };

/**
 * A size from `1080x1920` (also `1080×1920` or `1080*1920`), a shape (`9:16`, `16:9`, `1:1`, `4:5`)
 * or a name (`vertical`, `square`, `landscape`). Returns { width, height, suffix }. Sides must be
 * even (H.264 in yuv420p needs it) and between 64 and 4096 px.
 */
export function parseSize(spec) {
  const s = String(spec ?? '').trim().toLowerCase();
  const shape = SHAPES[ALIASES[s] ?? s];
  if (shape) return { ...shape };
  const m = /^(\d+)\s*[x×*]\s*(\d+)$/.exec(s);
  if (!m) throw new Error(`Not a frame size: "${spec}". Use WxH (1080x1920) or a shape: ${Object.keys(SHAPES).join(', ')}, vertical, square`);
  const width = +m[1], height = +m[2];
  for (const [k, v] of [['width', width], ['height', height]]) {
    if (v < 64 || v > 4096) throw new Error(`Frame ${k} must be 64-4096 px (got ${v})`);
    if (v % 2) throw new Error(`Frame ${k} must be even for MP4 (got ${v})`);
  }
  const named = Object.values(SHAPES).find((x) => x.width === width && x.height === height);
  return { width, height, suffix: named ? named.suffix : `${width}x${height}` };
}

/** A comma-separated list of sizes (`16:9,9:16`), each as parseSize returns it, duplicates dropped. */
export function parseFormats(spec) {
  const out = [];
  for (const part of String(spec ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const f = parseSize(part);
    if (!out.some((o) => o.width === f.width && o.height === f.height)) out.push(f);
  }
  if (!out.length) throw new Error('--formats needs at least one size, e.g. --formats 16:9,9:16');
  return out;
}

/**
 * The sizes a render or snap makes from its options: `formats` (a list), else `size`, else
 * `vertical`; null means the page's own size (no ?size, exactly as before). Only one may be given.
 */
export function sizesFrom({ size, vertical, formats } = {}) {
  const given = [formats != null && 'formats', size != null && 'size', vertical && 'vertical'].filter(Boolean);
  if (given.length > 1) throw new Error(`Use one of --formats, --size and --vertical (got ${given.map((g) => '--' + g).join(' and ')})`);
  if (formats != null) return parseFormats(formats);
  if (size != null) return [parseSize(size)];
  if (vertical) return [parseSize('9:16')];
  return null;
}

/** `out/video.mp4` with a size's suffix: out/video-vertical.mp4, out/video-square.mp4 (16:9 keeps the name). */
export function withSuffix(file, suffix) {
  if (!suffix) return file;
  const m = /^(.*?)(\.[^.\\/]+)?$/.exec(file);
  return `${m[1]}-${suffix}${m[2] ?? ''}`;
}

/** The ?size= query value for a size. */
export const sizeQuery = ({ width, height }) => `${width}x${height}`;
