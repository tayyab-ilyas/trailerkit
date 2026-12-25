// Packs (docs/packs.md): pack.json checks, install / list / remove into a temp TRAILERKIT_PACKS,
// zips, init copying packs into a project, score presets, and the runtime's defineStyle and
// score.mix hooks (those need a browser). License checks use a mocked fetch; nothing goes online.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-packs-'));
const PACKS = join(tmp, 'packs');
process.env.TRAILERKIT_PACKS = PACKS; // before the modules read it
delete process.env.TRAILERKIT_LICENSE_STORE_ID; delete process.env.TRAILERKIT_LICENSE_PRODUCT_IDS; delete process.env.TRAILERKIT_LICENSE_PROVIDER; delete process.env.TRAILERKIT_LICENSE_API;
const P = await import('../lib/packs.mjs');
const { init, skillDocs } = await import('../lib/init.mjs');
const { storyboardSnaps } = await import('../lib/storyboard.mjs');

after(() => rmSync(tmp, { recursive: true, force: true }));

const write = (dir, files) => {
  for (const [f, body] of Object.entries(files)) {
    const p = join(dir, ...f.split('/'));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  }
  return dir;
};

const stylePack = (name = 'test-styles', style = 'lumen', extra = {}) => ({
  name, version: '1.0.0', kind: 'style', title: 'Test Styles', license: 'proprietary', min_trailerkit: '0.10.0',
  styles: [{ name: style, title: 'Lumen', summary: 'soft light', extends: 'keynote', css: `styles/${style}/style.css`, js: `styles/${style}/style.js`, skill: `styles/${style}/skill.md`, sample: `samples/${style}/index.html`, limits: { length: [20, 30], beat: [2, 6], words: 4 } }],
  files: [`styles/${style}/style.css`, `styles/${style}/style.js`, `styles/${style}/skill.md`, `samples/${style}/index.html`, 'LICENSE.txt'],
  ...extra,
});
const styleFiles = (m, style = m.styles[0].name) => ({
  'pack.json': m,
  [`styles/${style}/style.css`]: `.tk-style-${style} .tk-caption{font-weight:300}`,
  [`styles/${style}/style.js`]: `Trailerkit.defineStyle('${style}', { extends: 'keynote' });`,
  [`styles/${style}/skill.md`]: `# ${style}\n\nUse it softly.\n`,
  [`samples/${style}/index.html`]: '<!doctype html><title>sample</title>',
  'LICENSE.txt': 'proprietary',
  'junk/not-listed.txt': 'not in files, so not installed',
});
const preset = (name = 'glow', o = {}) => ({ name, title: 'Glow', summary: 'warm pop', genre: 'pop', bpm: 110, bpm_range: [100, 120], key: 'E', scale: 'major',
  arc: [{ bar: 0, mood: 'build' }, { drop: true, mood: 'drive' }, { from_end: 5, mood: 'resolve' }], drop: { bar: 2 }, mix: { drums: 1.2, space: 0.8 }, ...o });
const scorePack = (name = 'test-scores', presets = [preset()]) => ({
  pack: { name, version: '1.2.0', kind: 'score', title: 'Test Scores', license: 'proprietary', min_trailerkit: '0.10.0',
    presets: presets.map((p) => ({ name: p.name, title: p.title, file: `presets/${p.name}.json` })), files: presets.map((p) => `presets/${p.name}.json`) },
  files: Object.fromEntries(presets.map((p) => [`presets/${p.name}.json`, p])),
});

