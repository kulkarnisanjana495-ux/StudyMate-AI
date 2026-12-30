# StudyMate AI planner audit, 29 December 2026

## Release decision

The local application passes the automated checks below. Production background reminders are unavailable. The linked Supabase project matches the frontend project. Only metadata, deployment lists, secret names and aggregate counts were inspected remotely. No records, migrations, jobs, secrets or deployments were changed. No live student documents were submitted.

## Evidence and results

PASS applies only to the scenario in that row. The automated React and persistence tests use test doubles for authentication, network and Supabase. Browser tests used isolated headless Windows Chrome. NOT VERIFIED means the required environment or observation was unavailable.

| Feature | Prior behavior and cause | Change or retained behavior | Scenario and expected result | Observed result | Status |
|---|---|---|---|---|---|
| Word | DOC and DOCX already used authenticated extraction | Retained ownership checks and added date review | Test DOC extraction and DOCX table parsing should preserve subject and date | Service fixtures passed | PASS |
| PDF | Picker, validator and service restricted input to Word | Enabled existing PDF path with MIME, signature and owner checks | Generate a PDF, parse the table, preserve the original date | Computer Networks, 14 December 2026 extracted | PASS |
| Scan and image | Server discarded client OCR text for saved documents | Use OCR only after saved object verification | Supply scanned PDF and PNG fixtures with OCR text, keep expired date for review | Both returned 14 December 2026 | PASS |
| Live OCR | Previously blocked | Existing PDF.js and Tesseract paths enabled | Real photographed and scanned uploads should reach confirmation | No end-to-end live OCR upload observed. Recognition accuracy and language asset availability remain unverified | NOT VERIFIED |
| Manual | Rejected today and every mixed timetable | Separate invalid, past, current and future, require date review when appropriate | Manual entry, blank fields, duplicate names, saved review and owned confirmation | Validation and React storage/RPC tests passed | PASS |
| Expired | Generic ended state with no recovery | Block all-past confirmation and generation. Offer upload, manual entry or correction as a new copy | Open expired saved timetable, edit dates, verify no write or reminder switch | React test passed, original retained | PASS |
| Mixed | Earliest historical date blocked generation, rendering and the save validator | Use earliest uncompleted future exam consistently | 2 ineligible and 4 future records should yield 20 slots | 20 assignments, no past or current exam assigned. Mixed persistence fixture passed | PASS |
| Today | Same-day paper blocked future planning | Show revision and known times, retain optional exam-day alerts | Today alone gives zero days, today plus future allows preparation | Policy, worker message and React rollover tests passed | PASS |
| Ambiguous dates | Numeric dates could be accepted as day-first without a warning | Mark ambiguous parser output low confidence, require extracted-date review and highlight distant years | Invalid dates, missing year, 04/05/2027 | Invalid input rejected and ambiguous row flagged | PASS |
| OCR year accuracy | A plausible wrong year can survive extraction | Require comparison with original before confirmation | Detect every plausible OCR error | Human confirmation still required | NOT VERIFIED |
| Mode and rollover | Old cutoff persisted after first sitting | Recompute on local date change and refocus | 0 ended, 1/2/3/4 triage, 5/10 normal | All boundaries passed, including reload and midnight transitions | PASS |
| Allocation | Existing deterministic weighted scheduler | Retained two-subject cap, coverage first and earlier exam tie ordering | Change difficulty then preparation, preserve completed work, verify capacity | Frequency increased in both steps. 12 subjects in 5 days yielded 10 slots and 2 uncovered IDs | PASS |
| Summary | Historical representatives could affect counts | Use eligible subjects and unique subject per displayed day | Match day rows exactly | 7 + 6 + 5 + 2 = 20 | PASS |
| Assessment | Existing dialog, conditional save and click lock | Retained completion flow and historical dashboard counts | Cancel, retry, commit once, mark missed, regenerate | React and save tests verified feedback, date, status and no duplicate completion | PASS |
| PDF download | Original period could include past work | Export current rows and remaining date range. Keep historical outcomes in progress data | Parse normal and emergency PDF bytes, check totals, groups and absence of timings | PDF.js text assertions passed | PASS |
| Reminder generation | Past or today's earliest exam prevented later study guidance | Use future window, combine today and tomorrow alerts, add category and dated subjects, exclude completed duplicates | India and New York, 31 Dec and 1 Jan, 08:00 changed to 09:00, evening 19:00 | Old slot suppressed, new slot and preview matched, unique daily keys | PASS |
| Reminder preferences | Open tabs could hold older saved settings | Check latest saved preference before scheduled local display | Simulated save, remount, disable and updated progress | UI tests passed with mocked database | PASS |
| Real browser API | Permission alone was inconclusive | Tested active worker and browser registration | Immediate test and timed local guidance using real wall clock | Chrome getNotifications returned the requested test and Networks at 11:28 IST on 29 Dec. Timed harness used shared logic and synthetic assignments | PASS |
| Worker lifecycle | Delivery outside planner needed separate checks | Exercised real worker with DevTools push injection | Another module, other tab selected, closed origin tab, duplicate tag | One study-module notification, study-background-tab and study-closed retrieved after reopen | PASS |
| Database and signing | Existing SQL and Web Push implementation | Tested in disposable PGlite and local Web Push library | RLS, due devices, simultaneous claims, signing and encryption | Isolation passed, one claim accepted and one denied, encrypted payload built | PASS |
| Production background delivery | Missing function, device registrations, secret configuration and Cron | Code ready for separately approved deployment | Active scheduler, subscription and delivery history | No deployed study-reminders function, no matching job, no active devices or delivery records | FAIL |
| Real external delivery | Local checks cannot establish provider delivery | No live push trigger | OS banner visibility, minimized or quit browser, next-day observation, real provider after tab close | No direct observation | NOT VERIFIED |
| Hosted persistence | Production data deliberately left untouched | Read-only inspection plus local fixture tests | Live upload, confirmation, assessment and cross-device readback | No authenticated end-to-end production writes performed | NOT VERIFIED |
| AI consumption | Deterministic planner already had a stress test | Kept generation local | 100 consecutive refresh/regeneration cycles plus preference and triage repeats | No fetch or provider calls in the instrumented test. No provider billing records queried | PASS |

