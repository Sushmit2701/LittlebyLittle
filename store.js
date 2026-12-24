// The notes held in memory, and the one way to change them.

import * as storage from './storage.js';

export const state = {
  entries: [],
  reading: [],
};

let onChange = () => {};
export function subscribe(listener) {
  onChange = listener;
}

export async function reload() {
  const records = await storage.loadAll();
  state.entries = records.filter((r) => r.kind === 'entry');
  state.reading = records.filter((r) => r.kind === 'reading');
}

// Every change goes through here: write, re-read, redraw.
export async function commit(changes) {
  await storage.batch(changes);
  await reload();
  onChange();
}
