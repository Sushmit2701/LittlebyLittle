# Callus

*Laid down bit by bit, then remodelled.*

My orthopaedic notebook: what I learn in clinic and theatre, and what I read,
in one searchable place, with every note showing where it came from.

Plain HTML, CSS and JavaScript. No accounts, no server, no analytics, no
external fonts or scripts. Works offline.

**No patient identifiers. Ever.** Write the learning, not the patient.

## The code is public; my notes are not

On a free GitHub plan the **code** in this repository, and the site it
publishes, are public. My **notes never are**: they are stored only in the
browser on my own device and are never sent anywhere. Never commit an exported
backup (`.gitignore` blocks `*.json` as a safety net).

## Run it locally

Service workers need http, so don't open `index.html` as a file.

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Deploy to GitHub Pages

1. On GitHub: **Settings → Pages**.
2. **Source:** Deploy from a branch.
3. **Branch:** `main`, folder `/ (root)`. Save.
4. After a minute or two it is at <https://sushmit2701.github.io/LittlebyLittle/>.

**When you change any file**, also change `VERSION` in `sw.js`, or installed
copies will keep the old one. The new version downloads in the background and
shows the next time the app is opened (close it fully, then open it again).

## Install on iPhone

1. Open the address above in **Safari**.
2. Tap **Share → Add to Home Screen → Add**.
3. Open it from the home screen once while you have signal. After that it works
   without.

Add notes from the home screen icon, not from the Safari tab: iOS keeps their
storage separate. If you already added notes in Safari, back up there and
restore in the installed app.

## Backups

Notes live only on the device. Deleting the app, clearing browser data or
losing the phone loses them, so back up.

- **⋯ → Download backup** saves a JSON file. On iPhone it opens the share sheet:
  choose **Save to Files**.
- **⋯ → Restore from backup** checks the file, then merges it by id. New items
  are added; where the same item is in both, the most recently edited is kept.
  Nothing is removed, so a note you deleted comes back if the backup has it.
- **⋯ → Copy everything as text** gives a readable copy, without restoring.
- The Library reminds you once you have 5 notes and have never backed up, or not
  for 14 days.

A backup file is not encrypted. Keep it somewhere private.

**Phone and Mac hold separate copies** until sync exists. To move notes across,
back up on one and restore on the other. A deletion does not travel.

Private browsing is not a place to keep notes: some browsers block storage (the
app warns you), and others accept it and then discard it when the window closes.

## How it fits together

| File | Job |
|---|---|
| `storage.js` | The only code that touches IndexedDB and localStorage |
| `model.js` | Source types, record shapes, grouping, search, merge rules |
| `store.js` | Notes in memory; every change goes through `commit` |
| `app.js` | Start-up and the three tabs |
| `library.js`, `topics.js`, `reading.js` | The screens |
| `editor.js`, `backup.js` | The bottom sheets |
| `cards.js`, `ui.js` | Shared pieces |
| `sw.js`, `manifest.webmanifest` | Offline and home-screen install |

Records:

```
entry:   { id, kind:"entry", text, topic, source, detail, needsSource, aiOrigin, createdAt, updatedAt }
reading: { id, kind:"reading", text, topic, linkedEntryId, done, doneAt, createdAt, updatedAt }
```

`needsSource` is set for AI suggestions and only cleared by attaching a book,
paper or guideline; re-labelling one as experience or teaching keeps the flag.

## Later

Not built yet: PDFs and books with search and cited answers; reading
suggestions, quizzes and refreshers; sync between devices and a history of how
my view of a topic changed.
