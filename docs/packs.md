# Packs: premium styles and score presets

trailerkit is MIT and complete without packs: the five styles, the generated score, the renderer,
the skill and the MCP server are all free. A pack is optional extra content that sits on top of it:

- a **style pack** adds styles you use like the built-in ones (`"style": "<name>"` in the
  storyboard, `Trailerkit.create({ style })` in the page), each with its CSS, a small script, notes
  for the agent and a sample page;
- a **score pack** adds presets for trailerkit's own generated score: genre, tempo, key, the mood
  arc, the drop and the band's balance. A preset is parameters, not a recording, and the music it
  makes is generated on your machine like every other trailerkit score.

Packs are distributed separately from trailerkit, under their own license (usually proprietary).
None of their files are in the npm package or this repository.

## After you buy a pack

You get a zip and a license key for each pack, from the link in your purchase email. Styles Pro and
Scores Pro each have their own key; Both Packs gives you both, so match each key to its zip.

1. Use trailerkit 0.11.1 or later. `npx @txyyxb/trailerkit --version` prints it.
2. Install each pack with its own key, from anywhere:

   ```sh
   npx @txyyxb/trailerkit pack add ~/Downloads/styles-pro-1.0.0.zip --key <your Styles Pro key>
   npx @txyyxb/trailerkit pack add ~/Downloads/scores-pro-1.0.0.zip --key <your Scores Pro key>
   ```

   The key is checked once and activated for this computer (up to 3 computers per key).
3. In each project where you want them, run init again: `npx @txyyxb/trailerkit init`. It copies the
   packs into `trailerkit/packs/` and tells your agent about the new styles and score presets.
4. Ask your agent for them by name: "make a launch video in the phosphor style", "score it with
   low-orbit".

If you installed trailerkit so that `trailerkit` is on your PATH, the commands below work without
`npx @txyyxb/`. To move a pack to another computer, `pack remove` it here first to free its
activation.

## Install, list, remove

```sh
trailerkit pack add styles-pro-1.0.0.zip --key XXXX-XXXX-XXXX-XXXX   # a .zip, a folder or an https URL
trailerkit pack list
trailerkit pack remove styles-pro
```

Packs install to `~/.trailerkit/packs/<name>/` (set `TRAILERKIT_PACKS` to use another folder).
Adding a pack that is already installed updates it. Then run `trailerkit init` in your project
(again): it copies every installed pack into `trailerkit/packs/`, adds the pack styles to the
skill's `styles.md` and the score presets to its `music.md`, and adds `packs/` to
`trailerkit/.gitignore`. An existing `.gitignore` you changed is left alone; add `packs/` to it
yourself, unless your repo is private and the pack's license covers everyone who can read it.
Pages load the pack's files from `trailerkit/packs/`, so a page renders the same on any machine the
project is copied to, without the pack installed there.

With the MCP server, `list_packs` shows what is installed (and, with `duration`, the score each
preset makes). Installing is CLI only, so a license key never passes through a chat.

To get a preset's score for a 30-second video:

```sh
trailerkit pack score <preset> --duration 30          # --bpm moves it within the preset's range; --json
```

It prints the `score` object for `Trailerkit.create({ score })` and the storyboard `music` block.

## License keys: an honour system

A paid pack's `pack.json` says it needs a key. `pack add --key` checks the key once with the store's
license API, activates it for this machine, and keeps the key and activation id in the installed
pack's `.trailerkit-install.json` (never copied into projects). `pack list` shows only the key's
last four characters. `pack remove` releases the activation, so the key can be used on another
machine; if that fails (offline), the pack is still removed and the note says so.

That is all the checking there is. Rendering never contacts anyone, nothing is encrypted or
obfuscated, and a pack's files are plain CSS, JavaScript, Markdown and JSON that anyone with the
files could copy. The key check tells an honest buyer that their key is right and lets the seller
count activations; it is not copy protection. Buy packs you use, and don't publish their files.

The provider is pluggable: `lib/license-<provider>.mjs` exports `activate`, `validate` and
`deactivate`. trailerkit ships two:

