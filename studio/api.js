// The server's API (CONTRACT.md §4). Every call throws an ApiError with the server's message.
export class ApiError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}
/** What the UI says when the server is gone (status 0). */
export const OFFLINE = 'Can\u2019t reach the studio server. Is it still running?';

async function call(method, path, body, { timeout = 15000 } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  let res;
  try {
    const send = method === 'POST' || method === 'PUT';
    res = await fetch(path, { method, headers: send ? { 'content-type': 'application/json' } : {}, body: send ? JSON.stringify(body ?? {}) : undefined, signal: ctl.signal, cache: 'no-store' });
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'The studio server did not answer in time. Is it still running?' : OFFLINE, 0, null);
  } finally { clearTimeout(timer); }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text.slice(0, 300) }; }
  if (!res.ok) throw new ApiError(data?.error || `The studio server answered ${res.status} to ${method} ${path.split('?')[0]}`, res.status, data);
  return data;
}

const listOf = (r) => (Array.isArray(r) ? r : Array.isArray(r?.proposals) ? r.proposals : r?.id ? [r] : r?.proposal ? [r.proposal] : []);

export const api = {
  project: () => call('GET', '/api/project'),
  native: (native) => call('POST', '/api/native', native),
  putEdit: (edit, revision) => call('PUT', '/api/edit', { edit, revision }),
  undo: () => call('POST', '/api/undo'),
  redo: () => call('POST', '/api/redo'),
  render: (o) => call('POST', '/api/render', o),
  cancelRender: (id) => call('DELETE', `/api/render/${encodeURIComponent(id)}`),
  exportRender: (id, presets) => call('POST', `/api/render/${encodeURIComponent(id)}/export`, { presets }),
  renders: () => call('GET', '/api/renders'),
  thumbs: (every = 0.5, w = 320, size = null) => call('GET', `/api/thumbs?every=${every}&w=${w}${size ? `&size=${encodeURIComponent(size)}` : ''}`, null, { timeout: 30000 }),
  /**
   * A cached stem: { bytes } (WAV, an ArrayBuffer), { none: true } when the page has no such sound, or
   * null when the server has nothing for the key. `wait` (seconds) waits for a bake of the key under way.
   */
  async stem(name, key, { wait = 0 } = {}) {
    try {
      const res = await fetch(`/api/stems/${name}?key=${key}${wait ? `&wait=${wait}` : ''}`, { cache: 'no-store' });
      if (res.status === 204) return res.headers.get('x-trailerkit-stem') === 'none' ? { none: true } : null;
      if (res.status !== 200) return null;
      const buf = await res.arrayBuffer();
      return buf.byteLength ? { bytes: buf } : null;
    } catch { return null; }
  },
  /** Ask the server to bake an edit's stems in its own tab (202 { id, state, est }), or null when it can't. */
  async bake(o) {
    try { const res = await fetch('/api/stems/bake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) }); return res.ok ? res.json() : null; } catch { return null; }
  },
  /** Keeps a stem the page made (WAV bytes) for the next load. Best effort. */
  async putStem(name, key, bytes) {
    try { const res = await fetch(`/api/stems/${name}?key=${key}`, { method: 'PUT', headers: { 'content-type': 'audio/wav' }, body: bytes }); return res.ok; } catch { return false; }
  },
  ask: (o) => call('POST', '/api/ask', o),
  requests: () => call('GET', '/api/requests'),
  dismissRequest: (id) => call('DELETE', `/api/requests/${encodeURIComponent(id)}`),
  edit: () => call('GET', '/api/edit'),
  // the agent runner (agent.js)
  agents: (refresh) => call('GET', `/api/agents${refresh ? '?refresh=1' : ''}`, null, { timeout: 30000 }),
  putSettings: (o) => call('PUT', '/api/settings', o, { timeout: 30000 }),
  runRequest: (id, agent) => call('POST', `/api/requests/${encodeURIComponent(id)}/run`, agent ? { agent } : {}),
  cancelRequest: (id) => call('POST', `/api/requests/${encodeURIComponent(id)}/cancel`),
  // the agent's proposals (AGENTIC.md §3); lists come as an array or as { proposals }
  proposals: () => call('GET', '/api/proposals').then(listOf),
  propose: (o) => call('POST', '/api/proposals', o).then(listOf),
  /** Accept: { ops?: [indexes] }, or { edit, revision } for an edit the UI re-reviewed against the current one. */
  accept: (id, o = {}) => call('POST', `/api/proposals/${encodeURIComponent(id)}/accept`, o),
  reject: (id) => call('POST', `/api/proposals/${encodeURIComponent(id)}/reject`),
  deleteProposal: (id) => call('DELETE', `/api/proposals/${encodeURIComponent(id)}`),
  // not in the contract: the UI copies the path when the server has no /api/reveal
  reveal: (o) => call('POST', '/api/reveal', o, { timeout: 5000 }),
};

/**
 * The server's events, with reconnects. `handlers` maps event names (page, edit, render, thumbs,
 * request) to functions; `onState(online)` hears when the connection drops and comes back.
 */
export function events(handlers, onState) {
  let es = null, online = null, retry = null, wasDown = false;
  const set = (v) => { if (v !== online) { online = v; onState?.(v, wasDown); if (!v) wasDown = true; } };
  const open = () => {
    es = new EventSource('/api/events');
    es.onopen = () => set(true);
    es.onerror = () => {
      // EventSource retries by itself while CONNECTING; when it gives up (CLOSED) we start again
      set(false);
      if (es.readyState === EventSource.CLOSED) { clearTimeout(retry); retry = setTimeout(open, 2000); }
    };
    for (const [name, fn] of Object.entries(handlers)) es.addEventListener(name, (e) => { let d = null; try { d = JSON.parse(e.data); } catch {} fn(d); });
  };
  open();
  return { close: () => { clearTimeout(retry); es?.close(); } };
}
