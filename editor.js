// The add / edit sheet.

import * as storage from './storage.js';
import { state, commit } from './store.js';
import { el, openSheet, toast, twoTapButton } from './ui.js';
import {
  SOURCES, isCitable, buildEntry, buildReading, setDone, findSourceText,
  groupByTopic, newestFirst, localDay, onDay,
} from './model.js';

const draftKey = (entry) => (entry ? `draft:${entry.id}` : 'draft:new');

export const hasNewDraft = () => Boolean(storage.getPref(draftKey(null)));

// Only experience and teaching notes are pre-filled: a book or paper carried
// over from last time would be a wrong citation waiting to happen.
function prefill(source) {
  const last = storage.getPref('lastDetail', {});
  if (source === 'experience') return last.experience ?? '';
  if (source === 'teaching') return last.teaching ?? last.experience ?? '';
  return '';
}

function earlierDetails(source) {
  const seen = new Set();
  for (const entry of [...state.entries].sort(newestFirst)) {
    if (entry.source === source && entry.detail) seen.add(entry.detail);
  }
  return [...seen].slice(0, 30);
}

const linkedTo = (id) => state.reading.filter((item) => item.linkedEntryId === id);

// entry: the note to edit, or null for a new one.
// topic: pre-filled for "Add to this topic".
export function openEditor({ entry = null, topic = '', onClose = () => {} } = {}) {
  const key = draftKey(entry);
  const today = localDay();
  const original = {
    text: entry?.text ?? '',
    topic: entry?.topic ?? topic,
    source: entry?.source ?? 'experience',
    detail: entry ? entry.detail : prefill('experience'),
    day: entry ? localDay(new Date(entry.createdAt)) : today,
    findSource: true,
  };

  // A draft left over from before an edit that has since changed is stale.
  let draft = storage.getPref(key);
  if (draft && entry && draft.base !== entry.updatedAt) draft = null;
  const start = draft ? { ...original, ...draft.fields } : original;
  if (!start.topic) start.topic = topic;

  const detailBySource = { [start.source]: start.detail };
  let source = start.source;
  let dayChanged = Boolean(draft?.fields.day);
  let busy = false;

  const { dialog, close } = openSheet('editor', onClose);

  const textarea = el('textarea', {
    id: 'note-text', rows: '5', placeholder: 'What did you learn?',
    'aria-label': 'Note', 'aria-describedby': 'privacy-note',
  });
  textarea.value = start.text;
  const textError = el('p', { class: 'field-error', role: 'alert', hidden: true }, 'Write something first.');

  const radios = Object.entries(SOURCES).map(([value, info]) => {
    const input = el('input', { type: 'radio', name: 'source', value, id: `source-${value}` });
    input.checked = value === source;
    return el('label', { class: `choice source-${value}` }, input, el('span', {}, info.label));
  });

  const detailLabel = el('label', { for: 'note-detail' });
  const detailInput = el('input', { type: 'text', id: 'note-detail', list: 'detail-options', autocomplete: 'off', enterkeyhint: 'done' });
  const detailOptions = el('datalist', { id: 'detail-options' });
  const detailError = el('p', { class: 'field-error', role: 'alert', id: 'detail-error', hidden: true },
    'Say where it is from, so you can check it later.');
  const detailField = el('div', { class: 'field' }, detailLabel, detailInput, detailOptions, detailError);

  const topicInput = el('input', { type: 'text', id: 'note-topic', list: 'topic-options', autocomplete: 'off', enterkeyhint: 'done', placeholder: 'e.g. Distal radius (optional)' });
  topicInput.value = start.topic;
  const topicOptions = el('datalist', { id: 'topic-options' },
    groupByTopic(state.entries).filter((g) => g.key).map((g) => el('option', { value: g.name })));

  const dateInput = el('input', { type: 'date', id: 'note-date', max: today });
  dateInput.value = start.day;

  const findBox = el('input', { type: 'checkbox', id: 'find-source' });
  findBox.checked = start.findSource;
  const findRow = el('label', { class: 'tick' }, findBox, el('span', {}, 'Add a “find a source” item to my reading list'));

  const offersFindItem = () => source === 'ai' && !entry?.needsSource
    && !(entry && linkedTo(entry.id).some((item) => !item.done));

  function showSource() {
    const info = SOURCES[source];
    detailField.hidden = !info.detailLabel;
    detailLabel.textContent = info.detailLabel ?? '';
    detailInput.placeholder = info.placeholder;
    detailInput.value = detailBySource[source] ?? prefill(source);
    detailInput.removeAttribute('aria-invalid');
    detailError.hidden = true;
    detailOptions.replaceChildren(...earlierDetails(source).map((value) => el('option', { value })));
    findRow.hidden = !offersFindItem();
  }

  const fields = () => ({
    text: textarea.value,
    topic: topicInput.value,
    source,
    detail: SOURCES[source].detailLabel ? detailInput.value : '',
    findSource: findBox.checked,
    ...(dayChanged && dateInput.value ? { day: dateInput.value } : {}),
  });

  // Saved on every keystroke, so an interruption never loses the note.
  function keepDraft() {
    const now = fields();
    const worthKeeping = entry
      ? ['text', 'topic', 'source', 'detail'].some((k) => now[k] !== original[k]) || ('day' in now && now.day !== original.day)
      : now.text.trim() !== '';
    if (worthKeeping) storage.setPref(key, { base: entry?.updatedAt ?? null, fields: now });
    else storage.removePref(key);
  }

  function grow() {
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight + 2}px`;
  }

  const failure = el('p', { class: 'field-error', role: 'alert', hidden: true },
    'Could not save. Your text is still here; try again, or copy it somewhere safe.');

  async function save() {
    if (busy) return;
    const now = fields();
    textError.hidden = now.text.trim() !== '';
    const missingDetail = isCitable(source) && !now.detail.trim();
    detailError.hidden = !missingDetail;
    if (missingDetail) {
      detailInput.setAttribute('aria-invalid', 'true');
      detailInput.setAttribute('aria-describedby', 'detail-error');
    }
    if (!textError.hidden) return textarea.focus();
    if (missingDetail) return detailInput.focus();

    // An unchanged date is left to buildEntry, which stamps the moment of saving.
    const picked = dayChanged && dateInput.value && dateInput.value !== original.day;
    const record = buildEntry(
      { ...now, createdAt: picked ? onDay(dateInput.value, entry ? new Date(entry.createdAt) : new Date()) : undefined },
      entry,
    );

    const put = [record];
    const sourced = entry?.needsSource && !record.needsSource;
    if (entry) {
      for (const item of linkedTo(entry.id)) {
        const synced = { ...item, topic: record.topic };
        if (!item.done) synced.text = findSourceText(record.text);
        if (sourced && !item.done) put.push(setDone(synced, true));
        else if (synced.topic !== item.topic || synced.text !== item.text) put.push({ ...synced, updatedAt: record.updatedAt });
      }
    }
    const addFindItem = offersFindItem() && findBox.checked;
    if (addFindItem) {
      put.push(buildReading({ text: findSourceText(record.text), topic: record.topic, linkedEntryId: record.id }));
    }

    busy = true;
    failure.hidden = true;
    try {
      await commit({ put });
    } catch (error) {
      console.error(error);
      busy = false;
      failure.hidden = false;
      return;
    }
    if (record.detail) {
      storage.setPref('lastDetail', { ...storage.getPref('lastDetail', {}), [record.source]: record.detail });
    }
    storage.removePref(key);
    close();
    toast(addFindItem ? 'Saved, and added to your reading list' : 'Saved');
  }

  async function destroy() {
    try {
      await commit({ remove: [entry.id, ...linkedTo(entry.id).map((item) => item.id)] });
    } catch (error) {
      console.error(error);
      failure.textContent = 'Could not delete. Try again.';
      failure.hidden = false;
      return;
    }
    storage.removePref(key);
    close();
    toast('Deleted');
  }

  const draftNotice = draft && el('div', { class: 'notice' },
    el('span', {}, 'Unsaved draft restored.'),
    el('button', {
      type: 'button',
      onclick: () => {
        storage.removePref(key);
        close();
        openEditor({ entry, topic, onClose });
      },
    }, 'Discard draft'));

  const foundSource = entry?.needsSource && el('div', { class: 'notice' },
    el('span', {}, 'Found a source for this?'),
    el('button', {
      type: 'button',
      onclick: () => {
        dialog.querySelector('#source-book').click();
        detailInput.focus();
      },
    }, 'I found a source'));

  const form = el('form', {
    novalidate: true,
    onsubmit: (event) => {
      event.preventDefault();
      save();
    },
  },
    // Save sits at the top so the keyboard can never cover it.
    el('div', { class: 'sheet-head' },
      el('button', { type: 'button', onclick: close }, 'Close'),
      el('h2', {}, entry ? 'Edit note' : 'New note'),
      el('button', { type: 'submit', class: 'primary' }, 'Save')),
    el('div', { class: 'sheet-body' },
      failure,
      draftNotice,
      el('div', { class: 'field' },
        textarea,
        textError,
        el('p', { class: 'hint', id: 'privacy-note' },
          'No patient names, numbers, dates of birth or images. Write the learning, not the patient.')),
      foundSource,
      el('fieldset', { class: 'choices' }, el('legend', {}, 'Source'), radios),
      detailField,
      el('div', { class: 'field' }, el('label', { for: 'note-topic' }, 'Topic'), topicInput, topicOptions),
      findRow,
      el('details', { open: dayChanged },
        el('summary', {}, 'Change the date'),
        el('div', { class: 'field' }, el('label', { for: 'note-date' }, 'Date'), dateInput)),
      entry && twoTapButton('Delete note', 'Tap again to delete', destroy, { class: 'delete' })),
  );

  form.addEventListener('input', (event) => {
    if (event.target === textarea) {
      textError.hidden = true;
      grow();
    }
    if (event.target === detailInput) {
      detailBySource[source] = detailInput.value;
      detailError.hidden = true;
      detailInput.removeAttribute('aria-invalid');
    }
    if (event.target === dateInput) dayChanged = true;
    keepDraft();
  });
  form.addEventListener('change', (event) => {
    if (event.target.name === 'source') {
      source = event.target.value;
      showSource();
    }
    if (event.target === dateInput) dayChanged = true;
    keepDraft();
  });

  dialog.append(form);
  dialog.setAttribute('aria-label', entry ? 'Edit note' : 'New note');
  showSource();
  dialog.showModal();
  grow();
  // Must happen inside the tap, or iOS will not open the keyboard.
  if (!entry) {
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }
}
