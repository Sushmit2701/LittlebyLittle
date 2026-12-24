// The list of topics, and one page per topic.

import { state } from './store.js';
import { el, emptyState, copyText } from './ui.js';
import { noteCard } from './cards.js';
import { openEditor } from './editor.js';
import { readingRow } from './reading.js';
import { SOURCES, UNSORTED, groupByTopic, topicKey, notesAsText } from './model.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const sourcesIn = (entries) => Object.keys(SOURCES).filter((key) => entries.some((e) => e.source === key));

export function drawTopics(view) {
  const groups = groupByTopic(state.entries);
  view.append(el('h2', { class: 'screen-title' }, 'Topics'));
  if (!groups.length) {
    view.append(emptyState('No topics yet', 'Give a note a topic and it will be gathered here.'));
    return;
  }
  view.append(el('ul', { class: 'rows' }, groups.map((group) => {
    const present = sourcesIn(group.entries);
    const names = present.map((key) => SOURCES[key].label).join(', ');
    return el('li', {},
      el('a', { href: `#/topic/${encodeURIComponent(group.key)}`, class: 'topic-row' },
        el('span', { class: 'topic-name' }, group.name),
        el('span', { class: 'dots', 'aria-hidden': 'true' },
          present.map((key) => el('span', { class: `dot source-${key}`, title: SOURCES[key].label }))),
        el('span', { class: 'sr-only' }, `Sources: ${names}.`),
        el('span', { class: 'topic-count' }, plural(group.entries.length, 'note'))));
  })));
}

export function drawTopic(view, key) {
  const group = groupByTopic(state.entries).find((g) => g.key === topicKey(key));
  view.append(el('a', { href: '#/topics', class: 'back' }, '‹ All topics'));
  if (!group) {
    view.append(emptyState('Nothing here now', 'These notes have been moved or deleted.'));
    return;
  }

  const copyHost = el('div', {});
  const unread = state.reading.filter((item) => !item.done && topicKey(item.topic) === group.key);
  view.append(...[
    el('h2', { class: 'screen-title' }, group.name),
    el('ul', { class: 'tally' }, sourcesIn(group.entries).map((source) => el('li', { class: `source-${source}` },
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      `${SOURCES[source].label}: ${group.entries.filter((e) => e.source === source).length}`))),
    el('div', { class: 'actions' },
      el('button', {
        type: 'button',
        class: 'primary',
        onclick: () => openEditor({ topic: group.key ? group.name : '' }),
      }, group.name === UNSORTED ? 'Add a note' : 'Add to this topic'),
      el('button', {
        type: 'button',
        onclick: () => copyText(notesAsText(group.entries), copyHost),
      }, 'Copy as text')),
    copyHost,
    unread.length > 0 && el('section', { class: 'to-read' },
      el('h3', { class: 'section-title' }, 'To read'),
      el('ul', { class: 'rows' }, unread.map(readingRow))),
    el('div', { class: 'list' }, group.entries.map((e) => noteCard(e, { showTopic: false }))),
  ].filter(Boolean));
}
