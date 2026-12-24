// Boot, shared state and navigation.

import * as storage from './storage.js';
import { el, emptyState } from './ui.js';

export const state = {
  entries: [],
  reading: [],
};

const views = {};

async function reload() {
  const records = await storage.loadAll();
  state.entries = records.filter((r) => r.kind === 'entry');
  state.reading = records.filter((r) => r.kind === 'reading');
}

// Every change goes through here: write, re-read, redraw.
export async function commit(changes) {
  await storage.batch(changes);
  await reload();
  render();
}

function route() {
  const [, name = 'library', param = ''] = location.hash.split('/');
  let decoded = '';
  try {
    decoded = decodeURIComponent(param);
  } catch {
    // A malformed address shows the plain view.
  }
  return { name, param: decoded };
}

let lastHash = null;

export function render() {
  const { name, param } = route();
  const view = document.getElementById('view');
  const draw = views[name] ?? views.library;
  view.replaceChildren();
  draw(view, param);

  const tab = name === 'topic' ? 'topics' : views[name] ? name : 'library';
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.dataset.tab === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  const open = state.reading.filter((item) => !item.done).length;
  const count = document.getElementById('reading-count');
  count.hidden = open === 0;
  count.textContent = String(open);

  if (location.hash !== lastHash) window.scrollTo(0, 0);
  lastHash = location.hash;
}

views.library = (view) => view.append(emptyState('Library', 'Your notes will appear here.'));
views.topics = (view) => view.append(emptyState('Topics', 'Topics will appear here.'));
views.reading = (view) => view.append(emptyState('Reading', 'Your reading list will appear here.'));

async function start() {
  const { available } = await storage.open();
  if (!available) {
    const warning = document.getElementById('storage-warning');
    warning.hidden = false;
    warning.textContent = 'This browser is not letting Callus save (private browsing?). Anything you add will be lost when you close this page.';
  }
  try {
    await reload();
  } catch (error) {
    console.error(error);
    document.getElementById('view').replaceChildren(
      emptyState('Could not read your notes', 'Close Callus completely and open it again. Nothing has been changed.'),
    );
    return;
  }
  window.addEventListener('hashchange', render);
  // Pick up changes made in another tab while this one was away.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    await reload();
    if (!document.querySelector('dialog[open]')) render();
  });
  render();
}

start();
