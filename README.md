# HM Calibration Log

**Live:** https://calibration.hmreport.com (head office: `/admin`). The domain is served by a small forwarding Worker (`hm-calibration-proxy`) in the hmreport.com Cloudflare account, which passes requests to this Worker (`hm-calibration.shelfy-help.workers.dev`).

Website for 100+ HM stores to log espresso and drip calibrations and track batch freshness, with a loud alarm on expiry, branded daily PDF reports, a 500 m location lock and Arabic/English. Runs entirely on Cloudflare's free tier.

| Station | Items | Batch life |
|---|---|---|
| Espresso | Hot + Cold machines, or one machine for both | 3 h |
| Hot drip | Ethiopian, Brazilian | 30 min after the 5:30 brew |
| Iced drip | Ethiopian, Brazilian | 1 h after the 5:30 brew |

## How it works

- **Store device:** sign in once with store code + PIN (location checked), tap **Tap to begin** each time the page opens (this enables sound and keeps the screen awake).
- **Shift:** tap names in the **On shift** bar to add or remove people; several people can be on shift. Each log records who did it.
- **Drip:** 1 tap on **Start** (when 2+ people are on shift, one more tap picks who is brewing). If an earlier batch existed, a sheet asks how much was thrown away (None / ¼ / ½ / ¾ L / Other in 0.25 L steps); it closes by itself after 10 s.
- **Espresso:** **Calibrate** opens dose 1 / dose 2, pre-filled with the last values, shots thrown (dose 1 = 18.8 g, dose 2 = 25.8 g) and **Calibrated by** (pre-selected with the last person who logged). The right-hand number only moves in steps of 5 (00–95).
- **Undo** for 2 minutes after Start; after that, **⋯ → Reset batch** until it expires. Reset batches stay in the log, marked "Reset".
- **Alarm:** loud repeating buzzer while the page is open, until **Stop alarm** or a new batch. Optional push notifications when the page is closed (Android; iPhone only when added to the Home Screen).
- **Log:** any of the last 92 days, **Download PDF** / **Share** (built on the device).
- **Head office:** `/admin` — add/edit stores, PINs, GPS location, radius, espresso setup; see today's activity per store, download any store's PDF, and see free-tier usage with a warning at 70%.

## Store master data (weekly sync)

Stores, cities, regions, area managers and ROMs come from **Master_Location_Mapping.xlsx** on SharePoint (sheet `Location_Mapping`). A scheduled task runs every Sunday at 04:47 Riyadh time, reads the sheet with the Microsoft 365 connector and runs:

```bash
python3 -I scripts/sync_stores.py <exported sheet file>
```

- Only `Branch` and `Kiosk` rows are imported; the login code is `SOURCE_SUBINVENTORY` (e.g. `RIY031`).
- PINs, staff, espresso setup and radius are never changed. New stores have no PIN until head office clicks **Generate missing PINs** in `/admin`.
- Stores removed from the sheet are deactivated, never deleted. The script refuses to write if fewer than 50 stores parse.
- The sheet is **not** stored in this repository (it contains staff names and emails).

## Ops structure (area managers, ROMs, regions)

Area manager, ROM, city and region follow head office's Ops Structure file (imported once on 25 Nov 2026,
then edited in admin → store). The weekly master-file sync fills these only for brand-new stores and never
overwrites them. Branches that came from the Ops file and aren't in the master file yet use their B number as
the login code (e.g. B112, source `ops`); the sync skips a master row with the same B number.

## Bean batches

