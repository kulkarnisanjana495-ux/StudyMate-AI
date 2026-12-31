# StudyMate AI release checklist

Local candidate based on a1e2bc8. No release authorized. Run each block manually in PowerShell from the repository root only after approval. Stop on any failure.

## Scope and release gates

| Issue | Local change and evidence | Remaining acceptance test |
| --- | --- | --- |
| 1. Account deletion | Separate immutable quiz history IDs from active FKs. Isolated actor, student, ownership, history and quiz removal tests passed. | Disposable Auth accounts after backup, Storage and retention review |
| 2. Difficulty selection | Immediate loading and duplicate request guard. Three simulated rapid selections each sent one request. | Live edit, PDF and regenerate flows |
| 3. Marks | Shared academic depth and adaptive budgets. Prompt tests passed. | Compare real provider answers at each depth |
| 4. Shared PDF follow-ups | Guarded submission and refresh. Snapshot SQL tests passed for two identities, expiry, replay and revocation. Production lacked follow-up routines and deployed handler support at inspection. | Two real test accounts |
| 5. Performance | Route splitting, deduplication and concurrent reads. Local Question Paper Hub cold/warm readiness was 607/545 ms before and 519/471 after. Tutor was 486/442 before and 522/406 after. | Monitor Tutor cold start and real network latency |
| 6. Login back | Deterministic home navigation passed simulated flows. | Live session restoration and callbacks |
| 7. Responsive layouts | Corrected narrow grids and headers. No document overflow across 17 routes at nine widths. | Hardware keyboard, fullscreen and timer checks |
| 8. Admin enrollment | Trusted intent, verified identity and secret setup. Synthetic Google/GitHub and SQL proof checks passed. | Live OAuth, password and recovery |
| 9. PDF preparation | Worker packaging, automatic indexing and safe retries. Local Chrome and PostgreSQL results below. | Vercel preview, real Auth/Storage and live grounded answers |

## Issue 9 investigation

The literal student report omits the word "text". The stored fallback is "PDF text extraction failed. Check the file and retry." in api/pdf-learning/process.ts POST after a processing claim and an unclassified exception. The linked database had six ready and three failed records. All three failed rows had that exact message and a matching private object of the expected size. The bucket is private, PDF only, with a 50 MiB ceiling. StudyMate retains its 25 MiB limit. The claim and search RPCs and ownership policies exist. No production document content was read.

The reproducible packaging fault is in server/pdfLearning/pdfProcessing.ts extractPdfPages. Node PDF.js 6.4.299 dynamically imports ./pdf.worker.mjs unless a handler is registered. Only the timetable endpoint explicitly packaged it. In an isolated copy of the baseline module without its adjacent worker, a valid one-page PDF failed with "Setting up fake worker failed" and a missing module. The baseline endpoint returned 500 and saved the exact fallback. The revised handler returned 200 on the same input, one page and one chunk. A regression test invalidates the dynamic worker URL and verifies both Vercel asset declarations. Live Vercel logs and the deployed filesystem were unavailable, so the original production exception remains unconfirmed.

The browser validates and uploads binary data directly to private Storage with a user session and no upsert. The same-origin processing POST sends only the document ID and refresh flag. Vite routes it to the Node handler during development. The production target is a Vercel Node function. Browser worker CSP, route splitting, Supabase Edge runtimes and the Word timetable validator do not perform this extraction. A static ESM import registers the matching server worker for extraction and answer rendering. Both functions include the asset. Extraction copies binary views safely, releases failed tasks, normalizes text and preserves page numbers and Unicode chunk boundaries. Ordinary preparation uses no model. The index uses PostgreSQL full-text search and a GIN index, with no embedding step. Original-page figures render at question time. The answer endpoint retrieves owner-scoped evidence and invokes pdf-rag-v2. No additional processing Edge Function is involved.

