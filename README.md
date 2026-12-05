# Daily Chunker

A small, personal planner. You say what's pending and when it's due. It splits each task into 10- or 30-minute chunks, spreads them across the days before the deadline, and each day shows you only today's bit.

One user, no login, no server. Everything is stored in your browser (`localStorage`) on your phone.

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

## Plan with Claude (the easiest way)

Talk to Claude in the Claude app (typing, dictation or voice mode) and it plans your day in Daily Chunker. No special phrases and no API key; it uses your normal Claude.

**Set up once (needs sync switched on):**
1. In Daily Chunker: **Settings → Plan with Claude → Make my connector link**, and copy the link.
2. In Claude (easiest on claude.ai or the Mac app): **Settings → Connectors → Add custom connector**. Name it *Daily Chunker*, paste the link and add it. It then works in the Claude iPhone and iPad apps too.
3. In a chat, check Daily Chunker is switched on in the tools/connectors menu, then just talk:
   *"Morning! Theatre 8 till 6. Main thing is the audit data, also email the rota coordinator, buy oats, and I want to watch a film tonight."*

**What Claude can do** (it asks before saving a plan):
- **Read your day:** chunks due, habits, to-dos, unfinished things, gym this week, calories and weight.
- **Suggest a plan** using the app's own rules, change it as you talk ("move the email to lunch", "make it lighter"), then **save** it. The timeline appears on Today on all your devices within seconds.
- **Add tasks** with deadlines (the app splits them into chunks), **change tasks** (deadline, time, chunk size, priority, name, or remove one after asking), **log** gym, calories, weight and body fat, and **tick things off** ("I made the bed and did the audit chunk").
- **Tell you how it's going:** streaks, Pip's camp, the week's gym count.

**Privacy:** the link's private key lets Claude read and change only your Daily Chunker planner. It can't see Bibliophile or change your settings, and the key is stored only as a fingerprint. Making a new link stops the old one.

**How it's built:** `supabase/functions/chunker-mcp/` is a small MCP server running as a Supabase Edge Function. It reuses the app's own code (`js/briefing.js`, `js/scheduler.js`, `js/life.js` …), bundled by `node scripts/build-connector.mjs`, and talks to the database only through key-checked functions in `supabase/chunker.sql`.

## Plan my day (morning briefing)

