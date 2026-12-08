# Daily Chunker

A calm, personal planner built around one week calendar, like Reclaim. You say what's pending, when it's due and roughly how long it takes. It splits each task into blocks (30 minutes to 2 hours) and places them in your free time before the deadline, around your rota.

Everything is stored on your device. Signing in (optional) syncs your iPhone, iPad and Mac, reads your rota link and connects Claude.

## Open it on your iPhone

The app is plain HTML, CSS and JavaScript, so any static host works. The simplest is GitHub Pages:

1. On GitHub, open this repository → **Settings** → **Pages**.
2. Under **Build and deployment**, set **Source** to *Deploy from a branch*, pick the branch that has this code (for example `main`) and the `/ (root)` folder, then **Save**.
3. After a minute the page shows the address, something like `https://<your-username>.github.io/LittlebyLittle/`.
4. Open that address in **Safari** on your iPhone, tap **Share** → **Add to Home Screen**.

Open it from the home-screen icon from then on. That matters: Safari can clear storage for websites you haven't visited in a while, but home-screen apps keep their data. It also works offline.

### Run it on a computer

```sh
python3 -m http.server 8080
```

Then open http://localhost:8080. Run the tests with `npm test` (Node 20 or newer, no packages to install).

## How it works

**Two kinds of things**

- **Jobs**: quick things for a day, at work or at home (*submit ISCP*, *charge the car*). No time slot: they're a checklist you tick whenever, even mid-shift. Type one in the Jobs box and press Enter; *"call ward 4 at 2pm"*, *"post the forms tomorrow, at home"* and *"5 min"* are understood. A job you don't tick carries over to the next day. Give one a time and it shows on the calendar there (any length, even 2 minutes).
- **Tasks**: bigger things with a deadline and a total time. They're split into blocks and placed around your shifts, or you can pick the time yourself (**I'll pick the time**: a day, a start and any length from 5 minutes).

**Four screens** (a sidebar on iPad, a tab bar on iPhone)

- **Today**: **Needs a decision** at the top (only when something does): blocks from earlier that weren't ticked (**Did it**, **Reschedule** or **Drop**), tasks due today or tomorrow that don't fit (**Make it a job**, **Due tomorrow** or **Drop**), anything sitting on top of a shift, and habits with no room today. Then your **Jobs** checklist and the day's **Plan** (shift on one line, then blocks and habits; ▶ starts a focus timer). Check-ins, the meter and what's coming up sit alongside. **Tap anything** to open it: change its day, start and length (even if its time has passed), tick it, or edit the whole task. A task that doesn't fit also has **✓ Did it**, for when it got done anyway.
- **Week**: the calendar. Your rota shifts are hatched grey; tasks are coloured blocks.
  - **Drag a block** to any day and time (snaps to 15 minutes). It's pinned there (📌), and everything else re-fits around it.
  - **Drag the bottom edge** to make it longer or shorter.
  - **Tap a block** to tick it, start its timer, unpin it, or say *not then* (it finds another time).
  - **Tap empty space** to add a busy time (dentist, dinner) or to put a habit on that day.
- **Tasks**: every task with its progress, and where the next block is, plus today's jobs and jobs coming up. Tap one to edit it. Adding a task shows where its blocks will go before you save. Dictation works: *"ST3 application by Wednesday, about 3 hours"*.
- **Progress**: habits, streaks, gym weeks, calories, weight and Pip the mouse.

**How blocks are placed** (`js/calendar.js`)

- Blocks go into free time from today until **the day before the deadline**, so you have a buffer. They're spread out over the days (one per day per pass) rather than piled up.
- Weekdays from 08:00 to 22:00, weekends from 09:00, and Friday and Saturday until midnight. Afternoons are filled before mornings, but you can drag anything into a morning. All of this can be changed in **Calendars**.
- At most 1 h of task time after a long shift (10 h or more), 2 h on a shorter work day and 3 h on a day off. Change these in **Calendars**. Habits and jobs don't count towards them.
- A deadline more than a week away is placed in the week before it, so your next free weekend isn't filled with it.
- Something pinned on top of a shift is marked ⚠, and a set-day habit with no free time that day says so ("Gym: no room") instead of disappearing.
- There's always a 30-minute gap after a shift and a 10-minute gap between blocks.
- **Nights:** after a night shift, the next day is kept free until 14:00 (switch this off in Calendars).
- Done, pinned and past blocks never move. Only future, untouched blocks re-fit, whenever something changes.
- If a task can't fit before its deadline, it says how much doesn't fit.
- **Habits:** set-day habits (e.g. gym Mon/Wed/Fri) get a slot on their days. Anytime habits (e.g. the meta-analysis course) appear only when you put them on a day.

## Your rota (Patchwork) and other calendars

1. Sign in to sync first (Settings → Sync across devices). Calendar links are read by a small server function, because browsers aren't allowed to read them directly.
2. In Patchwork, open your rota and look for **Sync to calendar** / **Subscribe** / **iCal**, then copy the link (it starts with `webcal://` or `https://`).
3. In Daily Chunker, open **Week → 🗓 Calendars** (or Settings → Calendars), paste the link and tap **Add calendar**.

Shifts then block out your week automatically, including night shifts across midnight, and they're re-read every hour. Google Calendar and iCloud links (their *secret iCal address* / *public calendar link*) work the same way. All-day events such as leave are shown as labels and don't block time. The app only reads these links and never changes your calendars. **Add my planned blocks to Apple Calendar** (in Calendars) exports your upcoming blocks as an `.ics` file.

## Plan with Claude

Talk to Claude in the Claude app and it updates your week in Daily Chunker. It uses your normal Claude, with no API key.