Uploads now start preparation automatically. Stage timings and sanitized error categories avoid document text, credentials and raw database errors. The processing claim protects against concurrent retries. A ready result is reused unless refresh is explicitly requested. Partial chunks are cleared after a fresh claim. A lost status response cannot trigger deletion of a successfully saved index. An interrupted claim can be retried after 15 minutes. Existing failed uploads should use Retry text extraction, without uploading again. Do not bulk reindex. The 60-second server budget remains a practical limit for complex files.

## Issue 9 measurements and evidence

Chrome used the production frontend at 375 and 1366 pixels, the real Node handlers and PDF.js, and PGlite with the migration's actual claim, chunk, RLS and search SQL. Browser Auth, Storage transport, document/history adapters and Edge generation were fixtures. The synthetic answer adapter checked that selected evidence contained the expected text. Both runs showed page 2, opened the signed-link fixture at #page=2, and saved two answered turns. A different database identity saw neither document nor chunks. The desktop test injected an indexing failure (500), retried to 200 with two chunks and only one upload. Empty input was rejected. The viewer test verifies navigation, not native viewer pixels on a physical phone.

| Stage | Local measurement |
| --- | --- |
| File selection through intercepted upload | 102 ms |
| Download from adapter | 5 ms |
| Two-page text extraction including page processing | 84 ms |
| Chunking | Under 1 ms |
| Index phase including database insertion and GIN | 50 ms, of which insertion and GIN took 35 ms |
| Ready status update | 4 ms |
| Selection through ready response | 336 ms |
| First and follow-up answer handlers with synthetic generation | 141 and 35 ms |

A separate synthetic 100-page run produced 300 chunks. First extraction before/after was 1403/406 ms, subsequent runs 363/356 and 289/293 ms. First chunking was 0.71/0.77 ms. First one-page figure rendering and analysis was 262/208 ms. Worker loading moved into module startup, outside this extraction timer. These are individual local observations, not a production speed guarantee. The broken-package baseline never reached indexing or Q&A, so downstream before times are unavailable.

Covered single and multi-page study text, synthetic textbook and exam material, columns, code, formulas, Unicode, figures, a mixed image/text file over 20 MiB, password protection, corruption, empty files, access rejection and retries. Image-only files retain visual questions and an OCR warning, with zero fabricated text chunks. No new OCR service. No existing document needs conversion or mandatory reindexing. Isolated index rollback, ownership, previous answer retention and snapshot tests passed. No live provider calls or real student writes. AI Tutor and Question Paper Hub upload code and Word-only timetables were unchanged. Their live upload paths still require preview smoke testing.

## Local verification

1,111 Node tests and 321 Vitest tests passed (1,432 total, zero failures). Five new automated cases are in tests/pdfWorkerRelease.test.ts. Standalone browser and database suites are additional. TypeScript, targeted ESLint on 36 files, cached Deno checks for all three release functions and Vite build passed. Large chunk warnings remain. Vite emitted browser worker assets. Verify the Node worker artifact on preview separately.



Use the existing build environment and Chrome. For a clean checkout, these optional isolated tools support the standalone checks.

```powershell
npm.cmd install --prefix node_modules/.cache/diagram-pg --no-save --ignore-scripts --no-fund --no-audit @electric-sql/pglite@0.6.4
npm.cmd install --prefix node_modules/.cache/apt-browser --no-save --ignore-scripts --no-fund --no-audit playwright-core@1.66.1
npm.cmd run lint
npm.cmd test
npm.cmd run build
node --import tsx tests/pdfUploadBrowser.mjs
node --import tsx tests/pdfUploadBrowser.mjs --retry
$env:NODE_PATH=(Resolve-Path node_modules/.cache/diagram-pg/node_modules).Path
node tests/checkReindex.cjs
foreach ($test in 'adminSecretIntegration','quizAccountDeletion','pdfSnapshotIntegration','releaseBrowser','releaseResponsive') {
  node "tests/$test.mjs"
  if ($LASTEXITCODE) { throw $test }
}
```

The standalone tests use synthetic identities and local fixtures. Browser requests are intercepted. Confirm production-equivalent provider behavior separately.

