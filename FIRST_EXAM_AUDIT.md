# First examination cutoff and automatic reminders

This report supersedes the mixed-date planning and reminder category sections in PLANNER_AUDIT.md. The earlier workflow removed past and same-day papers before determining the deadline. That allowed later exams to restart preparation. Separate per-row preference checks and legacy notification flags also produced inconsistent results.

## Eligibility and evidence

The shared examPeriod function validates calendar keys before sorting the complete timetable. It returns the first and last dates, inclusive deadline, remaining whole calendar days and status. The original upload timestamp remains separate. The first open planning date cannot precede the upload or today. Invalid or incomplete inputs keep preference controls hidden until corrected. The close control on a rejected review returns to date editing without allowing confirmation. No inference is used for these decisions.

The controlled year-end test uses deliberately unsorted dates and two papers on the first day. It checks both a new upload and a previously saved upload for every date below. All cases passed. The deadline stays 28 December 2026.

| Local date | Days | Result |
|---|---:|---|
| 24 Dec | 5 | Normal |
| 25 Dec | 4 | Triage |
| 26 Dec | 3 | Triage |
| 27 Dec | 2 | Triage |
| 28 Dec | 1 | Triage |
| 29 Dec | 0 | Your Examinations Start Today |
| 30 Dec through 2 Jan inclusive | 0 | Examination Period Has Already Started |
| 3 Jan | 0 | Examination Dates Have Passed |

React tests in src/pages/plannerInteraction.test.tsx exercised date editing, manual confirmation, refocus and saved plans. They checked rendered headings and the absence of selectors, generation controls, triage and new reminder settings. The mixed manual case also asserted zero uploads and zero confirmation RPC calls. Direct generation and persistence tests verified that calling the underlying functions could not reopen planning. Word, PDF, scan and PNG extraction fixtures exercised the expired-date check. A real PDF was generated and parsed. Scan and image tests used supplied OCR text. Live recognition and production writes were not tested.

The disposable PGlite test accepted writes before the first exam. Once the first exam arrived, it rejected new JSON plans, normalized plans, pending tasks and new reminder opt-ins while permitting timing edits for an existing opt-in. It rechecked the following day with a later exam still pending. The trigger uses the database clock, full owner-scoped timetable and device-reported timezone. This SQL is pending approval. The browser timezone is not an independently verified location.

## Delivery evidence

Enable, morning time and evening time are the only student preferences. The zone is detected on save. The generator ignores legacy flags. Before the first exam it sends daily or triage guidance and applicable pending work. From the first exam through the last, only exam information is eligible. The preview uses the same local-date generator. No new timetable, subscription or delivery-history deletion was needed.

On 29 December 2026 an isolated headless Chrome session used synthetic Networks assignments, the shared due check and the real worker notification API. The morning slot was scheduled for 16:09 IST and read back at 16:09. The evening slot was scheduled for 16:10 IST and read back at 16:10. These deliberately adjacent slots tested both paths without changing student settings. Browser notification records showed morning study guidance and evening pending work. DevTools-injected pushes were read back with another module active, another tab selected and after closing and reopening the origin tab. This does not establish visible OS banners or live provider delivery. Consecutive dates and timing changes were tested with controlled clocks only.

Read-only linked project inspection found one enabled preference, zero active devices, zero delivery records, zero matching Cron jobs and no scheduled reminder Edge Function, expected Vault entries, pg_net, STUDY_ secret names or local VAPID public key. The proposed every-minute Cron frequency fits the 15-minute window. The local fallback requires an open planner. Hosted background delivery remains unavailable.

## Verification

- npm.cmd run lint passed, running tsc --noEmit.
- npm.cmd test -- --maxWorkers=4 --testTimeout=30000 --silent=false passed 270 tests across 33 files. The 100-regeneration test observed no provider or network calls.
- npm.cmd run build passed with a chunk-size warning.
- node scripts/test-study-period-db.cjs passed with disposable PGlite.
- node scripts/test-study-notifications.cjs --scheduled passed in Chrome.
- node --check supabase/functions/study-reminders/handler.js passed. The function was not deployed.

## Changed files

- src/pages/ExamPreparationPage.tsx
- src/pages/plannerInteraction.test.tsx
- src/lib/examPreparation.ts
- src/lib/plannerActivity.ts
- src/lib/plannerActivity.test.ts
- src/lib/plannerAudit.test.ts
- src/lib/studyPlanGenerationPolicy.ts
- src/lib/studyPlanGenerationPolicy.test.ts
- src/lib/studyScheduler.ts
- src/lib/studyReminders.test.ts
- src/lib/supabase.ts
- src/services/ai/examStudyPlanPersistence.ts
- src/services/ai/examStudyPlanPersistence.test.ts
- src/services/ai/examTimetableService.test.js
- src/components/StudyReminders.tsx
- src/components/StudyReminders.test.tsx
- supabase/functions/_shared/examPeriod.ts
- supabase/functions/_shared/studyReminders.ts
- supabase/functions/study-reminders/handler.js
- supabase/migrations/20261229000100_guard_study_period.sql
- scripts/test-study-period-db.cjs
- scripts/test-study-notifications.cjs
- STUDY_REMINDERS_SETUP.md
- FIRST_EXAM_AUDIT.md

## Rollout

Follow [the deployment guide](./STUDY_REMINDERS_SETUP.md) after approval. Skip the existing reminder-table migration. Configure secrets, deploy the function and updated client, verify timezone forwarding, then selectively install only the guard SQL. Verify a due test device before enabling Cron. No hosted configuration, student records or deployment was changed during this audit.
