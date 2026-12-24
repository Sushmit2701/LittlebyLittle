// Plain data rules. No DOM and no storage in this file.

export const SOURCES = {
  experience: {
    label: 'My experience',
    detailLabel: 'Clinic or theatre',
    placeholder: 'e.g. Halton fracture clinic',
  },
  book: {
    label: 'Book / PDF',
    detailLabel: 'Which book or PDF, and where',
    placeholder: 'Title, chapter, page',
  },
  paper: {
    label: 'Paper / guideline',
    detailLabel: 'Which paper or guideline',
    placeholder: 'Author, journal, year',
  },
  teaching: {
    label: 'Consultant teaching',
    detailLabel: 'Who taught me, and where',
    placeholder: 'e.g. Consultant’s name, trauma theatre',
  },
  ai: {
    label: 'AI suggestion',
    detailLabel: null,
    placeholder: '',
  },
};

export const UNSORTED = 'Unsorted, to file';

// Only these count as a real source for an AI suggestion.
export const isCitable = (source) => source === 'book' || source === 'paper';

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Builds the record to save. `previous` is the note being edited, if any.
// The timestamp is taken here, at the moment of saving.
export function buildEntry(fields, previous = null) {
  const now = new Date().toISOString();
  const source = fields.source;
  // An AI suggestion stays flagged until a book or paper is attached, even if
  // it is re-labelled as something else in between.
  const needsSource = source === 'ai' || (Boolean(previous?.needsSource) && !isCitable(source));
  return {
    id: previous?.id ?? newId(),
    kind: 'entry',
    text: fields.text.trim(),
    topic: fields.topic.trim(),
    source,
    detail: source === 'ai' ? '' : fields.detail.trim(),
    needsSource,
    aiOrigin: Boolean(previous?.aiOrigin) || source === 'ai',
    createdAt: fields.createdAt ?? previous?.createdAt ?? now,
    updatedAt: now,
  };
}

export function buildReading({ text, topic = '', linkedEntryId = null }) {
  const now = new Date().toISOString();
  return {
    id: newId(),
    kind: 'reading',
    text: text.trim(),
    topic: topic.trim(),
    linkedEntryId,
    done: false,
    doneAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function setDone(item, done) {
  const now = new Date().toISOString();
  return { ...item, done, doneAt: done ? now : null, updatedAt: now };
}

export function findSourceText(noteText) {
  const firstLine = noteText.trim().split('\n')[0];
  const short = firstLine.length > 80 ? `${firstLine.slice(0, 79).trimEnd()}…` : firstLine;
  return `Find a source: ${short}`;
}

export const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);

export const topicKey = (topic) => (topic || '').trim().toLowerCase();

// Groups notes by topic, ignoring case and surrounding spaces. "Unsorted"
// comes first, then A to Z. The newest note's spelling names the topic.
export function groupByTopic(entries) {
  const groups = new Map();
  for (const entry of [...entries].sort(newestFirst)) {
    const key = topicKey(entry.topic);
    if (!groups.has(key)) {
      groups.set(key, { key, name: key ? entry.topic.trim() : UNSORTED, entries: [] });
    }
    groups.get(key).entries.push(entry);
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.key) return -1;
    if (!b.key) return 1;
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });
}

export function matchesSearch(entry, query) {
  const haystack = `${entry.text}\n${entry.topic}\n${entry.detail}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

export function matchesFilter(entry, filter) {
  if (filter === 'all') return true;
  if (filter === 'needs') return entry.needsSource;
  return entry.source === filter;
}

export function formatDate(iso) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// yyyy-mm-dd in local time, for <input type="date"> and file names.
export function localDay(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Moves a timestamp to another day, keeping the time of day so that notes on
// the same date stay in the order they were written.
export function onDay(day, timeFrom = new Date()) {
  const [year, month, date] = day.split('-').map(Number);
  const result = new Date(timeFrom);
  result.setFullYear(year, month - 1, date);
  return result.toISOString();
}

export function entryAsText(entry) {
  const source = SOURCES[entry.source].label;
  const heading = [formatDate(entry.createdAt), source, entry.detail].filter(Boolean).join(' · ');
  const flags = [];
  if (entry.needsSource) flags.push('(Needs source: not yet checked)');
  else if (entry.aiOrigin) flags.push('(Started as an AI suggestion, now checked against a source)');
  return [heading, ...flags, entry.text].join('\n');
}

export function notesAsText(entries) {
  return groupByTopic(entries)
    .map((group) => `${group.name.toUpperCase()}\n\n${group.entries.map(entryAsText).join('\n\n')}`)
    .join('\n\n\n');
}

// ---- Backup ---------------------------------------------------------------

export const BACKUP_APP = 'callus';
export const BACKUP_VERSION = 1;

const isText = (value) => typeof value === 'string';
const isDate = (value) => isText(value) && !Number.isNaN(Date.parse(value));

function cleanEntry(r) {
  const ok = r && isText(r.id) && r.id && isText(r.text) && isText(r.topic)
    && Object.hasOwn(SOURCES, r.source) && isText(r.detail) && isDate(r.createdAt);
  if (!ok) throw new Error('This backup contains a note that cannot be read.');
  return {
    id: r.id,
    kind: 'entry',
    text: r.text,
    topic: r.topic,
    source: r.source,
    detail: r.detail,
    needsSource: r.source === 'ai' || r.needsSource === true,
    aiOrigin: r.source === 'ai' || r.aiOrigin === true,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(isDate(r.updatedAt) ? r.updatedAt : r.createdAt).toISOString(),
  };
}

function cleanReading(r) {
  const ok = r && isText(r.id) && r.id && isText(r.text) && isDate(r.createdAt);
  if (!ok) throw new Error('This backup contains a reading item that cannot be read.');
  return {
    id: r.id,
    kind: 'reading',
    text: r.text,
    topic: isText(r.topic) ? r.topic : '',
    linkedEntryId: isText(r.linkedEntryId) ? r.linkedEntryId : null,
    done: r.done === true,
    doneAt: isDate(r.doneAt) ? r.doneAt : null,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(isDate(r.updatedAt) ? r.updatedAt : r.createdAt).toISOString(),
  };
}

export function validateBackup(data) {
  if (!data || data.app !== BACKUP_APP || !Array.isArray(data.entries) || !Array.isArray(data.reading)) {
    throw new Error('This is not a Callus backup file.');
  }
  if (data.version !== BACKUP_VERSION) {
    throw new Error('This backup was made by a different version of Callus.');
  }
  return [...data.entries.map(cleanEntry), ...data.reading.map(cleanReading)];
}

// Merge by id: new records are added; where both sides have one, the most
// recently edited wins. Nothing is ever removed.
export function mergeRecords(existing, incoming) {
  const current = new Map(existing.map((r) => [r.id, r]));
  const put = new Map();
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const record of incoming) {
    const mine = current.get(record.id);
    if (!mine) added += 1;
    else if (record.updatedAt > (mine.updatedAt || mine.createdAt)) updated += 1;
    else {
      unchanged += 1;
      continue;
    }
    put.set(record.id, record);
    current.set(record.id, record);
  }
  return { put: [...put.values()], added, updated, unchanged };
}