## Exact file manifest and Git steps

Check the staged index is initially empty and review all changes. Verify the integration branch is not configured for automatic production deployment before pushing.

```powershell
if ((git branch --show-current) -ne 'integration/studymate-final') { throw 'Wrong branch' }
git status --short
git diff --cached --exit-code
if ($LASTEXITCODE) { throw 'Review existing index' }
$files = @(
  'api/pdf-learning/answer.ts'
  'src/App.tsx'
  'src/components/OAuthButtons.tsx'
  'src/components/aiTutor/TutorClarificationCard.tsx'
  'src/components/rag/StudyAnswer.tsx'
  'src/pages/AITutorPage.tsx'
  'src/pages/AdminSignupPage.tsx'
  'src/pages/AuthCallbackPage.tsx'
  'src/pages/LiveQuizArenaAdminLayout.tsx'
  'src/pages/LiveQuizArenaStudentDashboardPage.tsx'
  'src/pages/LoginPage.tsx'
  'src/pages/QuestionPaperHubPage.tsx'
  'src/pages/SignupPage.tsx'
  'src/pages/VerifyEmailPage.tsx'
  'src/services/aiTutor/aiTutorService.ts'
  'src/services/auth/authService.ts'
  'src/services/profile/profileService.ts'
  'src/services/questionPapers/questionPaperService.ts'
  'supabase/functions/admin-auth/index.ts'
  'supabase/functions/ai-tutor/answerGeneration.ts'
  'supabase/functions/ai-tutor/ragPipeline.ts'
  'supabase/functions/pdf-rag-v2/handler.ts'
  'supabase/functions/_shared/academicDepth.ts'
  'supabase/migrations/20261231120000_preserve_quiz_history_on_account_delete.sql'
  'supabase/migrations/20261231121000_admin_secret_storage.sql'
  'tests/academicDepth.test.ts'
  'tests/adminSecretIntegration.mjs'
  'tests/pdfSnapshotIntegration.mjs'
  'tests/quizAccountDeletion.mjs'
  'tests/releaseBrowser.mjs'
  'tests/releaseResponsive.mjs'
  'api/pdf-learning/process.ts'
  'server/pdfLearning/pdfProcessing.ts'
  'src/pages/PdfLearningPage.tsx'
  'src/services/pdfLearning/pdfLearningService.ts'
  'src/services/pdfLearning/questionService.ts'
  'vercel.json'
  'tests/pdfWorkerRelease.test.ts'
  'tests/pdfUploadBrowser.mjs'
  'RELEASE_READINESS.md'
)
git add -- $files
if ($LASTEXITCODE) { throw 'Staging failed' }
git diff --cached --check
if ($LASTEXITCODE) { throw 'Review diff' }
git diff --cached
```

After review and separate authorization for publishing the branch, run

```powershell
git commit -m "Protect quiz history and repair admin enrollment, shared PDF follow-ups and module loading"
if ($LASTEXITCODE) { throw 'Commit failed' }
git push origin HEAD:integration/studymate-final
```

## Database gate

Issue 9 needs no new migration, Edge deployment, environment variable or secret. The pre-existing refresh_pdf_index(uuid,jsonb) routine and version record were absent remotely. The first file below supplies that optional ready-document refresh feature only. It is independent of ordinary extraction. Review it with the other three earlier release targets. If deploying only the upload fix, skip SQL and Edge deployment. For the consolidated release, recheck all four targets before using the following transaction.

Require a tested encrypted backup and restore plan for database including Auth, separate Storage bytes and ownership inventory, prior function artifacts, prior Vercel deployment ID, and current grants, triggers, constraints and RPC definitions. Recheck live catalog and migration history for drift. Stop if any target has since been applied, the permanent deletion routine changed, or the admin storage RPC already exists. Never replay historical bundles or duplicate the admin RPC from reconciliation. Schedule a maintenance window for FK locks. Review UUID retention policy before allowing deletions.

