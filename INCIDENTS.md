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

## 3. Leads list takes several seconds to load

**Problem**
With a few hundred leads, the leads list page took several seconds to load.

**How I found it**
I read `GET /api/leads` in `server/app.js`. It ran one query for the list, then for every lead one query for the owner's name and one query for the note count (an N+1 pattern). The README says each query in production is a network round trip of about 10 ms. I wrote a test that wraps the database and counts every executed query. With the old code, 3 leads took 7 queries and 300 leads took 502 queries (about 5 seconds at 10 ms each).

**Root cause**
The number of queries grew with the number of leads: up to 2 extra queries per lead.

**Fix**
`GET /api/leads` now uses one query. It joins `users` for `owner_name` and joins a grouped count of `notes` for `notes_count`. The same `leadScope` access filter and `ORDER BY created_at DESC` are used, and each row has the same fields as before. I added migration `004_lead_list_indexes.sql` with indexes on `notes(lead_id)`, `leads(created_at)` and `leads(team, owner_id)`. I ran the migration on a copy of the seeded database and checked with `EXPLAIN QUERY PLAN` that the query uses `idx_notes_lead_id` and `idx_leads_team_owner`.

**Test**
`test/leads-list.test.js`:
- Loads the list with 3 leads and with 300 leads and checks the query count is the same, and at most 2 (one for the signed-in user, one for the list). This failed before the fix (7 vs 502).
- Checks the response fields, newest-first order, `owner_name`, `notes_count`, and that a member only sees sales leads that are unassigned or assigned to them. This passed before and after the fix, to show nothing changed.

After the fix all 11 tests pass.

## 4. Sales manager can see Accounts team leads

**Problem**
A sales manager could see leads that belong to the Accounts team.

**How I found it**
I read `server/lib/access.js` and every route in `server/app.js` that reads or writes leads or notes: `GET /api/leads`, `GET /api/leads/:id` and `POST /api/leads/:id/notes`. I wrote a test that checks each role on each route. Before the fix, 12 of the 20 tests failed.

**Root cause**
There were two problems:
1. In `leadScope`, managers were treated like admins (`where: '1 = 1'`), so they saw every team's leads. The comment in the same file says a manager should only see their own team.
2. `GET /api/leads/:id` and `POST /api/leads/:id/notes` did not use `leadScope` at all. They loaded the lead by id only. So any signed-in user, including members, could read any lead and its notes, or add a note to it, by changing the id in the URL.

**Fix**
- `leadScope` now gives managers `leads.team = ?` with their own team. Admin and member rules are unchanged.
- I added `findLeadForUser(user, id)` in `server/app.js`. It loads a lead by id using the same `leadScope` filter. Both `/:id` routes use it. A lead outside the user's scope returns 404 `Lead not found`, the same as a lead that does not exist, so users cannot tell whether it exists. For notes, nothing is written.

**Test**
`test/access.test.js` creates an admin, a manager and two members in sales, and a manager and a member in accounts. It creates sales leads (unassigned, assigned to each sales member) and accounts leads (unassigned, assigned). For every user it checks:
- `GET /api/leads` returns exactly the leads that user may see.
- `GET /api/leads/:id` returns 200 for each in-scope lead and 404 for each out-of-scope lead.
- `POST /api/leads/:id/notes` returns 201 for in-scope leads and 404 for out-of-scope leads, and no note is saved on a 404.
It also checks that an unknown user gets 401 and a missing lead gets 404 for every role.

Before the fix, 12 of the 20 tests failed. After the fix, all 31 tests pass.

## 5. Notes show up empty after the latest migration

**Problem**
After migration 003 ran, the notes on every lead showed up empty.

**How I found it**
I read `server/migrations/003_notes_content.sql`, `server/seed.js` and the notes queries in `server/app.js`. The app reads notes from the new `content` column (`notes.content AS text`). I checked a copy of the local database: all 399 notes had `content` NULL.

