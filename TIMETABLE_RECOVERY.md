# Timetable verification and cleanup

## Read-only production evidence

The linked project contained a single matching fingerprint for document
`9ebec928-8f27-49e9-8e39-c9fc1827dfdc`, uploaded 29 December 2026 at 12:06 IST.
It is an extracted, unconfirmed PDF. The registered key under
`exam-timetables/<owner>/9ebec928-8f27-49e9-8e39-c9fc1827dfdc/` ends in
`4356a394-886c-4abd-91e4-42b9cf509025-5th%20sem%20BE%20CSE%202nd%20CIE%20TT.pdf`.
The only object in that folder has the same prefix and ends in
`4356a394-886c-4abd-91e4-42b9cf509025-5th sem BE CSE 2nd CIE TT.pdf`.
Its owner and timetable metadata match. Its recorded size is 167,285 bytes.
The owner UUID is omitted for privacy. The original bytes were not downloaded from production.

Deletion was requested at 16:04 IST. Storage completion is null. There are zero
related confirmed exams, plans, tasks, reminder preferences and delivery history rows.
The 89 extracted rows have blank examination dates. No extraction error was recorded.
An unedited review would fail date validation. Edited dates from a failed confirmation
cannot be reconstructed from that snapshot.

The old code encoded the filename before upload. URL-based Storage calls resolved
spaces, while the client saved its encoded request key. The hosted confirmation
RPC checks literal equality against storage.objects. Deletion used the encoded
value in a JSON array and its subsequent URL check still found the object.
The old queue had a manual button with no automatic retry loop. There is no
confirmation or cleanup Edge Function. The browser uses the authenticated SQL RPC
and the app uses /api/exam-timetable-delete with the student's token.

The path defect is reproducible and prevents confirmation and cleanup. The quoted
generic message came from a broad pre-RPC catch, which also covered repeated file
validation and fingerprint lookup. Historical browser requests and hosted logs
were unavailable. The precise exception which triggered that message is unknown.

## Changed files

- src/pages/ExamPreparationPage.tsx and src/pages/plannerInteraction.test.tsx
- src/services/ai/timetableOriginal.js and timetableOriginal.test.js
- src/services/ai/examTimetableService.js
- src/services/ai/examTimetableDeletionService.js and examTimetableDeletionService.test.js
- src/lib/timetableCleanup.ts and timetableCleanup.test.ts
- supabase/functions/study-reminders/handler.js
- supabase/migrations/20261229000200_guard_pending_timetable_cleanup.sql
- scripts/test-timetable-storage.cjs and scripts/test-timetable-cleanup-db.cjs
- TIMETABLE_RECOVERY.md

## Workflow

New files use an owner/document/UUID.extension key. The original filename stays
in metadata. Upload validation and SHA-256 use the original file. OCR and page
rendering remain separate. Resume review loads saved extracted rows without
reprocessing. Confirmation validates the entire local exam period, rereads the
owned active document by ID, downloads the private original directly, compares
SHA-256, and conditionally corrects legacy keys before the existing locked RPC.
It verifies saved examination IDs, preferences and document status. Recoverable
failures keep the open review. Refresh restores saved extraction data only.
Restoration requires matching original bytes for an existing fingerprint.
Malformed, ambiguous or out-of-folder keys fail closed.

Deletion checks the user, document and exact path, records the pending state,
then removes the original using the literal key. No separate OCR objects were
found. A missing object can complete the Storage step. A failed check leaves
cleanup pending. The existing deletion RPC verifies absence and applies existing
retention rules. Pending documents are excluded by the existing due-device query.
The handler also rechecks pending flags before dispatch. The SQL guard serializes
exam, plan, task and enabled reminder writes against deletion.

A new deletion or manual Retry Cleanup arms retries in this browser at intervals
of 5 seconds, 30 seconds and 2 minutes. The document must still be pending.
Timers require the signed-in Exam Preparation module to be mounted. Refresh
resumes from local storage. Without local storage, use the manual button. No
scheduler is needed. Older pending rows require one manual retry. The server
coalesces concurrent same-process requests. Across instances the conditional
updates and RPC checks protect the data. An overlapping request may need a refresh.

## Verification

- npm.cmd run lint passed (tsc --noEmit). npm.cmd run build passed with a chunk size warning.
- npm.cmd test -- --maxWorkers=4 --testTimeout=30000 passed 288 tests.
  Coverage includes file validation, PDF text and OCR branches, review after
  refresh, blocked exam periods, restoration, mismatch, ownership, retries,
  concurrent deletion, pending-only enforcement and isolation. Format-specific
  hashing fixtures are synthetic. There was no full live upload for every format.
- node scripts/test-timetable-storage.cjs passed in isolated Chrome with the
  installed Supabase SDK against local HTTP fixtures. Reproduced encoded JSON
  deletion failure, checked downloaded bytes with and without the selected File,
  legacy normalization and opaque upload and removal. No signed link is used
  by confirmation. Expiry was not separately tested against hosted Storage.
- node scripts/test-timetable-cleanup-db.cjs passed using PGlite installed in
  the existing temporary studymate-push-validation directory. It ran the repository
  RPCs on disposable tables, reproduced the SQL mismatch, confirmed twice with
  one exam, rejected pending writes and premature deletion, then completed cleanup.
  This does not test hosted RLS or a live user's session.
- No inference calls are used in verification, confirmation, cleanup, eligibility,
  planning or reminder generation. Extraction and explicit reprocessing remain separate.

## Release and recovery — approval required

No production changes have been executed. After explicit approval, verify the CLI
is linked to the intended project. Apply only this transaction, then deploy the
app and its API together. For the existing Vercel project use PowerShell and
select the existing project and team during linking. Do not create a project.

```powershell
supabase.cmd db query --linked --file supabase/migrations/20261229000200_guard_pending_timetable_cleanup.sql
npm.cmd run build
npx.cmd vercel link
npx.cmd vercel deploy --prod
```

The targeted SQL command does not update CLI migration history. Record the release
in the project's migration process. Do not run a general db push or repair history.
No new bucket, policy, key or cleanup job is required. The reminder handler is
independent of upload and cleanup. Only if separately approved and the existing
reminder secrets and custom scheduler authentication are configured, publish it with

```powershell
$ref = (Get-Content -Raw supabase/.temp/project-ref).Trim()
supabase.cmd functions deploy study-reminders --project-ref $ref --no-verify-jwt
```

That handler checks x-study-cron against STUDY_CRON_SECRET. Do not activate a job.

Before destructive recovery, confirm approval for the single ID and object listed
above, including its 89 extracted rows. Recheck the ownership, path, pending status
and dependency counts. Stop if they changed. As the owning student open Exam
Preparation → Uploaded Timetables → Pending timetable cleanup and click Retry
Cleanup for that PDF only. This deletes the file and document. It does not recover
the review. If the student wants to keep the file, leave the pending row alone.
Verify that exact document and object are gone and the queue clears. Never delete
Storage metadata with SQL. No re-upload is required for cleanup.

Before broad release, test a disposable authorized account with actual DOCX, text,
scanned and mobile-photo PDFs, JPG/JPEG, PNG and WEBP. Check browser network traffic,
authenticated readback, replay, expired links, concurrent deletion, hosted RLS and
absence of provider requests. No live deployment or end-to-end result is implied.
