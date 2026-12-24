// Boot, shared state and navigation.

import * as storage from './storage.js';
import { state, reload, subscribe } from './store.js';
import { emptyState } from './ui.js';
import { topicKey } from './model.js';
import { openEditor, hasNewDraft } from './editor.js';
import { drawLibrary } from './library.js';
import { drawTopics, drawTopic } from './topics.js';
import { drawReading } from './reading.js';
import { openBackup } from './backup.js';

const views = {};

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

function render() {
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

  showDraftMark();

  if (location.hash !== lastHash) window.scrollTo(0, 0);
  lastHash = location.hash;
}

// A dot on the + button says there is an unfinished note.
function showDraftMark() {
  const button = document.getElementById('add-button');
  const draft = hasNewDraft();
  button.classList.toggle('has-draft', draft);
  button.setAttribute('aria-label', draft ? 'Add a note (unsaved draft)' : 'Add a note');
}

function addNote() {
  const { name, param } = route();
  const topic = name === 'topic'
    ? state.entries.find((e) => topicKey(e.topic) === param)?.topic.trim()
    : '';
  openEditor({ topic: topic ?? '', onClose: showDraftMark });
}

views.library = drawLibrary;
views.topics = drawTopics;
views.topic = drawTopic;
views.reading = drawReading;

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
  subscribe(render);
  document.getElementById('add-button').addEventListener('click', addNote);
  document.getElementById('menu-button').addEventListener('click', () => openBackup(render));
  window.addEventListener('hashchange', render);
  // Pick up changes made in another tab while this one was away.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    await reload();
    if (!document.querySelector('dialog[open]')) render();
  });
  render();

  // Needs https or localhost; without it the app still works while online.
  navigator.serviceWorker?.register('sw.js').catch((error) => console.warn('Offline support unavailable', error));
}

start();
