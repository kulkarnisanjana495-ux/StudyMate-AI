# StudyMate AI reminder delivery audit

## Diagnosis

The former local delivery code lived in the StudyReminders React component. Its
30-second clock and focus listener were removed on unmount. It also returned early
when a VAPID public key existed or a device was registered, even when the server
was unable to send. The immediate test still used the browser Notification API.
The old timed script called showNotification directly after checking example data,
so it could pass with a broken application scheduler.

There is no .git directory in this workspace. The ExamPreparationPage refinement
backup has no earlier reminder implementation. No earlier sound implementation was
found. A specific historical commit or the cause of one individual missed alert
cannot be established. The local .env had no configured public VAPID value, so
the key gate alone does not explain a missed alert here.

The existing linked project was checked read-only. There were two enabled
preferences and two active confirmed documents. One had an eligible date range
and one had pending work that day. Only aggregate counts were inspected. There
were zero push devices, zero history records, no deployed study-reminders function,
no STUDY_ secrets listed and no active study reminder Cron job. pg_cron is installed.
The three reminder tables exist. No student data, secrets or cloud configuration
were changed.

## Changes

- src/hooks/useAuth.tsx and src/lib/reminderScheduler.ts start one local scheduler
  per signed-in application tab. It checks at each local minute boundary, on save,
  focus, visibility changes, reconnect and page restoration. It cancels on sign-out.
  Settings are read by owner. At a matching time, it refreshes assignments and
  exam data, validates document ownership, confirmation and deletion state, and
  checks the local upload day against the earliest exam. A valid existing schedule
  can continue exam alerts through the last paper. Errors can retry twice within
  the selected minute. The persistent record of browser acceptance is local to
  that browser. The server history records Web Push attempts separately.
- src/components/StudyReminders.tsx keeps the three settings and test button.
  Saving broadcasts changes. Optional subscription failures leave local scheduling
  active. Permission prompts require an explicit user action.
- src/lib/studyPush.ts and public/study-reminders-sw.js use the registered worker,
  normal browser sound preferences, the existing icon, planner navigation and a
  supported action button. A browser Notification constructor is used when worker
  registration is unavailable. Local and push delivery share a timetable/date/slot
  tag, origin lock where supported and a cache entry written after display succeeds.
  A separate test tag never consumes a scheduled slot.
- supabase/functions/_shared/studyReminders.ts shares deterministic messages and
  eligibility with the preview and skips previously displayed local slots.
  supabase/functions/study-reminders/handler.js checks the current saved timing,
  bounds retries and expiry to the selected minute and keeps provider acceptance
  separate from receipt. The handler was syntax-checked locally, not deployed.
- Test changes are in src/components/StudyReminders.test.tsx,
  src/lib/studyReminders.test.ts, src/lib/studyWorker.test.ts,
  scripts/check-reminder-schedule.cjs and scripts/reminder-browser-fixture.tsx.
  STUDY_REMINDERS_SETUP.md contains release instructions.

## Browser test scope

The isolated Chrome fixture mounts the real reminder settings component, uses
the app scheduler and installed service worker, and supplies local database and
session fixtures. It clicks Send Test Notification and Save Reminder Settings.
Each of three tabs represents a separate upcoming timetable with Networks pending.
One keeps the planner mounted. Two unmount the component and navigate to dashboard
and tutor test routes. Another browser tab becomes active. The check reads Chrome's
registered notifications, including their tags, bodies and silent flags.

The first complete run found zero alerts at 19:27 IST, three at 19:28, and three
additional evening notifications at 19:29. Another run found all morning alerts
and two of three evening alerts at the 12-second check. That run ended before the
minute elapsed. Worker activation was then moved ahead of the delivery minute
and the test now polls for the expected individual tags within the selected minute.

This fixture does not sign into a production student account or mount the entire
Dashboard or AI Tutor. It tests the lifecycle that matters for delivery. Real
Windows banner visibility, audible sound, a minimized browser, suspended tabs,
and production Web Push with the website closed remain unverified. Chrome's
developer-protocol simulated pushes reached an activated worker after all app
tabs closed. They did not traverse a real push service.

## Release

Local scheduling needs the existing Supabase connection and the updated frontend
including the public worker at the origin root. No new migration or VAPID key is
needed for open-tab delivery. Run the checks and publish through the existing
hosting project. For a linked Vercel checkout the PowerShell commands are

~~~powershell
npm.cmd run lint
npm.cmd test -- --maxWorkers=4 --testTimeout=30000
npm.cmd run build
npx.cmd vercel deploy --prod
~~~

If the checkout is not linked, first use npx.cmd vercel link and select the
existing project. Only after separate approval, follow STUDY_REMINDERS_SETUP.md
for VAPID secrets, Edge Function deployment, registered devices, Vault and Cron.
Skip table installation on this project. The separate study-period guard is
not required for this frontend release. No Edge Function, Cron job, migration
or frontend deployment was run during this audit.

The browser needs an open signed-in StudyMate AI tab, notification permission,
network access and time to run during the chosen minute. Timer throttling, tab
suspension, clock changes, OS focus modes and notification preferences can affect
delivery. No custom audio or AI provider calls are used.

## Final verification on 29 December 2026

After worker reuse and activation changes, Chrome found zero notifications at
22:04:53 IST, all three morning tags at 22:05:01.648 and all three additional
evening tags at 22:06:01.510. Each body contained Networks and its 8 January
exam date. All six had silent=false. The test button also produced a separate
browser notification. The timed run exited successfully.

TypeScript and all 297 tests passed, including controlled consecutive dates,
changed schedules, display failures, duplicate suppression across local and push,
logout, rejected uploads and pending cleanup. The production build passed with a
large-chunk warning. Disposable PostgreSQL migration, RLS, due-device and duplicate
claim checks passed. Web Push signing and encryption passed locally.