- **`polar`** (the default): [Polar's license keys](https://polar.sh/docs/features/benefits/validate-license-keys),
  through the customer-portal endpoints (`POST /v1/customer-portal/license-keys/activate`,
  `/validate`, `/deactivate`). They take no access token: the buyer's key is the credential, so
  nothing secret ships with trailerkit. A Polar key belongs to a license-key *benefit*, not a
  product, so `store_id` is the organization id and `product_ids` are benefit ids. Give each pack
  its own license-key benefit and attach it to the pack's product and to any bundle: a bundle
  buyer gets one key per pack. If the benefit has no device activation limit, the key is checked
  without an activation.
- **`lemonsqueezy`**: [Lemon Squeezy's License API](https://docs.lemonsqueezy.com/api/license-api)
  (`POST /v1/licenses/activate`, `/validate`, `/deactivate`), kept for keys already sold there.
  Lemon Squeezy takes no new sellers and stops processing payments on 31 March 2027.

The key must belong to the store and product the pack names, so a key bought for something else
is refused (and its activation released). Settings come from the pack's `licensing`
block, and the environment overrides them:

| pack.json `licensing` | Environment | Meaning |
| --- | --- | --- |
| `provider` | `TRAILERKIT_LICENSE_PROVIDER` | `polar` (default), `lemonsqueezy`, or the name of another provider file |
| `required` | | `true`: `pack add` refuses to install without `--key` |
| `store_id` | `TRAILERKIT_LICENSE_STORE_ID` | the store the key must belong to (Polar: the organization id; required) |
| `product_ids` | `TRAILERKIT_LICENSE_PRODUCT_IDS` (comma-separated) | the products the key may be for (Polar: license-key benefit ids) |
| `api` | `TRAILERKIT_LICENSE_API` | the provider's API base URL (tests, a proxy, or Polar's sandbox: `https://sandbox-api.polar.sh/v1/customer-portal/license-keys`) |

Without a store or product (Lemon Squeezy only), the key is still activated but not checked against a store; `pack add`
records that.

## The pack format

A pack is a folder (or a .zip of one, optionally inside a single top folder) with `pack.json`:

```json
{
  "name": "styles-pro",
  "version": "1.0.0",
  "kind": "style",
  "title": "trailerkit Styles Pro",
  "license": "proprietary",
  "min_trailerkit": "0.11.1",
  "licensing": { "provider": "polar", "required": true, "store_id": "<organization id>", "product_ids": ["<license-key benefit id>"] },
  "styles": [
    {
      "name": "lumen",
      "title": "Lumen",
      "summary": "One line: what it feels like and what it suits",
      "extends": "keynote",
      "css": "styles/lumen/style.css",
      "js": "styles/lumen/style.js",
      "skill": "styles/lumen/skill.md",
      "sample": "samples/lumen/index.html",
      "limits": { "length": [20, 35], "beat": [2, 6], "words": 5 }
    }
  ],
  "files": ["LICENSE.txt", "styles/lumen/style.css", "styles/lumen/style.js", "styles/lumen/skill.md", "samples/lumen/index.html"]
}
```

- `name`: 2–32 lowercase letters, digits and dashes. It is the install folder and the folder under
  `trailerkit/packs/`.
- `kind`: `style` (with `styles`) or `score` (with `presets`).
- `license`: the pack's license, e.g. `"proprietary"`, with the terms in a file the pack lists.
- `min_trailerkit`: the oldest trailerkit the pack works with; older versions refuse to install it.
- `files`: every file the pack ships, as relative paths with forward slashes. Only `pack.json` and
  these files are installed, and every path a style or preset names must be in the list.
- `licensing` (optional): see above. Never put a key or a secret in `pack.json`.

`trailerkit pack add` checks all of this (and that each file exists, that a style's CSS styles
`.tk-style-<name>`, and that its script calls `Trailerkit.defineStyle`) and installs nothing if
anything is wrong.

### A style

A style's name can't be a built-in one (`classic`, `keynote`, `pitch`, `hype`, `studio`) or a style
another installed pack already has.

- **`js`** registers the style with the runtime. It is loaded after `trailerkit.js` and before
  `create()`:

  ```js
  Trailerkit.defineStyle('lumen', {
    extends: 'keynote',             // start from a built-in style's defaults
    caption: { enter: 'rise', exit: 'fade' }, ease: 'expo.inOut',
    appear: { y: 40, scale: 0.98, dur: 0.9, ease: 'expo.out' },
    wipe: 'fade', breathe: 0.004, grain: 0.03, fx: 0.8,
    bpm: 84, genre: 'cinematic', mood: 'air', // the score it gets by default
    voRate: 3.8,                     // the fastest a voiced line may be spoken, in words a second
  });
  ```

  Anything it doesn't name comes from `extends`. The script may also define helpers of its own (on
  a global named after the pack), the way `fx.js` adds blocks for `studio`.
- **`css`** is the look: rules under `.tk-style-<name>`, the class `create()` puts on the stage
  (caption type, frames, backdrop, markers). Keep it to the stage; the product's own UI keeps its
  own styles.