// a zip writer (deflate), with everything under one top folder as most zip tools do
function zip(files, top = '') {
  const locals = [], centrals = []; let off = 0;
  for (const [name0, body] of Object.entries(files)) {
    const name = Buffer.from(top + name0), data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)), comp = deflateRawSync(data), crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, name, comp); centrals.push(ch, name); off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('validatePack accepts a good style pack and names what is wrong with bad ones', () => {
  const dir = write(join(tmp, 'v-good'), styleFiles(stylePack()));
  assert.deepEqual(P.validatePack(stylePack(), dir).errors, []);
  const bad = (patch, re) => {
    const m = { ...stylePack(), ...patch };
    const errs = P.validatePack(m, dir).errors.join('\n');
    assert.match(errs, re, JSON.stringify(patch));
  };
  bad({ name: 'Bad Name' }, /name must be/);
  bad({ version: 'one' }, /version must be/);
  bad({ kind: 'video' }, /kind must be style or score/);
  bad({ license: '' }, /license is required/);
  bad({ min_trailerkit: '99.0.0' }, /needs trailerkit 99\.0\.0 or newer/);
  bad({ files: [...stylePack().files, '../outside.txt'] }, /must be a relative path inside the pack/);
  bad({ files: [...stylePack().files, 'missing.css'] }, /"missing\.css" is missing from the pack/);
  bad({ styles: [{ ...stylePack().styles[0], name: 'hype' }] }, /"hype" is a built-in style/);
  bad({ styles: [{ ...stylePack().styles[0], css: 'nope.css' }] }, /"nope\.css" is not in files/);
  bad({ styles: [{ ...stylePack().styles[0], extends: 'fancy' }] }, /extends must be one of/);
  const other = write(join(tmp, 'v-css'), { ...styleFiles(stylePack()), 'styles/lumen/style.css': '.tk-stage{color:red}', 'styles/lumen/style.js': 'console.log(1)' });
  const errs = P.validatePack(stylePack(), other).errors.join('\n');
  assert.match(errs, /must style \.tk-style-lumen/);
  assert.match(errs, /must call Trailerkit\.defineStyle\('lumen'/);
  assert.deepEqual(P.validatePack([]).errors, ['pack.json must be a JSON object']);
});

test('presets are checked, and make scores on bar lines', () => {
  assert.deepEqual(P.validatePreset(preset()), []);
  assert.match(P.validatePreset(preset('glow', { genre: 'polka' })).join(), /genre must be one of/);
  assert.match(P.validatePreset(preset('glow', { bpm: 200 })).join(), /bpm must be 60-180/);
  assert.match(P.validatePreset(preset('glow', { mix: { drums: 3 } })).join(), /mix\.drums must be 0-2/);
  assert.match(P.validatePreset(preset('glow', { mix: { cowbell: 1 } })).join(), /not a mix control/);
  assert.match(P.validatePreset(preset('glow', { drop: null })).join(), /arc uses the drop, but drop is not set/);
  assert.match(P.validatePreset(preset('glow', { arc: [{ bar: 1, mood: 'lift' }] })).join(), /arc\[0\] must start at bar 0/);

  const { score, music } = P.scoreFromPreset(preset(), { duration: 30 });
  const BAR = 240 / 110;
  assert.equal(score.bpm, 110);
  assert.equal(score.genre, 'pop');
  assert.equal(score.drop, +(2 * BAR).toFixed(3));
  assert.deepEqual(score.sections.map((s) => s.mood), ['build', 'drive', 'resolve']);
  for (const s of score.sections) assert.ok(Math.abs(s.at / BAR - Math.round(s.at / BAR)) < 1e-3, `${s.at} is on a bar line`);
  assert.ok(score.sections[2].at <= 25 + BAR / 2 && score.sections[2].at >= 25 - BAR / 2);
  assert.deepEqual(score.mix, { drums: 1.2, space: 0.8 });
  assert.equal(music.preset, 'glow');
  assert.equal(P.scoreFromPreset(preset(), { duration: 30, bpm: 150 }).score.bpm, 120, 'kept inside bpm_range');
  // a video too short for the drop: no drop, and the arc closes up
  const short = P.scoreFromPreset(preset('glow', { drop: { bar: 6 } }), { duration: 8 }).score;
  assert.equal(short.drop, undefined);
  assert.equal(short.sections[0].at, 0);
  // a short video keeps its resolve to the last quarter, so the drop still gets its drive
  const twelve = P.scoreFromPreset(preset('glow', { drop: { fraction: 0.4 } }), { duration: 12 }).score;
  assert.deepEqual(twelve.sections.map((x) => x.mood), ['build', 'drive', 'resolve']);
  assert.ok(twelve.sections[2].at >= 12 * 0.75 - 240 / 110 / 2, `resolve at ${twelve.sections[2].at}`);
  assert.throws(() => P.scoreFromPreset(preset(), {}), /duration/);
});

test('unzip reads deflated zips and refuses paths outside the pack', () => {
  const files = P.unzip(zip({ 'a.txt': 'hello', 'dir/b.json': { x: 1 } }));
  assert.equal(files['a.txt'].toString(), 'hello');
  assert.deepEqual(JSON.parse(files['dir/b.json']), { x: 1 });
  assert.throws(() => P.unzip(zip({ '../evil.txt': 'x' })), /outside the pack/);
  assert.throws(() => P.unzip(Buffer.from('not a zip at all, just text that is long enough')), /not a zip/);
});

test('add, list, update and remove packs in TRAILERKIT_PACKS', async () => {
  const src = write(join(tmp, 'src-styles'), styleFiles(stylePack()));
  const r = await P.addPack(src);
  assert.equal(r.name, 'test-styles');
  assert.equal(r.replaced, false);
  assert.equal(r.license, null);
  assert.ok(existsSync(join(PACKS, 'test-styles', 'pack.json')));
  assert.ok(existsSync(join(PACKS, 'test-styles', 'styles', 'lumen', 'style.css')));
  assert.ok(!existsSync(join(PACKS, 'test-styles', 'junk')), 'only the files pack.json lists are installed');

  // a score pack, from a zip with a top folder
  const sp = scorePack();
  const zipFile = join(tmp, 'scores.zip');
  writeFileSync(zipFile, zip({ 'pack.json': sp.pack, ...sp.files }, 'test-scores-1.2.0/'));
  assert.equal((await P.addPack(zipFile)).kind, 'score');

  const list = P.listPacks();
  assert.deepEqual(list.map((p) => p.name), ['test-scores', 'test-styles']);
  assert.deepEqual(P.installedStyles().map((s) => s.name), ['lumen']);
  assert.equal(P.findPreset('glow').genre, 'pop');
  assert.throws(() => P.findPreset('nope'), /No installed score preset "nope" \(installed: glow\)/);
  const text = P.describePacks(list, { duration: 20 });
  assert.match(text, /test-styles 1\.0\.0/);
  assert.match(text, /style  lumen/);
  assert.match(text, /score  glow .*pop, 110 bpm/);
  assert.match(text, /score: \{"bpm":110/);

  assert.equal((await P.addPack(src)).replaced, true, 'adding again updates it');
  // another pack can't take a style name that is installed
  const clash = write(join(tmp, 'src-clash'), styleFiles(stylePack('other-pack')));
  await assert.rejects(P.addPack(clash), /style "lumen" is already installed by pack test-styles/);
  // a broken pack is not installed
  const broken = write(join(tmp, 'src-broken'), { ...styleFiles(stylePack('broken-pack', 'brk')), 'pack.json': { ...stylePack('broken-pack', 'brk'), files: ['nope.css'] } });
  await assert.rejects(P.addPack(broken), /broken-pack is not a valid pack/);
  assert.ok(!existsSync(join(PACKS, 'broken-pack')));
  await assert.rejects(P.addPack(join(tmp, 'nowhere')), /No such pack/);
  await assert.rejects(P.addPack('http://example.com/pack.zip'), /https/);

  const fetched = [];
  const fakeFetch = async (url) => { fetched.push(url); return new Response(zip({ 'pack.json': sp.pack, ...sp.files }), { status: 200 }); };
  assert.equal((await P.addPack('https://packs.example/test-scores.zip', { fetch: fakeFetch })).replaced, true);
  assert.deepEqual(fetched, ['https://packs.example/test-scores.zip']);

  const rm = await P.removePack('test-scores');
  assert.equal(rm.deactivated, false);
  assert.ok(!existsSync(join(PACKS, 'test-scores')));
  await assert.rejects(P.removePack('test-scores'), /No installed pack "test-scores"/);
});

test('a pack that requires a key is activated once, kept, and released on remove', async () => {
  const m = stylePack('paid-styles', 'velvet', { licensing: { provider: 'lemonsqueezy', required: true, store_id: 77, product_ids: [501] } });
  const src = write(join(tmp, 'src-paid'), styleFiles(m));
  await assert.rejects(P.addPack(src), /paid-styles needs a license key: trailerkit pack add .* --key <your key>/);
  assert.ok(!existsSync(join(PACKS, 'paid-styles')));

  const calls = [];
  const fetch = async (url, init) => {
    const body = Object.fromEntries(new URLSearchParams(init.body));
    calls.push({ url, body });
    if (url.endsWith('/activate')) return Response.json({ activated: true, error: null, license_key: { status: 'active', key: body.license_key, expires_at: null }, instance: { id: 'inst-1', name: body.instance_name }, meta: { store_id: 77, product_id: 501, product_name: 'Styles Pro' } });
    if (url.endsWith('/deactivate')) return Response.json({ deactivated: true, error: null, meta: { store_id: 77, product_id: 501 } });
    return Response.json({ error: 'unexpected' }, { status: 400 });
  };
  const r = await P.addPack(src, { key: 'AAAA-BBBB-CCCC-1234', fetch });
  assert.deepEqual(r.license, { provider: 'lemonsqueezy', key: '…1234', product: 'Styles Pro' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.lemonsqueezy.com/v1/licenses/activate');
  assert.equal(calls[0].body.license_key, 'AAAA-BBBB-CCCC-1234');
  const rec = JSON.parse(readFileSync(join(PACKS, 'paid-styles', '.trailerkit-install.json'), 'utf8'));
  assert.equal(rec.license.instance_id, 'inst-1');
  assert.equal(P.listPacks().find((p) => p.name === 'paid-styles').licensed.key, '…1234', 'listing never shows the key');

  // an update of the same pack keeps the activation without asking for the key again
  assert.equal((await P.addPack(src, { fetch: async () => { throw new Error('no network needed'); } })).replaced, true);

  // init never copies the install record (it holds the key) into a project
  assert.ok(!P.packProjectFiles().some(([f]) => f.includes('.trailerkit-install')));

  const rm = await P.removePack('paid-styles', { fetch });
  assert.equal(rm.deactivated, true);
  assert.deepEqual(calls.at(-1), { url: 'https://api.lemonsqueezy.com/v1/licenses/deactivate', body: { license_key: 'AAAA-BBBB-CCCC-1234', instance_id: 'inst-1' } });

  // removing still works offline; the note says the activation was not released
  await P.addPack(src, { key: 'AAAA-BBBB-CCCC-1234', fetch });
  const off = await P.removePack('paid-styles', { fetch: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(off.deactivated, false);
  assert.match(off.note, /could not be released/);
  assert.ok(!existsSync(join(PACKS, 'paid-styles')));
});

test('init copies installed packs into the project and lists them in the skill', async () => {
  const proj = join(tmp, 'proj');
  mkdirSync(proj);
  const res = init(proj);
  const paths = res.map((r) => r.path);
  assert.ok(paths.includes('trailerkit/packs/test-styles/styles/lumen/style.css'));
  assert.ok(paths.includes('trailerkit/packs/test-styles/pack.json'));
  assert.ok(!paths.some((p) => p.includes('.trailerkit-install')));
  assert.match(readFileSync(join(proj, 'trailerkit', '.gitignore'), 'utf8'), /^packs\/$/m);
  const styles = readFileSync(join(proj, '.claude', 'skills', 'trailerkit', 'styles.md'), 'utf8');
  assert.match(styles, /## Premium styles \(installed packs\)/);
  assert.match(styles, /\| `lumen` \| test-styles \| soft light \| `keynote` \|/);
  assert.match(styles, /<link rel="stylesheet" href="packs\/test-styles\/styles\/lumen\/style\.css">/);
  assert.match(styles, /Use it softly\./);
  assert.ok(init(proj).every((r) => r.status === 'unchanged'), 'init again changes nothing');

  // score presets go into music.md
  const sp = scorePack();
  await P.addPack(write(join(tmp, 'src-scores'), { 'pack.json': sp.pack, ...sp.files }));
  assert.match(skillDocs('tk')['music.md'], /## Score presets \(installed packs\)[\s\S]*tk pack score <preset> --duration[\s\S]*\| `glow` \| test-scores \| pop \| 110 bpm \(100-120\) \|/);

  // the storyboard check knows the premium style and uses its limits
  const sb = join(tmp, 'sb.json');
  writeFileSync(sb, JSON.stringify({ style: 'lumen', format: { duration: 40 }, beats: [{ at: 0, end: 36, role: 'moment', mood: 'air', camera: 'still', caption: 'one two three four five' }, { at: 36, end: 40, role: 'end', mood: 'resolve' }] }));
  const w = storyboardSnaps(sb).warnings.join('\n');
  assert.doesNotMatch(w, /is not one of/);
  assert.match(w, /lumen: at most 4/);
  assert.match(w, /lumen beats run 2-6s/);
  assert.match(w, /lumen videos run 20-30s/);
  writeFileSync(sb, JSON.stringify({ style: 'nosuch', beats: [{ at: 0, end: 25, role: 'hook', mood: 'air' }] }));
  assert.match(storyboardSnaps(sb).warnings.join('\n'), /style "nosuch" is not one of classic, keynote, pitch, hype, studio, lumen/);
});

test('the pack CLI lists, scores and removes', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = (...a) => spawnSync(process.execPath, [join(ROOT, 'bin', 'trailerkit.mjs'), ...a], { encoding: 'utf8', env: { ...process.env, TRAILERKIT_PACKS: PACKS } });
  const list = cli('pack', 'list');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /test-styles 1\.0\.0/);
  const sc = cli('pack', 'score', 'glow', '--duration', '24', '--json');
  assert.equal(sc.status, 0, sc.stderr);
  assert.equal(JSON.parse(sc.stdout).score.genre, 'pop');
  assert.match(cli('pack', 'score', 'glow').stderr, /--duration/);
  assert.match(cli('pack', 'fly').stderr, /Unknown pack command "fly"/);
  const rm = cli('pack', 'remove', 'test-scores');
  assert.equal(rm.status, 0, rm.stderr);
  assert.match(rm.stdout, /removed test-scores/);
});

// ---------------------------------------------------------------- the runtime's hooks
const { findBrowser } = await import('../lib/browser.mjs');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();

test('runtime: defineStyle registers a pack style; score.mix leaves the default score untouched', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 90000 }, async () => {
  const { default: puppeteer } = await import('puppeteer-core');
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const file = join(tmp, 'rt.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href}"></script></head><body><div class="tk-stage"></div></body></html>`);
    await page.goto(pathToFileURL(file).href + '?render=1', { waitUntil: 'load' });
    const r = await page.evaluate(async () => {
      const out = {};
      const err = (f) => { try { f(); return null; } catch (e) { return e.message; } };
      out.builtin = err(() => Trailerkit.defineStyle('keynote', {}));
      out.badBase = err(() => Trailerkit.defineStyle('glow', { extends: 'nope' }));
      out.badGenre = err(() => Trailerkit.defineStyle('glow', { genre: 'polka' }));
      Trailerkit.defineStyle('glow', { extends: 'keynote', bpm: 90, caption: { exit: 'cut' } });
      const reel = Trailerkit.create({ style: 'glow', duration: 2 });
      out.cls = document.querySelector('.tk-stage').classList.contains('tk-style-glow');
      out.bpm = window.trailerkit.score.bpm;
      out.style = reel.style;
      // a neutral mix renders the default score; a real mix changes it. Two renders of the same
      // score differ in a few samples (the browser's reverb), so compare against that.
      const stem = async (score) => { Trailerkit.create({ duration: 2, score }); return window.trailerkit.stems.music(); };
      const diff = (x, y) => { let n = 0; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++; return n; };
      const base = { bpm: 120, genre: 'garage', sections: [{ at: 0, mood: 'drive' }] };
      const a = await stem(base), a2 = await stem(base), b = await stem({ ...base, mix: { drums: 1, music: 1, space: 1 } }), c = await stem({ ...base, mix: { drums: 0.2, space: 1.8 } });
      out.noise = diff(a, a2); out.neutral = diff(a, b); out.mixed = diff(a, c); out.len = a.length;
      return out;
    });
    assert.match(r.builtin, /built-in style and can't be redefined/);
    assert.match(r.badBase, /not a built-in style/);
    assert.match(r.badGenre, /unknown score genre "polka"/);
    assert.equal(r.cls, true);
    assert.equal(r.bpm, 90);
    assert.equal(r.style, 'glow');
    assert.ok(r.neutral <= Math.max(200, 4 * r.noise), `a neutral mix renders the default score (${r.neutral} vs ${r.noise} differing characters)`);
    assert.ok(r.mixed > r.len / 4, `a mix changes the balance (${r.mixed} of ${r.len})`);
  } finally {
    await browser.close();
  }
});

test('a score pack can bring its own band: band presets validate, and scores and docs name the script', () => {
  const banded = preset('orbit', { genre: 'orbit-band' });
  assert.match(P.validatePreset(banded).join(), /genre must be one of/, 'a band genre needs a band script');
  assert.deepEqual(P.validatePreset(banded, { band: 'bands/orbit.js' }), []);
  assert.match(P.validatePreset(preset('orbit', { genre: 'trap' }), { band: 'bands/orbit.js' }).join(), /not a built-in genre/);

  const dir = join(tmp, 'band-pack');
  const m = { name: 'band-scores', version: '1.0.0', kind: 'score', title: 'Band Scores', license: 'proprietary', min_trailerkit: '0.10.0',
    presets: [{ name: 'orbit', title: 'Glow', file: 'presets/orbit.json', band: 'bands/orbit.js' }], files: ['presets/orbit.json', 'bands/orbit.js'] };
  write(dir, { 'pack.json': m, 'presets/orbit.json': banded, 'bands/orbit.js': "Trailerkit.defineBand('orbit-band', { band: (k) => ({ play() {} }) });" });
  assert.deepEqual(P.validatePack(m, dir).errors, []);
  rmSync(join(dir, 'bands', 'orbit.js'));
  assert.match(P.validatePack(m, dir).errors.join(), /bands\/orbit\.js/);

  const { score, music } = P.scoreFromPreset({ ...banded, band: 'bands/orbit.js', pack: 'band-scores' }, { duration: 20 });
  assert.equal(score.genre, 'orbit-band');
  assert.equal(music.script, 'packs/band-scores/bands/orbit.js');
  assert.equal(P.scoreFromPreset(preset(), { duration: 20 }).music.script, undefined, 'built-in genres need no script');
});

test('runtime: defineBand adds a genre that plays every section with its own instruments', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 90000 }, async () => {
  const { default: puppeteer } = await import('puppeteer-core');
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const file = join(tmp, 'band.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href}"></script></head><body><div class="tk-stage"></div></body></html>`);
    await page.goto(pathToFileURL(file).href + '?render=1', { waitUntil: 'load' });
    const r = await page.evaluate(async () => {
      const out = {}, calls = [];
      const err = (f) => { try { f(); return null; } catch (e) { return e.message; } };
      out.builtin = err(() => Trailerkit.defineBand('trap', { band: () => ({ play() {} }) }));
      out.noBand = err(() => Trailerkit.defineBand('hum', {}));
      out.badRunup = err(() => Trailerkit.defineBand('hum', { band: () => ({ play() {} }), runup: [1, 2] }));
      out.unknown = await (async () => { try { Trailerkit.create({ duration: 1, score: { bpm: 100, genre: 'hum', sections: [{ at: 0, mood: 'drive' }] } }); await window.trailerkit.stems.music(); return null; } catch (e) { return e.message; } })();
      Trailerkit.defineBand('hum', { runup: [400, 3000, 0.4], band: (k) => {
        out.kit = ['ctx', 'B', 'bar', 'chord', 'tonic', 'buses', 'kik', 'n808', 'piano', 'strings', 'pad'].filter((x) => !(x in k));
        return {
          play(mood, t0, t1) { calls.push(mood); for (let t = t0; t < t1 - 0.05; t += k.B) { k.kik(t, 0.4); k.piano(k.buses.keys, t, k.chord('I').notes[0], 0.05, 1); } },
          impact(t) { calls.push('impact'); k.boom(t, 0.4); },
        };
      } });
      out.bands = Trailerkit.bands();
      Trailerkit.defineStyle('humstyle', { extends: 'hype', genre: 'hum' });
      Trailerkit.create({ duration: 4, score: { bpm: 120, genre: 'hum', drop: 2, sections: [{ at: 0, mood: 'build' }, { at: 2, mood: 'drive' }] } });
      const bin = atob(await window.trailerkit.stems.music()), pcm = new Int16Array(Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer.slice(44));
      let peak = 0; for (const v of pcm) peak = Math.max(peak, Math.abs(v) / 32768);
      out.peak = peak; out.calls = calls;
      return out;
    });
    assert.match(r.builtin, /built-in genre/);
    assert.match(r.noBand, /needs band\(kit\)/);
    assert.match(r.badRunup, /runup must be/);
    assert.match(r.unknown, /unknown score genre "hum".*band loads with its script/);
    assert.deepEqual(r.kit, [], 'the kit has the score context and instruments');
    assert.deepEqual(r.bands, ['hum']);
    assert.deepEqual(r.calls.filter((c) => c !== 'impact'), ['build', 'drive']);
    assert.ok(r.calls.includes('impact'), 'the band plays its own drop hit');
    assert.ok(r.peak > 0.05, `the band is heard (peak ${r.peak})`);
  } finally {
    await browser.close();
  }
});
