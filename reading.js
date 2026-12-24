// The reading list: my own items, plus "find a source" items from AI notes.

import { state, commit } from './store.js';
import { el, emptyState, twoTapButton, toast } from './ui.js';
import { openEditor } from './editor.js';
import { buildReading, setDone, groupByTopic, newestFirst, formatDate } from './model.js';

// Kept here so a redraw never wipes a half-typed item.
const pending = { text: '', topic: '' };

async function change(changes) {
  try {
    await commit(changes);
    return true;
  } catch (error) {
    console.error(error);
    toast('Could not save. Try again.');
    return false;
  }
}

export function readingRow(item) {
  const note = state.entries.find((e) => e.id === item.linkedEntryId);
  const boxId = `read-${item.id}`;
  const box = el('input', {
    type: 'checkbox',
    id: boxId,
    onchange: async () => {
      if (!(await change({ put: [setDone(item, box.checked)] }))) box.checked = item.done;
      document.getElementById(boxId)?.focus({ preventScroll: true });
    },
  });
  box.checked = item.done;

  const meta = [item.topic, item.done && item.doneAt ? `Read ${formatDate(item.doneAt)}` : `Added ${formatDate(item.createdAt)}`]
    .filter(Boolean).join(' · ');

  return el('li', { class: `reading-row ${item.done ? 'done' : ''}` },
    el('label', { class: 'reading-main' },
      box,
      el('span', {}, el('span', { class: 'reading-text' }, item.text), el('span', { class: 'reading-meta' }, meta))),
    el('div', { class: 'reading-actions' },
      note && el('button', { type: 'button', onclick: () => openEditor({ entry: note }) }, 'Open note'),
      twoTapButton('Remove', 'Tap again to remove', () => change({ remove: [item.id] }))));
}

export function drawReading(view) {
  const text = el('input', {
    type: 'text', id: 'reading-text', placeholder: 'Something to read', 'aria-label': 'Something to read',
    autocomplete: 'off', enterkeyhint: 'done',
    oninput: () => { pending.text = text.value; },
  });
  const topic = el('input', {
    type: 'text', placeholder: 'Topic (optional)', 'aria-label': 'Topic', list: 'reading-topics',
    autocomplete: 'off', enterkeyhint: 'done',
    oninput: () => { pending.topic = topic.value; },
  });
  text.value = pending.text;
  topic.value = pending.topic;

  const form = el('form', {
    class: 'reading-form',
    onsubmit: async (event) => {
      event.preventDefault();
      if (!text.value.trim()) return text.focus();
      const item = buildReading({ text: text.value, topic: topic.value });
      const kept = { ...pending };
      pending.text = '';
      pending.topic = '';
      if (!(await change({ put: [item] }))) Object.assign(pending, kept);
    },
  },
    text,
    topic,
    el('datalist', { id: 'reading-topics' },
      groupByTopic(state.entries).filter((g) => g.key).map((g) => el('option', { value: g.name }))),
    el('button', { type: 'submit' }, 'Add to reading list'));

  const open = state.reading.filter((i) => !i.done).sort(newestFirst);
  const done = state.reading.filter((i) => i.done).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));

  view.append(
    el('h2', { class: 'screen-title' }, 'Reading'),
    form,
    open.length
      ? el('ul', { class: 'rows' }, open.map(readingRow))
      : emptyState('Nothing waiting', 'Add something above, or save an AI suggestion to get a “find a source” item.'),
  );
  if (done.length) {
    view.append(el('h3', { class: 'section-title' }, 'Read'), el('ul', { class: 'rows' }, done.map(readingRow)));
  }
}