- **`skill`** is what the agent reads about the style, appended to the skill's `styles.md`: what it
  feels like, which products it suits, story, captions, type, palette, camera, motion,
  transitions, end card and music, and what not to do. Write it like the sections of
  [skill/styles.md](../skill/styles.md).
- **`sample`** is a complete page in the style, for the agent and the buyer to learn from. Write it
  as it sits once installed, in `trailerkit/packs/<pack>/<sample>`: the runtime is
  `../../../../runtime/` from `samples/<style>/index.html`, and the style's files are relative to
  it.
- **`limits`** (optional) are the storyboard check's video length, moment and proof beat length
  (seconds) and caption words; anything left out comes from `extends`.

### A score preset

Each entry in `presets` is `{ "name", "title", "file" }`, and the file holds the preset:

```json
{
  "name": "low-orbit",
  "title": "Low Orbit",
  "summary": "dark and wide, a slow swell into low hits",
  "genre": "cinematic",
  "bpm": 68, "bpm_range": [62, 76],
  "key": "D", "scale": "minor",
  "arc": [{ "bar": 0, "mood": "air" }, { "drop": true, "mood": "drive" }, { "from_end": 5, "mood": "resolve" }],
  "drop": { "fraction": 0.4 },
  "mix": { "drums": 1.2, "music": 1, "space": 1.4 }
}
```

- `genre` is one of the runtime's bands (`pop`, `cinematic`, `lofi`, `trap`, `garage`); `bpm`
  60–180; `key` a note name; `scale` `major` or `minor`.
- `arc` is the moods (`tense`, `lift`, `build`, `drive`, `air`, `resolve`, `none`) and where each
  starts: `bar` (from the start), `fraction` (of the video), `from_end` (seconds before the end) or
  `drop: true`. Every time lands on a bar line.
- `drop` is `{ "bar": n }` or `{ "fraction": 0-1 }`; a video too short for it gets none.
- `mix` (optional) balances the score: `drums`, `music` (the rest of the band) and `space` (the
  reverb send), each a multiplier from 0 to 2. Without it the score is exactly the default one; the
  render brings the whole mix to the same loudness either way.

### A preset with its own band

A preset can play a band of the pack's own instead of a built-in one (trailerkit 0.12.0 or later).
Name a script in its entry, `{ "name", "title", "file", "band": "bands/low-orbit.js" }`, and set
the preset's `genre` to the name that script registers:

```js
Trailerkit.defineBand('low-orbit', {
  runup: [320, 2600, 0.4],          // optional: the two bars before a drop (highpass Hz, lowpass Hz, level)
  band(k) {                         // called once per render
    return {
      play(mood, t0, t1, len, prev) { /* schedule this section's notes, t0 to t1 seconds */ },
      impact(t, crashed) { /* the hit on the drop */ },
      sweep(t0, t1) { /* optional: the sound that leads into the drop */ },
    };
  },
});
```

`k` is the score's context: `ctx` (the OfflineAudioContext), `B` (a beat in seconds), `bar`,
`tonic` (a MIDI note), `scale`, `chord(name)`, `N(midi)` (Hz), `r` (a seeded random), `env`,
`noiseSrc`, the buses (`k.buses.music`, `beat`, `keys`, `strings`, `lead`, `vox`, `sat` and
`verb`; `k.bus(gain, reverb, dest, role)` makes another that follows the preset's `mix`), and the
built-in instruments (`kik`, `snr`, `hh`, `clap`, `n808`, `piano`, `strings`, `ep`, `organ`,
`glass`, `vox`, `sub`, `bass`, `boom`, `crash`, `riser`, `roll` and more). A band can also build
its own nodes on `ctx`. Use `k.r`, never `Math.random`, so every render is the same.

`pack score` and the agent's skill tell the page to load the script after `trailerkit.js`; the
script's path is also in the storyboard's `music.script`.

## Making and selling a pack

1. Build the styles in pages first, like any trailerkit page, then move the look into
   `.tk-style-<name>` rules and the defaults into `defineStyle`. Check each sample with
   `trailerkit snap` at several moments and look at every still.
2. For presets, check the score each one makes: open a page with the score, write its `music` stem,
   and read it back with `trailerkit music <stem.wav> --duration <s>` (tempo, key, sections and
   drop) and its loudness.
3. Write `pack.json`, zip the folder, and test `trailerkit pack add` into an empty
   `TRAILERKIT_PACKS`, then `init` into an empty project and snap the sample from there.
4. Selling it: create the product in your store with a license-key benefit (on Polar, one benefit
   per pack, also attached to any bundle), put the store (Polar: organization) id and the product
   (Polar: benefit) ids in `licensing`, and send the buyer the zip and the key. trailerkit has no store of
   its own and takes no cut.