**Set up once (needs sync switched on):**
1. In Daily Chunker: **Settings → Plan with Claude → Make my connector link**, and copy the link.
2. In Claude (claude.ai or the Mac app): **Settings → Connectors → Add custom connector**. Name it *Daily Chunker*, paste the link and add it. It then works in the iPhone and iPad apps too.
3. In a chat, make sure Daily Chunker is switched on in the tools menu, then just talk: *"I've got the ST3 application due Friday, about 3 hours. Put an hour of it tomorrow at 2. Dentist Thursday 5:30 to 6:30. I did the audit and went to the gym."*

**What Claude can do:** read your day or week (shifts, blocks, habits, what's waiting for a decision), add and change tasks (or remove one, after asking), move a task or habit to a time (pinned), add busy times, tick things off, reschedule missed work, log gym, calories, weight and body fat, and say how your systems are going.

**Privacy:** the link's private key lets Claude read and change only your Daily Chunker planner. It can't see Bibliophile or change your settings, and the key is stored only as a fingerprint. Making a new link stops the old one.

**How it's built:** `supabase/functions/chunker-mcp/` is a small MCP server running as a Supabase Edge Function. It reuses the app's own code (`js/calendar.js`, `js/icsparse.js`, `js/life.js` …), bundled by `node scripts/build-connector.mjs`, and talks to the database only through key-checked functions in `supabase/chunker.sql`.

## Habits, check-ins and Progress

- **Habits, the Atomic Habits way (systems, not goals):** five areas (Home, Health, Work, Study, Fun), and only the habits you add. **Never miss twice:** one missed day never breaks a streak; two in a row do.
- **Gym:** one tap, counted in weeks (3 or more sessions a week by default). **Calories:** one tap a day, *stayed under 1800?* **Weight and body fat:** by hand, or from **Apple Health** through an Apple Shortcut (Settings → Apple Health).
- **Productivity meter:** a 0–100 gauge for this week (on Today and at the top of Progress), mostly task time done out of task time planned, plus habits, gym and calories. Rescheduling or dropping a block never counts against you. Progress also shows this week's hours by day, the last 8 weeks with your average, a comparison with last week up to the same day, and your run of days with something done.
- **Progress:** Pip the mouse climbs a mountain as your systems hold over 4 weeks, with gym weeks, the calorie strip, weight trend, identity votes and a 12-week grid for every habit.
- **Focus timer (Pomodoro):** ▶ on any block or habit. It keeps time when the phone is locked, has optional focus/break cycles (25/5, 50/10, 90/15 or your own), and offers *Mark done* when the block's time is reached.

## Sync between iPhone, iPad and Mac

Sync is optional. It uses the **same free Supabase project as Bibliophile**, so you sign in with the same account. Daily Chunker keeps its data in its own table and never touches your books.

**One-time setup in Supabase (about 3 minutes):**

1. Open your project at [supabase.com](https://supabase.com) → **SQL Editor** → **New query**.
2. Copy everything from [`supabase/chunker.sql`](supabase/chunker.sql), paste it in, and press **Run**. It's safe to run again, and after an app update that mentions it, run it again to add new parts (the planner and Apple Health need the latest version).
3. Open **Authentication → URL Configuration → Redirect URLs** → **Add URL**, and add:
   `https://sushmit2701.github.io/LittlebyLittle/**`

**On each device:** open the app → **Settings** (top right) → **Sync across devices** → enter your email → **Email me a code**, then type the code. If Google sign-in is switched on for Bibliophile, **Continue with Google** works too.

> On iPhone and iPad, a sign-in *link* opens in Safari rather than the home-screen app, so type the **code** from the email, or use Google. (Bibliophile's setup notes explain how to put the code in the email.)

What syncs: tasks, ticked, pinned and past blocks, habits, check-ins and settings (each device places future blocks itself, the same way). Your light/dark choice stays on each device. If a task is changed on two devices, the later change wins, but a block ticked on any device stays ticked. Offline changes sync when you're back online. Signing out keeps everything on that device.

## Files

| File | What it holds |
| --- | --- |
| `index.html`, `css/styles.css` | The page and its look (soft clay, dark mode, iPad sidebar) |
| `js/app.js` | Screens, the week calendar and dragging, sheets, timer, settings |
| `js/calendar.js` | Placing blocks around shifts, re-fitting, the review of missed blocks |
| `js/icsparse.js` | Reads calendar files (rota, Google, iCloud): time zones, repeats, night shifts |
| `js/parser.js` | Reads dictated text: names, deadlines, durations |
| `js/ics.js` | Calendar file export |
| `js/cloud.js`, `js/sync-merge.js`, `js/cloud-config.js` | Optional sign-in and sync (Supabase) |
| `js/life.js`, `js/progress.js`, `js/pip.js` | Habits, streaks, check-ins, Progress and Pip |
| `js/meter.js`, `js/meter-view.js` | The productivity meter: weekly score, trends and charts |
| `js/store.js`, `js/dates.js` | Saved data and date helpers |
| `supabase/chunker.sql` | The sync table, its security rules, the Apple Health hook and the Claude connector's key-checked functions |
| `supabase/functions/chunker-ics/` | Reads calendar links for the app (signed-in users only) |
| `supabase/functions/chunker-mcp/` | The Claude connector (MCP server) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Home-screen install and offline use |
| `tests/` | `npm test`: calendar placement, calendar files, the meter, sync, habits, parser, connector |

## Roadmap (not built yet)

- Two-way calendar sync (writing blocks into Google or Apple Calendar automatically).
- A gentle morning notification with today's first block.
- Backup and restore of your data to a file.
