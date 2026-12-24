// The home screen: search, filter chips and cards, newest first.

import { state } from './store.js';
import { el, emptyState } from './ui.js';
import { noteCard } from './cards.js';
import { backupDue, backupBanner } from './backup.js';
import { SOURCES, matchesFilter, matchesSearch, newestFirst } from './model.js';

// Remembered while the app is open, so switching tabs keeps your place.
let query = '';
let filter = 'all';
let chipScroll = 0;

export function drawLibrary(view) {
  const list = el('div', { class: 'list' });
  const status = el('p', { class: 'sr-only', role: 'status' });

  function drawList() {
    const found = state.entries
      .filter((e) => matchesFilter(e, filter) && matchesSearch(e, query))
      .sort(newestFirst);
    list.replaceChildren(...found.map((e) => noteCard(e)));
    status.textContent = query ? `${found.length} ${found.length === 1 ? 'note' : 'notes'} found` : '';

    if (found.length) return;
    if (!state.entries.length) {
      list.append(emptyState('Nothing laid down yet', 'Tap + and write the first thing you learned today.'));
    } else if (query) {
      list.append(emptyState('No matches', 'Try fewer words, or another filter.'));
    } else if (filter === 'needs') {
      list.append(emptyState('All sourced', 'No notes are waiting for a source.'));
    } else {
      list.append(emptyState('None yet', `No notes from “${SOURCES[filter].label}” so far.`));
    }
  }

  const search = el('input', {
    type: 'search', placeholder: 'Search notes', 'aria-label': 'Search text, topic and source',
    autocomplete: 'off', enterkeyhint: 'search',
    oninput: (event) => {
      query = event.target.value;
      drawList();
    },
  });
  search.value = query;

  const needs = state.entries.filter((e) => e.needsSource).length;
  const options = [
    ['all', 'All'],
    ...Object.entries(SOURCES).map(([key, info]) => [key, info.label]),
    ['needs', `Needs source (${needs})`],
  ];
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by source' },
    options.map(([key, label]) => el('button', {
      type: 'button',
      class: `chip ${SOURCES[key] ? `source-${key}` : ''}`,
      'data-filter': key,
      'aria-pressed': String(key === filter),
      onclick: () => {
        filter = key;
        for (const chip of chips.children) chip.setAttribute('aria-pressed', String(chip.dataset.filter === key));
        drawList();
      },
    }, label)));
  chips.addEventListener('scroll', () => {
    chipScroll = chips.scrollLeft;
  });

  // The whole screen is redrawn after a backup, so the banner can go.
  const redraw = () => {
    view.replaceChildren();
    drawLibrary(view);
  };
  if (backupDue()) view.append(backupBanner(redraw));
  view.append(search, chips, status, list);
  chips.scrollLeft = chipScroll;
  drawList();
}
