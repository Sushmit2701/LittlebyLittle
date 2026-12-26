// All data lives in this one localStorage entry. No server, no account.

const KEY = 'dailyChunker.v1';

export function defaultState() {
  return {
    version: 1,
    settings: {
      aiKey: '',
      theme: 'auto',
      calMax: 1800, // "stayed under?" for calories
      gymTarget: 3, // sessions a week (3–4)
    },
    tasks: [],
    habits: [],
    jobs: [], // quick things for a day: { id, text, date, done, doneOn, at?, minutes?, where? }
    days: {}, // 'YYYY-MM-DD' → { gym, cal, busy }
    body: {}, // 'YYYY-MM-DD' → { kg, fat }
    garmin: {}, // 'YYYY-MM-DD' → sleep, heart rate, HRV, workouts (written by the Garmin pull; read-only here)
    lastPlanned: null,
    notice: null,
  };
}

export const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

export function load() {
  const base = defaultState();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    return {
      ...base,
      ...saved,
      settings: { ...base.settings, ...saved.settings },
    };
  } catch {
    return base;
  }
}

const listeners = [];
/** Called after every save (sync uses this to notice changes). */
export const onSave = (fn) => listeners.push(fn);

export function save(state) {
  let ok = true;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    ok = false;
  }
  for (const fn of listeners) { try { fn(); } catch { /* a listener must never break saving */ } }
  return ok;
}
