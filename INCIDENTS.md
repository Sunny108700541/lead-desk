# Incidents

## 1. Late-night leads missing from the morning summary

**Problem**
Leads that came in late at night were missing from the next morning's summary email.

**How I found it**
I read `digestWindow` in `server/lib/digest.js`. The start of the day was built with `new Date('YYYY-MM-DDT00:00:00')`, which has no timezone, so JavaScript reads it in the server's timezone. The README says the server clock is IST, but AWS Lambda runs in UTC by default. I also found that `npm test` (`node --test test/`) did not run on this Node version, so I changed it to `node --test "test/*.test.js"`.

**Root cause**
On a UTC server, the window started at 00:00 UTC (05:30 IST) instead of 00:00 IST. The end time already had `+05:30`, so the window was wrong by 5.5 hours at the start. Leads between 00:00 and 05:30 IST were left out.

**Fix**
The start time now uses an explicit `+05:30` offset, so the window is the full IST day on any server timezone. I also corrected the README line about the server clock.

**Test**
`test/digest.test.js` sets `TZ=UTC` and checks the window. It also checks leads at 00:30 IST and 23:30 IST (included), and at 23:59:59 IST the day before and 00:00 IST the day after (excluded). Before the fix, 2 tests failed. After the fix, all 7 pass.

## 2. "Leads today" counter drops back to zero on the live site

**Problem**
The "Leads today" counter on the dashboard sometimes showed 0 in production, but worked on the developer's laptop.

**How I found it**
I read `server/app.js`. The count was a `let leadsToday` variable in the memory of the running process. `POST /api/leads` added 1 to it, and `GET /api/stats` returned it. The README says production runs several Lambda copies, sends each request to any copy, and freezes and shuts down idle copies.

**Root cause**
Each Lambda copy had its own counter. A copy started fresh at 0, and it only counted the leads it handled itself. A request that reached a new or different copy got a wrong number, often 0. On a laptop there is only one process, so the bug did not show. The counter also reset using `toDateString()`, which uses the server timezone (UTC on Lambda), so it reset at 05:30 IST instead of at IST midnight.

**Fix**
I removed the in-memory counter. `GET /api/stats` now counts rows in the `leads` table whose `created_at` is inside the current IST day. I added a small `istDayWindow(now)` helper in `server/lib/digest.js` that returns the start and end of the IST day with an explicit `+05:30` offset. No database change was needed.

**Test**
`test/stats.test.js` runs with `TZ=UTC`:
- Two app instances share one in-memory database. Each one receives one lead, and both must report 2. A third, fresh instance must also report 2.
- Leads at 23:59:59.999 IST on the 9th, 00:00 IST and 23:59:59.999 IST on the 10th, and 00:00 IST on the 11th. At 23:45 IST on the 10th the count must be 2. At 00:15 IST on the 11th (still the 10th in UTC) it must be 1.

Against the old `app.js` both tests failed (got 1 instead of 2, and 0 instead of 2). After the fix all 9 tests pass. I first wrote the test with cleanup at the end, and a failed assertion left the servers open and hung the run. I moved cleanup into `t.after` so a failure cannot hang the suite.
