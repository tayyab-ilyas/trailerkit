# Page contract

A launchreel video is a single HTML page. The renderer opens it with `?render=1`, waits for it to be ready, then seeks it frame by frame and screenshots each frame. Anything the page draws at time `t` ends up in the video, so the page must be fully deterministic in `t`.

The page sets `window.launchreel`:

| Field | Type | Meaning |
| --- | --- | --- |
| `W`, `H` | number | Frame size in px, e.g. `1920×1080` or `1080×1920`. |
| `DURATION` | number | Length in seconds. |
| `seek(t)` | function | Puts every element in its state at time `t` (seconds). Must not depend on wall-clock time or earlier seeks. |
| `ready` | boolean | Set to `true` once fonts are loaded and `seek` works. |
| `audioReady` | boolean (optional) | Set to `false` while audio is being built and `true` when done. Leave it out if the video is silent. |
| `audioWav()` | function (optional) | Returns the whole soundtrack as a base64 WAV, or `null`. |

With `?render=1` the page must not autoplay or show controls. Without it, the page can play itself in a browser for previews.

See [examples/margin-notes/index.html](../examples/margin-notes/index.html) for a full page (GSAP timeline, Web Audio score).
