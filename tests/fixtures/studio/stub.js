// A stand-in for runtime/trailerkit.js: just enough Trailerkit for the renderer's edit injection
// (a pack style and band register on it before create()). It applies no edit itself.
window.Trailerkit = {
  styles: {}, bandNames: [],
  defineStyle(name, def) { this.styles[name] = def || {}; return name; },
  defineBand(name) { this.bandNames.push(name); return name; },
  bands() { return this.bandNames.slice(); },
  create(opts) {
    window.__created = { style: opts.style, styleDefined: !!this.styles[opts.style], bands: this.bands(), score: window.__trailerkitScore || null };
    return window.__created;
  },
};
