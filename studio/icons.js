// The studio's icons: drawn for it on a 16 px grid, 1.5 px strokes, round joins. icon(name) returns
// an inline <svg> string; every one inherits currentColor.
const P = {
  play: '<path d="M5 3.6v8.8a.6.6 0 0 0 .9.5l7-4.4a.6.6 0 0 0 0-1L5.9 3.1a.6.6 0 0 0-.9.5Z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="4" y="3" width="2.6" height="10" rx=".8" fill="currentColor" stroke="none"/><rect x="9.4" y="3" width="2.6" height="10" rx=".8" fill="currentColor" stroke="none"/>',
  stepBack: '<path d="M11.5 4 7 8l4.5 4"/><path d="M4.5 4v8"/>',
  stepFwd: '<path d="M4.5 4 9 8l-4.5 4"/><path d="M11.5 4v8"/>',
  toStart: '<path d="M3.5 3.5v9"/><path d="M12.5 4.2v7.6a.5.5 0 0 1-.8.4L6.6 8.4a.5.5 0 0 1 0-.8l5.1-3.8a.5.5 0 0 1 .8.4Z" fill="currentColor"/>',
  toEnd: '<path d="M12.5 3.5v9"/><path d="M3.5 4.2v7.6a.5.5 0 0 0 .8.4l5.1-3.8a.5.5 0 0 0 0-.8L4.3 3.8a.5.5 0 0 0-.8.4Z" fill="currentColor"/>',
  loop: '<path d="M11 2.8 13 4.8l-2 2"/><path d="M13 4.8H5.5A2.5 2.5 0 0 0 3 7.3v.4"/><path d="M5 13.2 3 11.2l2-2"/><path d="M3 11.2h7.5a2.5 2.5 0 0 0 2.5-2.5v-.4"/>',
  undo: '<path d="M5.5 3.5 2.8 6.2l2.7 2.7"/><path d="M3 6.2h6.4a3.6 3.6 0 0 1 0 7.2H6"/>',
  redo: '<path d="M10.5 3.5l2.7 2.7-2.7 2.7"/><path d="M13 6.2H6.6a3.6 3.6 0 0 0 0 7.2H10"/>',
  render: '<rect x="2.5" y="3.5" width="11" height="9" rx="2"/><path d="m7 6.2 2.6 1.6L7 9.4Z" fill="currentColor"/>',
  stack: '<path d="M8 2.6 13.4 5.4 8 8.2 2.6 5.4Z"/><path d="m2.6 8.2 5.4 2.8 5.4-2.8"/><path d="m2.6 10.8 5.4 2.8 5.4-2.8"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>',
  chevronDown: '<path d="m4.5 6.2 3.5 3.6 3.5-3.6"/>',
  chevronRight: '<path d="m6.2 4.5 3.6 3.5-3.6 3.5"/>',
  check: '<path d="m3.6 8.4 2.8 2.8 6-6.4"/>',
  split: '<path d="M8 2.5v11" stroke-dasharray="1.6 1.8"/><path d="M5.6 5.2 3 8l2.6 2.8"/><path d="M10.4 5.2 13 8l-2.6 2.8"/>',
  trash: '<path d="M3 4.5h10"/><path d="M6.4 4.5V3.2h3.2v1.3"/><path d="m4.3 4.5.6 8.3a1 1 0 0 0 1 .9h4.2a1 1 0 0 0 1-.9l.6-8.3"/><path d="M6.8 7v4M9.2 7v4"/>',
  duplicate: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  magnet: '<path d="M3.5 2.8v5.2a4.5 4.5 0 0 0 9 0V2.8"/><path d="M6.4 2.8v5.2a1.6 1.6 0 0 0 3.2 0V2.8"/><path d="M3.5 5.2h2.9M9.6 5.2h2.9"/>',
  zoomIn: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.3 3.3M5 7h4M7 5v4"/>',
  zoomOut: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.3 3.3M5 7h4"/>',
  fit: '<path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2"/><path d="M5.5 8h5M5.5 8l1.6-1.6M5.5 8l1.6 1.6M10.5 8 8.9 6.4M10.5 8 8.9 9.6"/>',
  safe: '<rect x="2" y="3" width="12" height="10" rx="1.6"/><rect x="4.4" y="5.2" width="7.2" height="5.6" rx=".6" stroke-dasharray="1.4 1.4"/>',
  thirds: '<rect x="2" y="3" width="12" height="10" rx="1.6"/><path d="M6 3v10M10 3v10M2 6.4h12M2 9.6h12" stroke-width="1"/>',
  speaker: '<path d="M2.8 6.2v3.6h2.4L8.6 12.5V3.5L5.2 6.2Z" fill="currentColor" stroke-linejoin="round"/><path d="M10.8 5.8a3 3 0 0 1 0 4.4M12.4 4.2a5.3 5.3 0 0 1 0 7.6"/>',
  speakerOff: '<path d="M2.8 6.2v3.6h2.4L8.6 12.5V3.5L5.2 6.2Z" fill="currentColor" stroke-linejoin="round"/><path d="m10.8 6.2 3.2 3.6M14 6.2l-3.2 3.6"/>',
  solo: '<path d="M3 10.5V8.4a5 5 0 0 1 10 0v2.1"/><rect x="2.5" y="9.5" width="2.8" height="4" rx="1"/><rect x="10.7" y="9.5" width="2.8" height="4" rx="1"/>',
  scenes: '<rect x="2" y="4" width="12" height="8.5" rx="1.6"/><path d="M2 6.8h12M5.6 4l-1.2 2.8M9.2 4 8 6.8M12.8 4l-1.2 2.8"/>',
  camera: '<path d="M2.5 5.8a1.3 1.3 0 0 1 1.3-1.3h1.4l.9-1.4h3.8l.9 1.4h1.4a1.3 1.3 0 0 1 1.3 1.3v5.4a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3Z"/><circle cx="8" cy="8.4" r="2.2"/>',
  text: '<path d="M3.5 4.5V3.2h9v1.3M8 3.2v9.6M6.2 12.8h3.6"/>',
  effects: '<path d="M8 2.2 9.3 6.7 13.8 8 9.3 9.3 8 13.8 6.7 9.3 2.2 8 6.7 6.7Z"/>',
  voice: '<rect x="5.8" y="2.2" width="4.4" height="7.6" rx="2.2"/><path d="M3.6 7.8a4.4 4.4 0 0 0 8.8 0M8 12.2v1.8"/>',
  music: '<path d="M6 12V3.6l7-1.4v8.4"/><circle cx="4.3" cy="12" r="1.8"/><circle cx="11.3" cy="10.6" r="1.8"/>',
  send: '<path d="M8 13V3.4M4 7.2 8 3.2l4 4"/>',
  sparkle: '<path d="M7 2.5 8.1 6 11.5 7 8.1 8.1 7 11.5 5.9 8.1 2.5 7 5.9 6Z"/><path d="M12 10.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5Z" fill="currentColor"/>',
  external: '<path d="M9 2.8h4.2V7M13.2 2.8 7.4 8.6"/><path d="M11.5 9.5v2.7a1 1 0 0 1-1 1H3.8a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1h2.7"/>',
  folder: '<path d="M2.5 4.6a1.1 1.1 0 0 1 1.1-1.1h2.6l1.3 1.4h4.9a1.1 1.1 0 0 1 1.1 1.1v5.4a1.1 1.1 0 0 1-1.1 1.1H3.6a1.1 1.1 0 0 1-1.1-1.1Z"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  warning: '<path d="M7.1 2.9a1 1 0 0 1 1.8 0l5 9.2a1 1 0 0 1-.9 1.5H3a1 1 0 0 1-.9-1.5Z"/><path d="M8 6.4v3"/><circle cx="8" cy="11.4" r=".5" fill="currentColor"/>',
  info: '<circle cx="8" cy="8" r="5.8"/><path d="M8 7.4v3.6"/><circle cx="8" cy="5.2" r=".5" fill="currentColor"/>',
  offline: '<path d="M2.5 6.2a8 8 0 0 1 11 0M4.6 8.6a5 5 0 0 1 6.8 0M6.7 11a2 2 0 0 1 2.6 0"/><path d="m2.5 2.5 11 11"/>',
  keyboard: '<rect x="1.8" y="4" width="12.4" height="8" rx="1.6"/><path d="M4.4 6.6h.01M6.8 6.6h.01M9.2 6.6h.01M11.6 6.6h.01M4.4 9.4h.01M11.6 9.4h.01M6.6 9.4h2.8" stroke-width="1.6"/>',
  refresh: '<path d="M13 3.5v3h-3"/><path d="M12.6 6.4A5 5 0 1 0 13 9"/>',
  spinner: '<path d="M8 2.2a5.8 5.8 0 1 1-5.8 5.8" />',
  dot: '<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none"/>',
  reset: '<path d="M3 3.5v3h3"/><path d="M3.4 6.4A5 5 0 1 1 3 9"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4"/>',
  speed: '<path d="M2.6 11.2a5.6 5.6 0 1 1 10.8 0"/><path d="m8 9.2 2.6-3.2"/><circle cx="8" cy="9.4" r=".9" fill="currentColor"/>',
  film: '<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 2.5v11M10.5 2.5v11M2.5 6h3M2.5 10h3M10.5 6h3M10.5 10h3"/>',
  palette: '<path d="M8 2.4a5.6 5.6 0 0 0 0 11.2c.9 0 1.3-.6 1.3-1.2 0-.9-.8-1.1-.8-1.9 0-.6.5-1 1.1-1h1.6a2.6 2.6 0 0 0 2.6-2.6c0-2.5-2.5-4.5-5.8-4.5Z"/><circle cx="5.2" cy="7.2" r=".8" fill="currentColor"/><circle cx="7.4" cy="5" r=".8" fill="currentColor"/><circle cx="10.4" cy="5.6" r=".8" fill="currentColor"/>',
  wave: '<path d="M2 8h1.2M4.4 5.8v4.4M6.8 3.6v8.8M9.2 5v6M11.6 6.6v2.8M14 8h-.2"/>',
  plus: '<path d="M8 3.2v9.6M3.2 8h9.6"/>',
  minus: '<path d="M3.2 8h9.6"/>',
  grip: '<circle cx="6" cy="4.5" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="4.5" r=".9" fill="currentColor" stroke="none"/><circle cx="6" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="6" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="10" cy="11.5" r=".9" fill="currentColor" stroke="none"/>',
};

export function icon(name, { size = 16, cls = '' } = {}) {
  const body = P[name] || P.dot;
  return `<svg class="ic${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** The trailerkit mark: a rounded square with the play triangle. */
export const logo = (size = 22) => `<svg class="logo-mark" width="${size}" height="${size}" viewBox="0 0 128 128" aria-hidden="true"><rect x="4" y="4" width="120" height="120" rx="30" fill="#1e1e1e" stroke="#3a3a3a" stroke-width="4"/><path d="M50 36 L94 64 L50 92 Z" fill="#ff5a1f" stroke="#ff5a1f" stroke-width="8" stroke-linejoin="round"/></svg>`;

/** A frame-shape glyph for the format switch. */
export const aspect = (w, h) => { const k = 11 / Math.max(w, h), W = w * k, H = h * k; return `<svg class="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="${(8 - W / 2).toFixed(2)}" y="${(8 - H / 2).toFixed(2)}" width="${W.toFixed(2)}" height="${H.toFixed(2)}" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`; };
