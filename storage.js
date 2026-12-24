// All persistence lives here, so the rest of the app never touches
// IndexedDB or localStorage directly.
//
// Notes and reading items are kept in IndexedDB (it can also hold PDFs in
// step 2). Small preferences and the unsaved draft are kept in localStorage,
// because writing there is immediate and survives the app being closed
// mid-sentence.

import { validateBackup, mergeRecords, BACKUP_APP, BACKUP_VERSION } from './model.js';

const DB_NAME = 'callus';
const DB_VERSION = 1;
const STORE = 'records';
const PREFIX = 'callus:'; // github.io shares one origin between all my apps

let db = null;
let memory = null; // fallback when IndexedDB is unavailable

function openDb() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Storage did not open')), 5000);
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const opened = request.result;
      opened.onversionchange = () => opened.close();
      resolve(opened);
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  });
}

function runOnce(mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = work(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result && result.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Storage write was cancelled'));
  });
}

// iOS can drop the database connection while the app is in the background,
// so reopen once and try again.
async function run(mode, work) {
  try {
    return await runOnce(mode, work);
  } catch (error) {
    if (error && error.name === 'QuotaExceededError') throw error;
    db = await openDb();
    return runOnce(mode, work);
  }
}

export async function open() {
  try {
    db = await openDb();
  } catch (error) {
    console.warn('IndexedDB unavailable', error);
    memory = new Map();
    return { available: false };
  }
  // Ask the browser not to evict the data when space runs low.
  try {
    await navigator.storage?.persist?.();
  } catch {
    // Not supported: nothing to do.
  }
  return { available: true };
}

export async function loadAll() {
  if (memory) return [...memory.values()];
  return run('readonly', (store) => store.getAll());
}

// Saves and deletes several records in one transaction, so a note and its
// reading item can never get out of step.
export async function batch({ put = [], remove = [] }) {
  if (memory) {
    put.forEach((record) => memory.set(record.id, record));
    remove.forEach((id) => memory.delete(id));
    return;
  }
  await run('readwrite', (store) => {
    put.forEach((record) => store.put(record));
    remove.forEach((id) => store.delete(id));
  });
}

export const save = (record) => batch({ put: [record] });
export const remove = (id) => batch({ remove: [id] });

export async function exportData() {
  const records = await loadAll();
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    entries: records.filter((r) => r.kind === 'entry'),
    reading: records.filter((r) => r.kind === 'reading'),
  };
}

// Merges a backup by id. Throws if the file is not a Callus backup; in that
// case nothing at all is written.
export async function importData(data) {
  const incoming = validateBackup(data);
  const { put, added, updated, unchanged } = mergeRecords(await loadAll(), incoming);
  await batch({ put });
  return { added, updated, unchanged };
}

const fallbackPrefs = new Map();

export function getPref(key, fallback = null) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw !== null) return JSON.parse(raw);
  } catch {
    // Unreadable: fall through.
  }
  return fallbackPrefs.has(key) ? fallbackPrefs.get(key) : fallback;
}

export function setPref(key, value) {
  fallbackPrefs.set(key, value);
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Kept in memory for this session only.
  }
}

export function removePref(key) {
  fallbackPrefs.delete(key);
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Nothing stored.
  }
}
