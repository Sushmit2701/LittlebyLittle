// The note card, used by the Library and by topic pages.

import { el } from './ui.js';
import { openEditor } from './editor.js';
import { SOURCES, formatDate } from './model.js';

export function noteCard(entry, { showTopic = true } = {}) {
  const text = el('span', { class: 'card-text clamp' }, entry.text);

  const open = el('button', { type: 'button', class: 'card-open', onclick: () => openEditor({ entry }) },
    el('span', { class: 'card-top' },
      el('span', { class: 'pill' }, SOURCES[entry.source].label),
      el('time', { datetime: entry.createdAt }, formatDate(entry.createdAt))),
    entry.detail && el('span', { class: 'card-detail' }, entry.detail),
    text,
    entry.needsSource && el('span', { class: 'flag' }, 'Needs source'),
    entry.aiOrigin && !entry.needsSource
      && el('span', { class: 'origin' }, 'Started as an AI suggestion, now checked against a source'),
    showTopic && entry.topic && el('span', { class: 'card-topic' }, entry.topic));

  const more = el('button', {
    type: 'button',
    class: 'more',
    hidden: true,
    'aria-expanded': 'false',
    onclick: () => {
      const clamped = text.classList.toggle('clamp');
      more.textContent = clamped ? 'Show more' : 'Show less';
      more.setAttribute('aria-expanded', String(!clamped));
    },
  }, 'Show more');

  // Only offer "Show more" once layout says the text really was cut off.
  requestAnimationFrame(() => {
    more.hidden = text.scrollHeight <= text.clientHeight + 1;
  });

  return el('article', { class: `card source-${entry.source}` }, open, more);
}
