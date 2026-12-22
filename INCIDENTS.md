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