Tap **Plan my day** on Today and talk for 30 seconds (the mic button, or your keyboard's dictation key). For example:

> *"At work 8 till 5, dentist at 5:30. Most important: finish the audit data. Also important: email the rota coordinator. Small stuff: buy oats, call the bank and reply to Sam. For fun I want to watch a film."*

- It sorts what you said into **the One Thing**, **also important**, **small stuff**, **fun and chill**, and **fixed times**. Handy phrases: *most important…, also important…, small stuff…, for fun…, at work 8 till 5, day off, dentist at 5*. With a Claude key in Settings, any wording works.
- On your usual work days, work is pencilled in automatically unless you say "day off" (Settings → Your usual day).
- You get a **suggested plan** around your fixed times. Your One Thing goes first, in the earliest long stretch. Important jobs and today's chunks follow, and small jobs are batched into one **quick sweep**. Fun is protected in the evening and never counts against the day. There's a wind-down before bed, and the day is never packed full. Today's habits fit into what's left.
- Change anything before you start: edit, move between groups, change how long, add or remove fixed times, or tap **Lighter day**. Then tap **Let's go**.
- Today then shows your day as a **board** from now until bedtime. The times are only suggestions: start any block's timer (▶) whenever you like, **drag ⠿ to move** a block (things after it slide along), drag its bottom edge to make it longer or shorter, and **×** takes it off the board. Anything not on the board waits in a tray, one tap to add it into the next free gap. **Re-plan** redoes the whole day from now.
- **Bedtimes:** set a later one for Friday and Saturday nights in Settings → Your usual day (after midnight is fine).
- Anything that didn't fit is listed kindly ("Not today, and that's fine"), and unfinished important things are offered again in the next few mornings.
- Later, your calendar events can feed into the plan automatically (see the roadmap).

## Planner, habits and Progress

Built for iPad (a sidebar and wide pages), and it works on iPhone and Mac too.

**Planner**
- **Week view:** seven paper-like day pages you scroll sideways. **Month view:** a big grid of boxes. Tap a day to open its full page.
- Write on any day with **Apple Pencil** (pen, marker, five colours, eraser, undo). Fingers scroll unless you switch on *Finger*; on iPhone, finger writing is on by default.
- Each day also has typed notes (iPad's Scribble works there too), its own to-dos, the day's chunks and habits to tick, and the gym and calorie check-ins.

**Habits, the Atomic Habits way (systems, not goals)**
- Five areas: Home, Health, Work, Study and Fun. No ready-made habits: only what you add shows up.
- **Anytime habits** (e.g. a course you do every few days) have no fixed days: they never appear by themselves, wait in Today's tray to be added when you choose, and Progress shows sessions and days since you last did one.
- Each habit has an identity line (*"I keep a calm home"*), an optional *after I…* to stack it on an existing routine, and a **2-minute version** that always counts.
- **Never miss twice:** one missed day never breaks a streak; two in a row do. Today never counts as missed while it's still today.

**Check-ins**
- **Gym:** one tap. Counted in weeks: any week with 3 or more sessions (change it in Settings) keeps the streak, and one short week is forgiven.
- **Calories:** one tap a day, *stayed under 1800?* Days you don't log never break the run.
- **Weight and body fat:** added by hand, or automatically from **Apple Health** through an Apple Shortcut (Settings → Apple Health shows the steps; it needs sync switched on).

**Progress**
- **Pip** the mouse climbs a mountain as your systems hold over the last 4 weeks, past camps to the summit. Pip never falls: on a quiet week it rests at camp with a hot drink.
- Gym weeks, the calorie strip, a 7-day average weight line with the month's range, identity "votes" per area, and a 12-week box grid for every habit.
- Small celebrations: a thumbs-up when you tick, a hop when an area is done for the day, confetti when you reach your gym target for the week.

## Sync between iPhone, iPad and Mac

Sync is optional. It uses the **same free Supabase project as Bibliophile**, so you sign in with the same account. Daily Chunker keeps its data in its own table and never touches your books.

**One-time setup in Supabase (about 3 minutes):**

1. Open your project at [supabase.com](https://supabase.com) → **SQL Editor** → **New query**.
2. Copy everything from [`supabase/chunker.sql`](supabase/chunker.sql), paste it in, and press **Run**. It's safe to run again, and after an app update that mentions it, run it again to add new parts (the planner and Apple Health need the latest version).
3. Open **Authentication → URL Configuration → Redirect URLs** → **Add URL**, and add:
   `https://sushmit2701.github.io/LittlebyLittle/**`

**On each device:** open the app → **Settings** (top right) → **Sync across devices** → enter your email → **Email me a code**, then type the code. If Google sign-in is switched on for Bibliophile, **Continue with Google** works too.

> On iPhone and iPad, a sign-in *link* opens in Safari rather than the home-screen app, so type the **code** from the email, or use Google. (Bibliophile's setup notes explain how to put the code in the email.)

What syncs: tasks, ticked chunks, habits and settings. Your Anthropic key and light/dark choice stay on each device. If a task is changed on two devices, the later change wins, but a chunk ticked on any device stays ticked. Offline changes sync when you're back online. Signing out keeps everything on that device.

## What it does

**Three screens**

- **Today**: only today's chunks, each with a tick, a focus timer and a *Too much today* button. A progress ring for the day, your habits for the day, and a *This week* card that counts what you did, never what you missed.
- **Add**: dictate into the big box (the keyboard's dictation key works; the mic button uses the browser's speech recognition where available) or use the form. It picks out the task, the deadline and the total time. If one is missing, it asks you one question.
- **All tasks**: soonest deadline first, with percent done and chunks left. Tap one to edit, re-split or delete it. Habits live here too.

**How the plan is made** (`js/scheduler.js`)

- Each task is split into chunks of 10 or 30 minutes (your choice per task, 30 by default).
- Chunks are spread evenly from today to **the day before the deadline**, so there's a day of buffer.
- No day gets more than your daily limit (90 minutes by default). Habits don't count towards it.
- Your usual days off and any unavailable dates (on call, leave) are skipped.
- High-priority tasks are packed into the first half of their window.
- If a task can't fit, it tells you how much doesn't fit and offers two one-tap fixes: the nearest deadline that works, or the daily limit that would make it fit.
- Today's plan never moves under you. *Too much today* moves that chunk to tomorrow or later, adds nothing new to today, and rebalances the rest.
- If you skip a day, the missed chunks are quietly spread over the coming days the next time you open the app.

**Focus timer and focus blocks (Pomodoro)**

- Each chunk and habit has a *Start timer* button. The timer keeps the right time if you lock the phone or close the app, and the ⌄ button shrinks it to a small bar that follows you around the app.
- Switch on **Focus blocks** (on the timer screen or in Settings) to work the Bibliophile way: focus for a set time (presets 25/5, 50/10, 90/15, or your own), then a soft "ting ting ting" starts a short break, and every few blocks the break is longer. When the break ends, a single ting rings and the next block starts by itself (or waits, if you prefer).
- Break time never counts towards the chunk. A bar shows how much of the chunk you've done. When the chunk's time is reached, a ting offers *Mark done* or *Mark done, start the next chunk*, so one focus session can carry through several of today's chunks.
- With notifications allowed, you're also alerted when the app is in the background (iPhone: from the home-screen app, iOS 16.4 or later).

**Calendar**

- *Add today's chunks to calendar* (Today screen) and *Add upcoming chunks to calendar* (All tasks) make a standard `.ics` file. On iPhone it opens the share sheet, or downloads the file; open it to add the events.
- Chunks are placed at your preferred time of day (morning, lunchtime or evening, each with an editable start time), one after another with a 5-minute breather.

**Optional AI**

Paste an Anthropic API key in Settings and dictation is read by Claude, and chunks get short step names ("Part 2 of 6: Collect data") instead of just "Part 2 of 6". The key stays on your phone and is sent only to `api.anthropic.com`. Without a key, everything works offline with the built-in reader.

## Files

| File | What it holds |
| --- | --- |
| `index.html`, `css/styles.css` | The page and its look (calm colours, large tap targets, dark mode) |
| `js/app.js` | Screens, buttons, timer, settings |
| `js/scheduler.js` | Splitting, scheduling, rebalancing, weekly summary |
| `js/parser.js` | Reads dictated text: names, deadlines, durations |
| `js/ics.js` | Calendar file export |
| `js/ai.js` | Optional Claude calls |
| `js/cloud.js`, `js/sync-merge.js`, `js/cloud-config.js` | Optional sign-in and sync (Supabase) |
| `supabase/chunker.sql` | The sync table, its security rules, the Apple Health hook and the Claude connector's key-checked functions |
| `supabase/functions/chunker-mcp/` | The Claude connector (MCP server) |
| `js/life.js`, `js/progress.js`, `js/pip.js` | Habits, streaks, check-ins, Progress and Pip |
| `js/planner.js`, `js/ink.js` | The Planner and Apple Pencil writing |
| `js/store.js`, `js/dates.js` | Saved data and date helpers |
| `sw.js`, `manifest.webmanifest`, `icons/` | Home-screen install and offline use |
| `tests/` | Tests for the scheduler, parser and calendar file |

## Roadmap (not built yet)

- Calendar sync for the morning plan: read today's events (Apple Calendar via a Shortcut, or Google) and write the plan back.
- Fuller AI task breakdown.
- Voice-only quick add from the home screen.
- A gentle morning notification showing today's chunk.
- Backup and restore of your data to a file.