Each store keeps the current batch (lot) number for **Espresso**, **Ethiopian** and **Brazilian** (hot/cold espresso share one; hot/iced drip share their origin's). The board shows them in a strip; tap one to change it when a new bag is opened (recent batches are one tap). The first log of a bean without a batch asks for it once (can be skipped). Every log is stamped with the batch in use, so it costs no extra taps.

`/admin` → **Batches**: results per batch for 7 / 30 / 92 days — stores, calibrations, drip litres discarded (and per batch brewed), espresso grams thrown (and per calibration), average and range of grinder settings, first/last day used; tap a batch for the per-store breakdown; CSV export. A nightly summary (`batch_daily`, one row per day) keeps it cheap.

## Drip tanks

Each drip coffee (hot/iced × Ethiopian/Brazilian) can run in more than one tank at once — 2 by default, 1–6 per store
(admin → edit store → *Drip tanks*). Every tank has its own timer, expiry alarm and push alert.
**New batch** fills an empty tank automatically; when every tank holds coffee, staff pick which tank they are replacing
and log what was left in it. The log, *Last calibration* and the PDF show the tank. Batches store the tank as `k`
(missing = tank 1). Espresso has no tanks.

## Grind & TDS check (KRUVE sifter + refractometer)

Once per shift for each drip bean (Ethiopian and Brazilian). Shifts: **morning 04:00–16:00**, **evening 16:00–04:00**
(store time; staff can pick the shift in the form). The board shows a *Grind check* card: due → overdue an hour after the
shift starts (with a push reminder) → passed, or "re-test needed".

The guided form has 4 steps: zero the R2 refractometer → sift 20 g and enter the three chamber weights → enter the hot drip
TDS (3rd reading) → result with the fix to apply. Targets: top (>1000 µm) 10–11 g, middle (800–1000 µm) 4–5 g,
base (<800 µm) 4–5 g, total about 20 g; TDS 1.30–1.80 %. Too much on top / too little in the base = too coarse
(grind finer); too much in the base / too little on top = too fine (grind coarser); both = uneven (burrs).
Re-tests are saved as new attempts; the latest counts. A failed check never blocks logging.

Checks are stored in the `checks` table (one row per attempt), shown in the Log and the daily PDF, and summarised in
admin → *Grind checks* (done %, pass %, problems by type, per store / area manager / ROM / city). Purged after 92 days.

## Bad shots during service

Espresso tiles have a **Shot thrown** button: staff count dose 1 / dose 2 shots thrown away during service; they are
saved on the running calibration (`s1`, `s2`, times in `st`; one row write) and counted as espresso waste in
service (18.8 g / 25.8 g per shot). Three or more within 30 minutes turn the tile amber with "recalibrate?".
The Log, PDF, admin Bean waste and Batches reports and the Excel exports split espresso waste into calibration
and service.

## Location

Location is not used: the app never asks the device for it and nothing is blocked. (Store coordinates and the
optional server-side recording from an earlier version remain in the database but are not shown.) The app checks
for a newer published version whenever it comes back to the screen, before sign-in and every 10 minutes, and
reloads into it, so iPads left open do not keep running an old build.

## Machine off (cleaning)

Every tile has a power button. Turning an item off (for cleaning or servicing) asks who, silences its expiry buzzer
and push alerts (including an alarm already ringing) and shows an "Off" timer; **Turn on** closes the period. Each
off → on period (item, times, duration, who) is stored in `downtime` (one row), shown in the Log and the daily PDF,
and purged after 92 days.

## Waste in coffee weight

All waste is reported as coffee weight (g / kg). Staff still choose litres for thrown drip; it is converted at **1 L = 70 g** (`DRIP_G_PER_L` in `shared/config.ts`). Espresso shots: dose 1 = 18.8 g, dose 2 = 25.8 g.

## Bean waste report

`/admin` → **Bean waste**: litres of Ethiopian and Brazilian drip discarded (hot/iced split) for today, 7, 30 or 92 days, grouped by store, area manager, ROM or city, with CSV export. Finished days come from a nightly summary (one row per day), so the report stays cheap on the free tier.

## iPad layout

- **Landscape** (iPad Air / Pro / mini): navigation rail on the side, one-line header with a large clock, compact bean labels, and the three stations as columns whose tiles fill the screen with large countdowns. No scrolling; the board is readable from across the bar.
- **Portrait**: the board fits the screen exactly with larger numbers.
- Sheets float as centred panels; the espresso sheet is two columns in landscape so Save is always visible.
- Log: summary on the left, last calibration and the full log on the right. More: two columns.
- Phones keep the original layout.

## Free-tier design

- One database row per store per day holds all its batches, so a log is **1 row written** and the nightly clean-up deletes **1 row per store per day**.
- Countdowns run on the device. The app syncs only on open, when the page becomes visible again, and every 10 minutes, and does not poll.
- Static files are served by Cloudflare without running the Worker (they don't count as requests).
- PDFs are generated on the device (no server CPU).
- Scheduled jobs: every minute (expiry push, grind-check reminders spread over 5 minutes), every 3 hours (usage check), daily 00:30 Riyadh (summaries built inside the database, delete data older than 92 days).

## Project layout

```
shared/config.ts      stations, timings, dose format (used by both sides)
worker/               Cloudflare Worker API (Hono) + scheduled jobs
migrations/           D1 schema
src/                  React web app (store board, log, PDF, admin)
public/sw.js          service worker (offline shell + push)
```

## Local development

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars
```

```bash
npm run db:migrate:local
```

```bash
npm run preview
```

Open http://localhost:8787/admin (password from `.dev.vars`), add a store, then sign in at http://localhost:8787.

## Deploy

```bash
npm run deploy
```

Secrets (set once with `npx wrangler secret put <NAME>`):

| Secret | Purpose |
|---|---|
| `SESSION_SECRET` | signs sign-in cookies and peppers PIN hashes (changing it signs everyone out and invalidates all PINs) |
| `ADMIN_PASSWORD` | head-office password for `/admin` |
| `VAPID_PRIVATE_JWK` | push notification signing key (public key is `VAPID_PUBLIC_KEY` in `wrangler.jsonc`) |
| `ANALYTICS_TOKEN` | optional: Cloudflare token with **Account Analytics: Read** for the 70% usage warning |

## Branding

The ½M mark in `src/components/Logo.tsx` and `public/icons/` is a placeholder. Replace with the official SVG. The UI and PDF use IBM Plex Sans Arabic (free, Latin + Arabic) instead of Frutiger LT Arabic, which needs a web licence.

## Admin test page (separate from the live app)

`npm run deploy:test` publishes the admin **Bean waste** tab as its own Worker, `hm-calibration-test`
(https://hm-calibration-test.shelfy-help.workers.dev), from `wrangler.test.jsonc` and `worker/test.ts`. It reads the live
database but answers only sign-in and the two read calls the tab needs, has no schedule, and has its own password
(`npx wrangler secret put ADMIN_PASSWORD -c wrangler.test.jsonc`). It never replaces the live app, which is still
deployed only with `npm run deploy`. Features on trial are wrapped in `TEST_PAGE` (`src/lib/testPage.ts`) and stay
hidden in the live app; remove the check to release one.

**On trial: store report vs app.** Upload the bean wastage Excel the stores fill in (columns Date, Store, Bean,
Wasted (kg), Value (SAR), Store code). It is read in the browser, not stored, and compared per store, day and bean with
the waste recorded in the app. Variance = report − app. The date list shows one day of a
multi-day file (totals, table and Excel export). Stores are matched by store code; without a known code the name
must agree, because some B numbers differ between the two (report B126 = Ubhor, app B126 = Jabal Al Nour).
Rules are in `shared/wasteReport.ts`.

**Daily report without uploading.** A scheduled task in the person's own Claude project sends the wastage to
`POST /api/wastage-report` (`worker/wasteReport.ts`): header `Authorization: Bearer <REPORT_KEY>`, body
`{"rows":[{"date","store","bean","kg","sar","code"}]}`, one row per store, day and bean. A report is saved whole or
refused with the reasons (duplicates, grams sent as kg, fewer than 50 stores in a day, unknown beans, dates outside 92
days); sending a day again replaces it. The key can only add reports. On the test page they are kept in their own
database, `hm-calibration-test-db` (`migrations-test/`), and the newest day is shown when the page opens.
