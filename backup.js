// Backup, restore, and the reminder to do it.

import * as storage from './storage.js';
import { state, reload } from './store.js';
import { el, openSheet, copyText, toast } from './ui.js';
import { notesAsText, localDay, formatDate } from './model.js';

const REMIND_AFTER_DAYS = 14;
const REMIND_FROM_NOTES = 5;

let dismissed = false; // "Not now" lasts until the app is reopened

export function backupDue() {
  if (dismissed || state.entries.length < REMIND_FROM_NOTES) return false;
  const last = storage.getPref('lastBackup');
  return !last || Date.now() - Date.parse(last) > REMIND_AFTER_DAYS * 24 * 60 * 60 * 1000;
}

export function backupBanner(redraw) {
  const last = storage.getPref('lastBackup');
  return el('div', { class: 'notice banner' },
    el('span', {}, last ? `Last backup: ${formatDate(last)}.` : 'Your notes have never been backed up.'),
    el('span', { class: 'banner-actions' },
      el('button', { type: 'button', class: 'primary', onclick: () => openBackup(redraw) }, 'Back up now'),
      el('button', {
        type: 'button',
        onclick: () => {
          dismissed = true;
          redraw();
        },
      }, 'Not now')));
}

function everythingAsText() {
  const reading = state.reading.map((i) => `[${i.done ? 'x' : ' '}] ${i.text}${i.topic ? ` (${i.topic})` : ''}`);
  return [notesAsText(state.entries), reading.length ? `READING LIST\n\n${reading.join('\n')}` : '']
    .filter(Boolean).join('\n\n\n');
}

function download(file) {
  const url = URL.createObjectURL(file);
  const link = el('a', { href: url, download: file.name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function openBackup(redraw) {
  const { dialog, close } = openSheet('settings', redraw);

  const lastLine = el('p', { class: 'last-backup' });
  const showLast = () => {
    const last = storage.getPref('lastBackup');
    lastLine.textContent = `Last backup: ${last ? formatDate(last) : 'never'}`;
  };
  const result = el('p', { class: 'result', role: 'status' });
  const copyHost = el('div', {});

  // Read the data before the tap: iOS only allows sharing straight from one.
  let prepared = null;
  const prepare = async () => {
    const data = await storage.exportData();
    prepared = new File([JSON.stringify(data, null, 2)], `callus-backup-${localDay()}.json`, { type: 'application/json' });
  };

  function backedUp() {
    storage.setPref('lastBackup', new Date().toISOString());
    showLast();
    result.textContent = `Backup made: ${prepared.name}`;
  }

  async function makeBackup() {
    if (!prepared) return;
    // On a phone the share sheet ("Save to Files") is the reliable route.
    const touch = matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare?.({ files: [prepared] })) {
      try {
        await navigator.share({ files: [prepared] });
        return backedUp();
      } catch (error) {
        if (error.name === 'AbortError') return; // I cancelled it
      }
    }
    download(prepared);
    backedUp();
  }

  const picker = el('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'restore-file' });
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    result.classList.remove('field-error');
    try {
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error('This is not a Callus backup file.');
      }
      const { added, updated, unchanged } = await storage.importData(data);
      await reload();
      await prepare();
      result.textContent = `Restored: ${added} added, ${updated} updated, ${unchanged} already up to date.`;
    } catch (error) {
      console.error(error);
      result.classList.add('field-error');
      result.textContent = `Nothing was restored. ${error.message}`;
    }
  });

  dialog.setAttribute('aria-label', 'Backup');
  dialog.append(
    el('div', { class: 'sheet-head' },
      el('button', { type: 'button', onclick: close }, 'Close'),
      el('h2', {}, 'Backup'),
      el('span', { class: 'head-spacer' })),
    el('div', { class: 'sheet-body' },
      el('p', {}, 'Your notes live only on this device. If it is lost, or the browser data is cleared, they go with it unless you have a backup.'),
      el('p', {}, 'Your phone and your Mac hold separate copies; there is no sync yet. To move notes across, back up on one and restore on the other.'),
      lastLine,
      el('button', { type: 'button', class: 'primary', onclick: makeBackup }, 'Download backup'),
      el('button', { type: 'button', onclick: () => picker.click() }, 'Restore from backup'),
      picker,
      el('button', {
        type: 'button',
        onclick: () => {
          if (!state.entries.length && !state.reading.length) return toast('Nothing to copy yet');
          copyText(everythingAsText(), copyHost);
        },
      }, 'Copy everything as text'),
      result,
      copyHost,
      el('p', { class: 'hint' }, 'Restoring adds to what is here. Where the same note is in both, the most recently edited one is kept. A note you deleted will come back if it is in the backup.')),
  );
  showLast();
  dialog.showModal();
  prepare().catch((error) => {
    console.error(error);
    result.classList.add('field-error');
    result.textContent = 'Could not read your notes for a backup. Close and try again.';
  });
}