## Reproduced timetable

Original upload 25 December 2026. Local planning date 29 December. Past paper 27 December, revision paper 29 December. Future papers Web on 8 January 2027, Math on 9 January, English on 10 January, Networks on 11 January. The before run returned ten empty days. After correction the common last preparation day is 7 January.

| Date | Before | After |
|---|---|---|
| 29 Dec | Empty | Web, Networks |
| 30 Dec | Empty | Web, Math |
| 31 Dec | Empty | Networks, English |
| 1 Jan | Empty | Web, Math |
| 2 Jan | Empty | Web, Networks |
| 3 Jan | Empty | Networks, Math |
| 4 Jan | Empty | Web, Math |
| 5 Jan | Empty | Web, Networks |
| 6 Jan | Empty | Math, English |
| 7 Jan | Empty | Web, Networks |

The scheduler reserves coverage, then distributes integer occurrences using increasing marginal cost proportional to (2m − 1) divided by subject weight for occurrence m. Internal weights are twice the sum of difficulty and preparation-need ranks. They are never displayed in the planner. Web (Difficult, Beginner) had weight 12, Networks (Medium, Beginner) 10, Math (Medium, Intermediate) 8 and English (Easy, Well Prepared) 4. The sum is 34. Proportional references for 20 slots are 7.06, 5.88, 4.71 and 2.35. Counting the actual rows gives 7, 6, 5 and 2. Fixed outcomes, daily limits and coverage can change proportions. Each displayed day contains two different subjects. Triage uses the existing whole-day groups, with shared days counted once. When a first sitting arrives, later eligible exams open a new preparation window. The student can generate a new regular plan without rewriting earlier outcomes.

## Verification commands

- npm.cmd run lint ran tsc --noEmit successfully. The project has no separate ESLint check in that script.
- npm.cmd test -- --maxWorkers=4 --testTimeout=30000 --silent=false passed 250 tests across 33 files.
- npm.cmd run build completed. Vite reported a nonblocking large-chunk warning.
- node scripts/test-study-notifications.cjs --scheduled exercised the real-time local test. A subsequent run without the flag also verified the inactive tab.
- node scripts/test-study-push-db.cjs used disposable PGlite and web-push 3.6.7 from temporary test dependencies. No hosted schema was touched.

## Background rollout, only after approval

The linked project already has study_reminder_preferences, study_push_devices, study_reminder_history and due_study_devices(). One preference is enabled. The named Cron job and both expected Vault entries are absent. No STUDY_ backend secrets were found and the local .env lacks VITE_STUDY_VAPID_PUBLIC_KEY. Do not push migrations or repair migration history. No new migration is required by this patch. Confirm the deployed claim_study_event signature and RLS against the existing SQL before rollout.

The planner fallback requires an open page, browser permission and an active browser. The Edge Function checks 15-minute delivery windows with per-student, timetable, device, date and slot keys. The existing SQL permits up to three attempts for retryable or stale claims. The worker suppresses repeated tags. A one-minute Cron interval is intended. Exact delivery times, DST gaps, OS suppression and offline devices remain platform limitations. The test button uses the browser API directly. It does not validate Cron.

Use the linked project only. The commands below are for a future approved release. Deploy the changed authenticated API and frontend through the existing hosting process, including the root service worker. Use an existing VAPID pair if available. Generate once only if absent and store securely. Do not put private values in frontend configuration.