**Root cause**
- Migration 003 added `content` and then ran `UPDATE notes SET content = body WHERE content IS NOT NULL`. Right after `ADD COLUMN`, every `content` is NULL, so this updated no rows. It should have been `WHERE content IS NULL`. Every note written before 003 kept its text only in `body`.
- `server/seed.js` still inserted notes with only `body`, so seeded notes were empty too.

**Fix**
- Migration 003 has already run in production, so I did not edit it. I added `005_backfill_notes_content.sql`: `UPDATE notes SET content = body WHERE content IS NULL`. It only fills notes that have no `content`. Notes written by the current app already have `content` and are not changed, even if it differs from `body`.
- `server/seed.js` now writes the note text to both `body` and `content`, like the app does.
- I ran the migrations on a copy of the local database: 399 notes had empty `content` before and 0 after.

**Test**
`test/notes-migration.test.js`:
- Applies only migrations 001-003 (from a temp folder), like production. Inserts an old-style note with only `body`, and a newer note whose `content` differs from `body`. Then runs the remaining migrations and checks the old note now has its text in `content`, and the newer note's `content` is unchanged.
- Runs `server/seed.js` against a temp database and checks no note has empty `content`.

Before the fix, both tests failed (`content: null`, and 399 of 399 seeded notes empty). On the first run after the fix, the seed test failed during cleanup on Windows (`EBUSY`): the temp folder was removed before the database was closed. I now close the database before cleanup. After the fix all 33 tests pass. I also reverted the fix for a moment, and both tests failed again.

To repair an existing database, run `npm run migrate`.

## 6. Thank-you email sent twice and the lead listed twice

**Problem**
Some people got the thank-you email twice, and their lead showed up twice in the list.

**How I found it**
I read `POST /api/leads` in `server/app.js` and `web/src/EnquiryForm.jsx`. The form sends a `submission_id` (a UUID that only changes after a successful send), but the server only stored it. There was no unique index on it, and the route sent the email first and inserted the lead after. The README says mobile users often tap Send more than once and several server copies run at the same time. I wrote a test that sends the same form from two app instances at once. Before the fix it failed.

**Root cause**
Nothing stopped a second request with the same `submission_id`. Each request sent its own email and inserted its own lead. Because the email was sent before the insert (about 25 ms of waiting), double taps overlapped easily. A check in app code alone would not be safe either, because two server copies can check at the same moment.

**Fix**
- New migration `006_unique_submission_id.sql`. Existing duplicates would make the unique index fail, so the migration first keeps the `submission_id` on the earliest lead and changes later copies to `<submission_id>:dup:<lead id>`. No leads are deleted. Then it creates a unique index on `leads(submission_id)`. Leads without a `submission_id` (NULL) are not affected.
- `POST /api/leads` now inserts first with `ON CONFLICT (submission_id) DO NOTHING`. If a row was inserted, it sends the email and returns 201. If not, it returns 200 with the existing lead's id and sends no email. The database decides, so this works across server copies.
- `submission_id` must be a string of 1 to 100 characters if it is sent, otherwise the API returns 400.

**Test**
`test/idempotency.test.js`:
- Five requests with the same `submission_id` at the same time, spread over two app instances sharing one database: exactly 1 lead and 1 email, and all responses have the same id.
- The same request sent twice in a row: 201 then 200 with the same id, 1 lead and 1 email.
- Different `submission_id`s, or none, still create separate leads and emails.
- Applies migrations 001-005, inserts duplicate `submission_id`s, then runs the new migration: all 6 leads are still there, the first keeps its id, the copies get different ids, NULLs stay NULL, and the unique index rejects a new duplicate.

Before the fix, the first, second and fourth tests failed (the third passed). After the fix all 37 tests pass.

**Known gap: email fails after the insert**
I checked this with a mailer that throws. The lead is saved, but the API returns 500 and no email is sent. The form shows an error and keeps the same `submission_id`, so when the user taps Send again, the server finds the existing lead, returns 200, and still sends no email. The lead is not lost, but the thank-you email is never sent. Not fixed yet. A proper fix is to record pending emails in the database and send or retry them from a separate step.

Old duplicate leads are still in the list (with a `:dup:` submission id). They can be reviewed and cleaned up by hand.
