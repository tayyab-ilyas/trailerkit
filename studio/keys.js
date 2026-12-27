// Keyboard shortcuts: one table drives the handler and the sheet (?).
import { MOD, isMac } from './state.js';
import { h, modal } from './ui.js';
import { icon } from './icons.js';

export const SHORTCUTS = [
  ['Playback', [
    ['Play / pause', ['Space']], ['Shuttle back, faster on repeat', ['J']], ['Stop', ['K']], ['Shuttle forward, faster on repeat', ['L']],
    ['Previous / next frame', ['←', '→']], ['Back / forward 1 second', ['⇧ ←', '⇧ →']], ['Start / end', ['Home', 'End']],
    ['Set loop in / out', ['I', 'O']], ['Loop on / off', ['⇧ L']], ['Clear loop', ['Alt X']],
  ]],
  ['Editing', [
    ['Split at the playhead', ['S']], ['Ripple delete', ['Del']], ['Duplicate the clip', [`${MOD} D`]],
    ['Reorder a clip', ['drag']], ['Trim a clip', ['drag an edge']], ['Retime while trimming', ['Alt drag']],
    ['Change the speed of the selected clip', ['drag its dial']], ['Snap off while dragging', ['⇧ drag']], ['Snapping on / off', ['N']], ['Pin a note at the playhead', ['M']],
    ['Select previous / next clip', ['Alt ←', 'Alt →']], ['Select more clips', ['⇧ click', `${MOD} click`]], ['Box-select from empty Scenes space', ['drag']],
    ['Move the selected clips together', ['drag one']], ['Select all clips', [`${MOD} A`]], ['Deselect, cancel a drag', ['Esc']],
    ['Undo', [`${MOD} Z`]], ['Redo', [isMac ? '⇧ ⌘ Z' : 'Ctrl Y']],
  ]],
  ['Reviewing a suggestion', [
    ['Before / after', ['B']], ['Accept', ['Enter']], ['Leave the review', ['Esc']],
    ['Previous / next change', ['↑', '↓']], ['Pick a variant', ['1–9']],
  ]],
  ['View', [
    ['Zoom in / out', ['+', '−']], ['Zoom to fit', ['\\']], ['Zoom to a clip', ['double-click']], ['Zoom at the pointer', [`${MOD} scroll`]],
    ['Safe area / thirds', ['G', '⇧ G']], ['Render', [`${MOD} E`]], ['This sheet', ['?']],
  ]],
];

/** Handle a keydown for the editor. `a` holds the actions. Returns true when it used the key. */
export function handleKey(e, a) {
  const t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  const mod = e.metaKey || e.ctrlKey, k = e.key;
  if (typing) return false;
  if (e.defaultPrevented) return false;
  const go = (fn) => { e.preventDefault(); fn(); return true; };
  if (mod && (k === 'z' || k === 'Z')) return go(() => (e.shiftKey ? a.redo() : a.undo()));
  if (mod && (k === 'y' || k === 'Y')) return go(a.redo);
  if (mod && (k === 'd' || k === 'D')) return go(a.duplicate);
  if (mod && (k === 'e' || k === 'E')) return go(a.render);
  if (mod && (k === 'a' || k === 'A')) return go(a.selectAll);
  if (mod && (k === '=' || k === '+')) return go(() => a.zoom(1.5));
  if (mod && k === '-') return go(() => a.zoom(1 / 1.5));
  if (mod || (e.altKey && !['ArrowLeft', 'ArrowRight', 'x', 'X', '≈'].includes(k) && e.code !== 'KeyX')) return false;
  switch (k) {
    case ' ': return go(a.toggle);
    case 'k': case 'K': return go(a.stop);
    case 'j': case 'J': return go(() => a.shuttle(-1));
    case 'l': return go(() => a.shuttle(1));
    case 'L': return go(a.toggleLoop);
    case 'ArrowLeft': return go(() => (e.altKey ? a.selectStep(-1) : a.step(e.shiftKey ? -1 : -1 / 30)));
    case 'ArrowRight': return go(() => (e.altKey ? a.selectStep(1) : a.step(e.shiftKey ? 1 : 1 / 30)));
    case 'Home': return go(a.home);
    case 'End': return go(a.end);
    case 'i': case 'I': return go(a.markIn);
    case 'o': case 'O': return go(a.markOut);
    case 's': case 'S': return go(a.split);
    case 'Delete': case 'Backspace': return go(a.remove);
    case 'Escape': return go(a.escape);
    case '+': case '=': return go(() => a.zoom(1.5));
    case '-': case '_': return go(() => a.zoom(1 / 1.5));
    case '\\': return go(a.fit);
    case 'n': case 'N': return go(a.toggleSnap);
    case 'm': case 'M': return go(a.note);
    case 'g': return go(() => a.overlay('safe'));
    case 'G': return go(() => a.overlay('thirds'));
    case '?': return go(a.shortcuts);
  }
  if (e.altKey && (e.code === 'KeyX')) return go(a.clearLoop);
  return false;
}

export function shortcutSheet() {
  const keys = (list) => list.map((k) => h('kbd', k));
  const body = h('div.keys', ...SHORTCUTS.flatMap(([group, rows]) => [h('h4', group), ...rows.map(([label, ks]) => h('div.key-row', h('span', label), h('span', keys(ks))))]));
  const m = modal(h('div', h('div.modal-h', h('h2', 'Keyboard shortcuts'), h('button.icon-btn', { type: 'button', 'aria-label': 'Close', autofocus: true, html: icon('close'), onclick: () => m.close() })), body), { label: 'Keyboard shortcuts', cls: 'keys-sheet' });
  return m;
}