~~~powershell
$project = (Get-Content supabase/.temp/project-ref -Raw).Trim()
$db = Read-Host 'Existing Supabase PostgreSQL URI without password, with sslmode=require'
$contact = Read-Host 'Monitored VAPID contact email'
$vapid = (npx.cmd --yes web-push@3.6.7 generate-vapid-keys --json | Out-String | ConvertFrom-Json)
$cronSecret = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
if (!$vapid.privateKey -or !$vapid.publicKey -or !$cronSecret) { throw 'Key generation failed' }
~~~


```powershell
$secretFile = New-TemporaryFile
try {
  @(
    "STUDY_VAPID_PUBLIC_KEY=$($vapid.publicKey)"
    "STUDY_VAPID_PRIVATE_KEY=$($vapid.privateKey)"
    "STUDY_VAPID_SUBJECT=mailto:$contact"
    "STUDY_CRON_SECRET=$cronSecret"
  ) | Set-Content -LiteralPath $secretFile.FullName -Encoding ascii
  supabase.cmd secrets set --env-file $secretFile.FullName --project-ref $project
  if ($LASTEXITCODE) { throw 'Secret installation failed' }
} finally {
  Remove-Item -LiteralPath $secretFile.FullName
}
supabase.cmd functions deploy study-reminders --project-ref $project --no-verify-jwt --use-api
```

The function authenticates POST requests with x-study-cron instead of a user JWT. An unauthenticated POST must return 403. No user IDs or notification content are accepted from callers. Never put the scheduler secret in the browser.

### 4. Build the frontend and register devices

Keep VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY as currently configured. Set VITE_STUDY_VAPID_PUBLIC_KEY to the public key only in the existing frontend hosting environment. For a local build in this shell run

```powershell
$env:VITE_STUDY_VAPID_PUBLIC_KEY = $vapid.publicKey
npm.cmd run lint
npm.cmd test
npm.cmd run build
```

Publish dist through the existing frontend deployment workflow. Confirm /study-reminders-sw.js returns JavaScript and /study-icon.svg returns an SVG. Both must be reachable at the origin root without sign-in or HTML rewrites. Open a saved timetable, enable reminders, save settings and use Send Test Notification. Register each new browser explicitly. Confirm the device shows registered. After logout the binding is cleared and the subscription is disabled. Reopen reminders when signing back in on a previously opted-in device.

### 5. Test the protected function before scheduling

Use a test student and a due saved reminder. This command can send actual notifications to all due registered devices.

```powershell
$url = "https://$project.supabase.co/functions/v1/study-reminders"
Invoke-RestMethod -Method Post -Uri $url -Headers @{'x-study-cron'=$cronSecret} -ContentType 'application/json' -Body '{}'
```

Repeat once and check the delivery history for duplicate prevention. An accepted response means push service acceptance. Check the target device separately. Test in a different module, after closing the StudyMate tab, and with the browser closed on each target platform.

### 6. Activate Cron only after verification

Enable pg_cron and pg_net on the existing project. In Supabase Vault, add study_function_url with the exact value of $url and study_cron_secret with the same 64-character secret used for STUDY_CRON_SECRET. Use secure admin input. Never place secret literals in cron SQL. Run the following once.

```powershell
psql.exe --dbname=$db -v ON_ERROR_STOP=1 -f scripts/study-reminders-cron.sql
Remove-Variable vapid,cronSecret
```

## Additional infrastructure findings

Read-only catalog inspection confirmed RLS enabled on all three reminder tables and a five-argument claim_study_event function. The cron.job catalog exists. pg_net was absent. Before job activation, an authorized administrator must enable pg_net on the existing project. The selective SQL command is shown below for review only.

~~~sql
create extension if not exists pg_net;
~~~

## Files changed during this audit

- src/pages/ExamPreparationPage.tsx
- src/pages/plannerInteraction.test.tsx
- src/lib/examPreparation.ts
- src/lib/studyScheduler.ts
- src/lib/studyPlanGenerationPolicy.ts
- src/lib/studyPlanGenerationPolicy.test.ts
- src/lib/plannerActivity.ts
- src/lib/plannerActivity.test.ts
- src/lib/studyPlanPdf.ts
- src/lib/plannerAudit.test.ts (new)
- src/services/ai/examStudyPlanPersistence.ts
- src/services/ai/examStudyPlanPersistence.test.ts
- src/services/ai/timetableDocumentExtractor.ts
- src/services/ai/timetableDocumentExtractor.test.ts
- src/services/ai/examTimetableService.js
- src/services/ai/examTimetableService.test.js
- src/services/ai/timetableRowParser.js
- src/components/StudyReminders.tsx
- supabase/functions/_shared/studyReminders.ts
- supabase/functions/_shared/reminderSnapshot.js
- scripts/test-study-notifications.cjs
- PLANNER_AUDIT.md (new)