Use authenticated libpq PG environment settings for the existing project with verified TLS and psql installed. Verify the connection details against the project dashboard. This targeted transaction does not record Supabase migration history. Archive applied file hashes and transaction outcome. Reconcile history separately with approval.

```powershell
$ref = 'zsbtxwiumftuknheynrh'
if ((Get-Content -Raw supabase/.temp/project-ref).Trim() -ne $ref) { throw 'Wrong linked project' }
if (!(($env:PGHOST -eq "db.$ref.supabase.co") -or ($env:PGHOST -like '*.pooler.supabase.com' -and $env:PGUSER -eq "postgres.$ref"))) { throw 'Verify PG target' }
if ($env:PGSSLMODE -ne 'verify-full') { throw 'Verify server certificate first' }
$plan = @(
  'supabase/migrations/20261228090000_refresh_pdf_index.sql'
  'supabase/migrations/20261230120000_pdf_snapshot_followups.sql'
  'supabase/migrations/20261231120000_preserve_quiz_history_on_account_delete.sql'
  'supabase/migrations/20261231121000_admin_secret_storage.sql'
)
Get-FileHash -Algorithm SHA256 -Path $plan
psql -X -v ON_ERROR_STOP=1 --single-transaction -c "SET LOCAL lock_timeout='5s'" -f $plan[0] -f $plan[1] -f $plan[2] -f $plan[3]
if ($LASTEXITCODE) { throw 'Stop and inspect transaction status' }
```

Verify refresh_pdf_index owner isolation, both snapshot RPCs, admin storage service-only grants, history guards, parent cascade and deletion RPC before continuing. For an eligible Auth account, inventory owned objects, resolve retention and ownership through supported Storage APIs, then use Supabase Auth administration. Do not edit Storage metadata directly. Reassign mandatory business ownership first. Do not test deletion on real users.

## Backend then frontend

Preserve existing JWT configuration and secrets. Confirm the CLI bundles shared imports for PDF RAG. Stop on any bundling or authorization error.

```powershell
foreach ($fn in 'admin-auth','pdf-rag-v2','ai-tutor') {
  supabase.cmd functions deploy $fn --project-ref zsbtxwiumftuknheynrh --use-api
  if ($LASTEXITCODE) { throw $fn }
}
supabase.cmd functions list --project-ref zsbtxwiumftuknheynrh
```

Verify the existing Vercel project link and domains. Decline any project creation prompt. Use the Git preview if automatic deploys are enabled. Otherwise run

```powershell
npx.cmd vercel deploy
```

On the approved preview with disposable accounts verify Google, GitHub and password enrollment, interrupted registration, secret verification and rejection of student access. Test two students with editable, revoked, expired and read-only shares. Check PDF grounding, provider output at each marks level, repeat-click requests, navigation and real phone keyboard, fullscreen and timers. Verify the Word-only planner and paper access. Only after sign-off, use the existing production pipeline or manually run once from a clean reviewed checkout

```powershell
npx.cmd vercel deploy --prod
```

For the PDF preview gate, confirm the Vercel process and answer artifacts contain the 6.4.299 worker and the correct platform canvas dependency. Use disposable authorized test accounts. Confirm a real upload, a single ready record, searchable pages, two grounded answers, page navigation and rejection of cross-user reads. Verify the previous library and conversations still open. If processing fails, use the server stage, category and status fields. Never log file contents or tokens.

## Rollback

For an upload-only rollback restore both Node endpoints, worker packaging and frontend together through the previous Vercel deployment. Preserve Storage bytes, documents, question history and indexes. Retry only failed records after a corrected release.

Stop affected writes and account deletions. Restore the prior Vercel deployment with the existing project's Rollback control. Redeploy the captured prior function sources with their original configs. An SQL failure before commit rolls back the transaction. After commit preserve new credentials, messages and history. Use a reviewed compensating migration only after checking for orphan historical IDs and new writes. Restoring old FKs blindly can fail and restore the original deletion bug. Recover lost data from a verified backup in isolation and reconcile writes before any authorized production restore. Never reset production.
