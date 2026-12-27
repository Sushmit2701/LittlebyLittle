// How Daily Chunker's data becomes sync rows, and how two devices' versions are combined.
// Pure functions, so they can be tested without a network.

// Settings that stay on each device (your AI key never leaves the browser it was typed into).
export const LOCAL_SETTINGS = ['aiKey']; // everything else in Settings (theme too) follows you across devices

// Each device places future blocks itself (the same way), so only blocks that are part of the record
// are synced: ticked, pinned (you moved them), or whose time has come. Syncing every automatic
// placement would make each re-fit look like an edit.
const isRecord = (b) => b.done || b.pinned || b.kept || b.untimed;
export function cleanTask(t) {
  const { unplaced, overdue, ...rest } = t;
  if (!t.blocks) return rest; // an old-style task from a device that hasn't updated yet
  return { ...rest, blocks: t.blocks.filter(isRecord) };
}
export function cleanHabit(h) {
  const { missing, ...rest } = h;
  if (!h.placed) return rest;
  return { ...rest, placed: Object.fromEntries(Object.entries(h.placed).filter(([, p]) => p.pinned || p.kept || p.skipped)) };
}

/** The first time a device sees your synced settings: they win over its defaults; keys only it has are kept. */
export const firstSettings = (local, remote) => ({ ...(local || {}), ...remote });

export const syncedSettings = (s) => Object.fromEntries(Object.entries(s).filter(([k]) => !LOCAL_SETTINGS.includes(k)));

/** The whole app state as a map of 'kind:id' → value. */
export function toRows(state) {
  const m = new Map();
  for (const t of state.tasks) m.set('task:' + t.id, cleanTask(t));
  for (const h of state.habits) m.set('habit:' + h.id, cleanHabit(h));
  for (const j of state.jobs || []) m.set('job:' + j.id, j);
  m.set('settings:main', syncedSettings(state.settings));
  for (const [d, v] of Object.entries(state.days || {})) m.set('day:' + d, v);
  for (const [d, v] of Object.entries(state.body || {})) m.set('body:' + d, v);
  for (const [d, v] of Object.entries(state.garmin || {})) m.set('garmin:' + d, v);
  return m;
}

// Fingerprints use sorted keys, because the database stores JSON with its keys in its own order.
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
export function hash(v) {
  if (v === undefined || v === null) return undefined;
  const str = canon(v);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

/**
 * Combine this device's version of a record with the cloud's.
 * - Only one side changed: that side wins.
 * - Both changed: the later change wins, but a block ticked on either device stays ticked,
 *   and a habit's ticked days are added together.
 * `local` / `remote` are undefined when deleted. `localAt` is undefined when this device made no change.
 */
export function mergeRecord(kind, local, remote, localAt, remoteAt) {
  if (!localAt) return remote;
  const localNewer = new Date(localAt) > new Date(remoteAt);
  if (!local || !remote) return localNewer ? local : remote;
  const base = localNewer ? local : remote;
  const other = localNewer ? remote : local;
  if (kind === 'task') {
    // blocks from both devices are kept (by id); a block ticked on either device stays ticked
    if (!base.blocks || !other.blocks) return base;
    const m = new Map(other.blocks.map((b) => [b.id, b]));
    const blocks = base.blocks.map((b) => {
      const o = m.get(b.id);
      m.delete(b.id);
      return o?.done && !b.done ? { ...b, done: true, doneOn: o.doneOn } : b;
    });
    return { ...base, blocks: [...blocks, ...m.values()].sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start) };
  }
  if (kind === 'habit') {
    return {
      ...base,
      log: { ...(other.log || {}), ...(base.log || {}) },
      placed: { ...(other.placed || {}), ...(base.placed || {}) },
      skips: { ...(other.skips || {}), ...(base.skips || {}) },
    };
  }
  if (kind === 'day') {
    // to-dos and pen strokes from both devices are kept; ticks from either side stay ticked
    const byId = (a = [], b = []) => {
      const m = new Map(a.map((x) => [x.id, x]));
      for (const x of b) if (!m.has(x.id)) m.set(x.id, x);
      return [...m.values()];
    };
    const out = { ...other, ...base };
    const todos = byId(base.todos, other.todos).map((t) => ({ ...t, done: t.done || !!other.todos?.find((o) => o.id === t.id)?.done }));
    const ink = byId(base.ink, other.ink);
    if (todos.length) out.todos = todos;
    if (ink.length) out.ink = ink;
    const letGo = byId(base.letGo, other.letGo); // things moved off or dropped on either device
    if (letGo.length) out.letGo = letGo;
    return out;
  }
  if (kind === 'body') return { ...other, ...base };
  if (kind === 'job' && other.done && !base.done) return { ...base, done: true, doneOn: other.doneOn };
  return base;
}

/**
 * Put a record into the app state. Keeps this device's own automatic placements, so the week
 * doesn't jump when something arrives from another device.
 * Returns true if anything changed.
 */
export function applyRecord(state, kind, id, value) {
  if (kind === 'settings') {
    if (!value) return false;
    const before = hash(syncedSettings(state.settings));
    const keep = Object.fromEntries(LOCAL_SETTINGS.map((k) => [k, state.settings[k]]));
    state.settings = { ...state.settings, ...value, ...keep };
    return hash(syncedSettings(state.settings)) !== before;
  }
  if (kind === 'day' || kind === 'body' || kind === 'garmin') {
    const store = kind === 'day' ? (state.days ||= {}) : kind === 'body' ? (state.body ||= {}) : (state.garmin ||= {});
    if (value === undefined) {
      if (!(id in store)) return false;
      delete store[id];
      return true;
    }
    if (hash(store[id]) === hash(value)) return false;
    store[id] = JSON.parse(JSON.stringify(value));
    return true;
  }
  if (kind === 'job') state.jobs ||= [];
  const list = kind === 'task' ? state.tasks : kind === 'habit' ? state.habits : kind === 'job' ? state.jobs : null;
  if (!list) return false;
  const i = list.findIndex((x) => x.id === id);
  if (value === undefined) {
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
  }
  const next = JSON.parse(JSON.stringify(value));
  const clean = kind === 'task' ? cleanTask : kind === 'habit' ? cleanHabit : (x) => x;
  if (i >= 0 && hash(clean(list[i])) === hash(clean(next))) return false;
  // keep this device's own automatic placements; the app re-fits them around what arrived
  if (i >= 0 && kind === 'task' && next.blocks && list[i].blocks) {
    const ids = new Set(next.blocks.map((b) => b.id));
    next.blocks.push(...list[i].blocks.filter((b) => !isRecord(b) && !ids.has(b.id)));
  }
  if (i >= 0 && kind === 'habit' && list[i].placed) {
    for (const [d, p] of Object.entries(list[i].placed)) if (!(p.pinned || p.kept || p.skipped) && !next.placed?.[d]) (next.placed ||= {})[d] = p;
  }
  if (i < 0) list.push(next); else list[i] = next;
  return true;
}
