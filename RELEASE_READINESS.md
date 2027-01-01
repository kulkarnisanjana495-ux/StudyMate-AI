# StudyMate AI release readiness • 2027-01-01

**Local candidate only. Production changes require approval.** Working branch integration/studymate-final at 444f6ef. GitHub reported a successful production deployment of main dd23138badfd9423bf9e916cce1cf46027168f68. The deployment URL returned HTTP 200. This checks reachability only. The permanent domain and Vercel environment were unchanged.

## Findings and local verification

The last full run passed 1,113 Node tests and 333 Vitest tests in 42 files, 1,446 cases total. A prior run concurrent with other jobs exceeded the existing five-second timeout in the Aptitude Create Quiz handoff. It passed on a complete rerun with unchanged timeouts. TypeScript, targeted ESLint on 25 changed source and test files, Vite production build and Deno checks for the five functions below passed. Vite still warns about large chunks. Browser runs used local built assets, synthetic identities, simulated speech and intercepted network responses. PostgreSQL tests used isolated PGlite fixtures, with the migration logic applied to the relevant schema subsets. The combined production transaction has been generated only.

### Authentication and device sessions

- The previous admin callback tried registration for every admin OAuth return. A student without an intent saw an internal 403 on a generic error screen. The service appended raw diagnostics, and the callback always offered resend. The handler now checks the server-owned account and role, returns a student_account denial with HTTP 403, and distinguishes registration intent, verification, credentials, secret and transient errors. The callback uses local logout and replaces the route with admin login. The inline alert says “This account is registered as a student. Please use Student Login.” The Student Login link is keyboard accessible. No student profile, role or credentials are rewritten by this denial.
- New registrations start with a default student role. A matching server intent must predate account creation, remain unused and unexpired, and pass the original locked registration RPC. Google/GitHub provider identity and verified matching email are checked for first enrollment. Existing admin accounts use server credential status. Login copy and secret placeholder were updated. No new identity-linking rule or institution approval was introduced.
- Ordinary, mismatch and inactivity sign-outs now use local scope. Explicit global sign-out is supported through the service and auth context. Same-browser tabs sharing the same session still synchronize logout. A visibility check clears a missing user or session without treating a network failure as revocation. Existing auto-refresh stays enabled. Chrome simulated Google and GitHub denial and checked that a separate phone context remained on its dashboard. New setup, setup reload and configured login routes passed with mocked Auth. The database fixture verified two independent proofs, denial before the second proof, continued access on device B after device A logout, incorrect secrets and rotation invalidation.
- Production proof storage is keyed by session_id. The proof check consults auth.sessions and session rows cascade on user deletion. The remote single-session setting was not readable through the available CLI configuration interface. Before approval inspect Authentication → Sessions → Single session per user. If enabled, disable only that setting for this requirement, subject to approval. Keep inactivity, JWT, refresh and lockout controls. See [Supabase sessions](https://supabase.com/docs/guides/auth/sessions).
- App ownership checks alone allowed separate sessions of the same user to participate. The new service-only RPC locks the owned attempt row, checks the verified JWT session against auth.sessions and binds restricted participation. The table is inaccessible to clients. Restrictive policies protect direct mock question and response reads. Completion, security closure and session deletion release the binding. Existing Arena re-entry approval still applies. A second session must use the original device or end the original session first. The enforcement unit is an Auth session. Tabs with identical credentials count as one session. Test actual concurrent clients and lost-device recovery before release. A device with a still-valid abandoned session can retain the binding. Database or claims failures also deny access.
- The deletion error follows from immutable history triggers rejecting FK updates and deletes. The current read-only catalog traversal found 79 relations including auth.users, 142 referencing foreign keys and 26 non-internal triggers. The old audit guard and seven audit FKs remain installed. Reuse the existing forward migration. It preserves historical UUIDs as restricted pseudonymous records, retains the parent quiz cascade and blocks direct modification, truncation and flag-based bypass. Separate ownership transfer is required for mandatory quiz creator, invitation and extension references. Inventory private Storage objects and use supported Storage transfer or removal after authorization and backup. Do not edit storage metadata or test with real users. Isolated deletion removed synthetic sessions and preserved unrelated users and history. Previously issued access tokens can remain valid until expiry. Do not certify immediate revocation for every direct REST, Storage or signed URL path without disposable-account testing. See [Supabase logout](https://supabase.com/docs/reference/javascript/auth-signout).

### Module verification matrix

| Area | Evidence this release | Remaining live acceptance |
| --- | --- | --- |
| Auth and dashboards | Role mismatch, local/global scope, simulated separate contexts, intent and proof tests, dashboard routes | Real Google/GitHub and password flows, provider linking, email/recovery, concurrent refresh and idle expiry |
| AI Tutor | Three difficulty selections with rapid clicks, marks and provider tests, PDF and diagram suites, speech lifecycle | Provider output quality across marks, real diagram sources and cache licensing, playback, edit and sharing |
| PDF RAG | Real PDF.js, index and GIN fixture, upload/retry, page 2 citation, two answers, role separation and collaboration | Production worker packaging, native mobile viewer, authorized Storage and real answers |
| Editable sharing | Owner creates editable snapshot in SQL. Two recipients tested for conflicts, replay, expiry, revocation, read-only rejection and private isolation. Browser submitted three simulated dictated follow-ups, reopened and checked owner snapshot and response headers | Real student A uploads and shares, student B authenticates, contributes three times without the file, student C races a revision |
| Voice | Interim revisions, final replay, intentional repetition, restart, cancellation, remount, typing, unsupported-browser fallback | Android Chrome, iPhone/iPad Safari and desktop microphones with actual speech |
| Quiz and Mock Test | Automated generation, timers, scoring and submission cases. SQL mock session isolation, direct read denial and recovery | Real timed contest, concurrent submissions, fullscreen violations and deadline recovery |
| Live Quiz Arena | Authorization, lifecycle, incident and deletion suites. SQL conflicting device and post-closure re-entry fixtures | Publish, join, live timer, approval, leaderboard, archive and permanent removal with disposable quiz |
| Question Paper Hub | Listing/filter route, automated suite and responsive smoke coverage | Private and public upload, pagination, bookmarks, download and viewing permissions under load |
| Planner | Word-only and allocation regression suites, emergency and date handling, regeneration logic | Persistence, downloaded schedules, reminder delivery, production zero-token verification |
| Aptitude | Topic practice, formula rendering suite, handoff, grading and provider fallback fixtures | Live generated sets, progress, contest flow and both themes on devices |
| UX | 17 routes at nine widths from 320 to 1920 pixels. No document-level horizontal overflow in sampled states | Keyboard and assistive technology, modal focus, both themes in every state, physical devices, full traffic and latency audit |

No external OAuth or live model requests were used for acceptance. No backup restore or live account deletion has been performed. This matrix describes coverage, not full production certification.

## Read-only production comparison

Project zsbtxwiumftuknheynrh. The four previous migration versions and corresponding required changes remain absent. No new API keys or environment changes are required by this patch. Only secret names were checked, including Supabase server credentials, the quiz allowlist and numbered SerpApi keys. Values and effective provider availability remain unverified. Preserve the existing allowed origins. Confirm the actual browser origin on preview before testing.

| Active function | Version | Gateway JWT | Release reason |
| --- | ---: | --- | --- |
| admin-auth | 18 | off | Deployed registration reads metadata only. Local body intent, stable role errors, server verification and secret storage require release |
| pdf-rag-v2 | 8 | on | Deployed handler lacks snapshot operation. The CLI stopped at shared server imports after extracting the handler |
| ai-tutor | 66 | off | Downloaded answerGeneration and ragPipeline lack academicDepth |
| quiz-mock | 18 | off | Local restricted mock binding |
| live-quiz-arena | 75 | off | Local restricted live participation binding |

Keep supabase/config.toml and handler-level JWT authorization intact. Do not pass JWT bypass flags. The two quiz handlers depend on the new session RPC. The frontend includes the conversation success headers, same-tab return, draft recovery, voice revisions and authentication fixes.

## Current Git manifest and PowerShell commands

Run from the repository root only after approval. Verify the integration push will not automatically promote to production. Review the diff against main and open a PR. Keep unrelated diagnostics and generated SQL out of Git.

```powershell
if ((git branch --show-current) -ne 'integration/studymate-final') { throw 'Wrong branch' }
git status --short
git diff --cached --exit-code
if ($LASTEXITCODE) { throw 'Review the existing index' }
$files = @(
  'RELEASE_READINESS.md'
  'api/pdf-learning/answer.ts'
  'src/components/rag/PdfVoice.test.tsx'
  'src/components/rag/StudyAnswer.tsx'
  'src/hooks/useAuth.tsx'
  'src/hooks/useTutorVoice.ts'
  'src/pages/AuthCallbackPage.tsx'
  'src/pages/CompleteProfilePage.tsx'
  'src/pages/LoginPage.tsx'
  'src/pages/VerifyEmailPage.tsx'
  'src/services/aiTutor/speechVoice.test.ts'
  'src/services/aiTutor/speechVoice.ts'
  'src/services/auth/adminAuthService.ts'
  'src/services/auth/authService.ts'
  'src/services/auth/returnTo.ts'
  'supabase/functions/admin-auth/index.ts'
  'supabase/functions/live-quiz-arena/index.ts'
  'supabase/functions/quiz-mock/index.ts'
  'tests/adminSecretIntegration.mjs'
  'tests/checkTutorBrowser.cjs'
  'tests/pdfSnapshotIntegration.mjs'
  'tests/quizAccountDeletion.mjs'
  'tests/releaseBrowser.mjs'
  'scripts/prepareSessionRelease.mjs'
  'src/services/auth/sessionSafety.test.ts'
  'supabase/functions/_shared/attemptSession.ts'
  'supabase/migrations/20270101090000_restricted_attempt_sessions.sql'
  'tests/pdfCollaborationBrowser.mjs'
  'tests/restrictedAttemptSessions.mjs'
)
git add -- $files
if ($LASTEXITCODE) { throw 'Staging failed' }
git diff --cached --check
if ($LASTEXITCODE) { throw 'Review whitespace' }
git diff --cached
```

After review and approval for publication, run

```powershell
git commit -m "Correct admin OAuth denials, scope logout, protect timed attempts and restore PDF collaboration"
if ($LASTEXITCODE) { throw 'Commit failed' }
git push origin HEAD:integration/studymate-final
```

## Release order and rollback

1. Confirm a tested encrypted database backup including Auth, separate Storage bytes and ownership inventory, previous SQL definitions and grants, prior Edge bundles and the prior Vercel deployment. Confirm the destination project, JWT and session settings. Schedule a window with no active timed contests, mock tests or account deletion. Keep quiz access paused until the new RLS and handlers have been verified together.
2. The required bundle contains 20261230120000_pdf_snapshot_followups.sql, 20261231120000_preserve_quiz_history_on_account_delete.sql, 20261231121000_admin_secret_storage.sql, then 20270101090000_restricted_attempt_sessions.sql. Only the last file is new. The separate 20261228090000_refresh_pdf_index.sql is optional for refreshing ready documents. Never replay old aggregate migrations. The offline generator checks the project link, includes transaction and drift guards and outputs UTF-8 SQL. It works without psql or a PowerShell execution-policy change.

```powershell
$ref = 'zsbtxwiumftuknheynrh'
if ((Get-Content -Raw supabase/.temp/project-ref).Trim() -ne $ref) { throw 'Wrong project' }
node scripts/prepareSessionRelease.mjs
if ($LASTEXITCODE) { throw 'Generation failed' }
$required = 'node_modules/.cache/studymate-required.sql'
Get-Content -Raw -Encoding UTF8 $required
supabase.cmd functions list --project-ref $ref
```

3. After separate SQL approval, recheck the linked target and run exactly once. Stop on any drift or failure. Do not run both the CLI and SQL Editor.

```powershell
if ((Get-Content -Raw supabase/.temp/project-ref).Trim() -ne 'zsbtxwiumftuknheynrh') { throw 'Wrong project' }
supabase.cmd db query --linked --file node_modules/.cache/studymate-required.sql
if ($LASTEXITCODE) { throw 'Stop and inspect transaction status' }
```

For SQL Editor instead, open project zsbtxwiumftuknheynrh, verify its reference in the dashboard URL, then paste the entire generated required file from BEGIN through COMMIT into one query. Preserve the preflight checks. Stop if the state differs. The optional refresh is a distinct approved transaction.

```powershell
node scripts/prepareSessionRelease.mjs --optional-refresh
if ($LASTEXITCODE) { throw 'Generation failed' }
Get-Content -Raw -Encoding UTF8 node_modules/.cache/studymate-optional-refresh.sql
# Only after reviewing and approving the optional file
supabase.cmd db query --linked --file node_modules/.cache/studymate-optional-refresh.sql
```

4. Neither approach repairs migration history. Record hashes and outcomes separately for later reconciliation. Verify nullable collaboration job document_id, authenticated-only client begin, service-only finish, secret store and bind, mock restrictive policies, preserved ownership, append-only guards and service-only permanent deletion. Check RPC signatures and effective grants before proceeding.

```powershell
supabase.cmd db query --linked "select oid::regprocedure,has_function_privilege('anon',oid,'execute') as anon_access,has_function_privilege('authenticated',oid,'execute') as student_access,has_function_privilege('service_role',oid,'execute') as service_access from pg_proc where pronamespace='public'::regnamespace and proname in ('begin_pdf_followup','finish_pdf_followup','store_admin_account_secret','bind_restricted_attempt','permanently_delete_live_quiz','refresh_pdf_index');"
```

5. After deployment approval, use the reviewed checkout. Stop if bundling of shared imports fails.

```powershell
$ref='zsbtxwiumftuknheynrh'
foreach ($fn in 'quiz-mock','live-quiz-arena','admin-auth','pdf-rag-v2','ai-tutor') {
  supabase.cmd functions deploy $fn --project-ref $ref --use-api
  if ($LASTEXITCODE) { throw "Stop at $fn" }
}
supabase.cmd functions list --project-ref $ref
```

6. Use the existing linked Git preview or `npx.cmd vercel deploy` from a clean reviewed checkout. Confirm all five backend versions, exact approved CORS origins, login and secret verification, attempt recovery, owner isolation, PDF worker and sharing. Do not accept creation of another project. Promote only after the checklist passes using the existing main deployment pipeline, or `npx.cmd vercel deploy --prod` once if manual release is required. Verify the permanent URL and release SHA afterward.

### Production acceptance checklist

- [ ] Validate the Auth single-session setting, independent real browser refresh, ordinary and explicit global logout, same-browser tab sync and idle expiry.
- [ ] Check both OAuth providers, linked identities, student rejection with 403 and inline link, first setup, old keys, wrong key, rate limiting, session proofs and recovery. Check that a second admin session needs its own proof.
- [ ] Verify simultaneous active quiz denial on separate sessions, server time, authorized reopening, submission replay and read-only completed results.
- [ ] Run the live checks in every matrix row, including three contributor follow-ups, physical speech and actual generated output.
- [ ] Delete only approved disposable Auth accounts after resolving business ownership and Storage through supported APIs. Validate session revocation, direct API and Storage denial, history integrity and unrelated account survival.
- [ ] Confirm backups, recovery drill, absence of sensitive logs, previous deployment availability and retained application data before closing release.

On failure pause affected writes and timed attempts. Restore the previous Vercel deployment and captured function sources with the matching configuration. A failed SQL transaction rolls back before commit. After commit, avoid dropping history or secrets, restoring old FKs over retained IDs or making snapshot document IDs mandatory again. Old quiz handlers cannot satisfy the new restrictive policies. Keep quizzes paused until a reviewed compatible forward correction is applied. If recovery is required restore backups in isolation and reconcile writes before any approved cutover.

## Previous PDF and voice implementation evidence

### Changes and verification

- An editable recipient without a matching document already gets the append editor. The frontend sends conversationOnly to /api/pdf-learning/answer, which invokes pdf-rag-v2 with action followup. The previous successful return omitted X-PDF-Generation and X-PDF-Request-Id. The client would report a failed verification even after commit. The normal verified response headers now apply to both paths.
- Editable guest links redirect to student login. A validated fragment is kept only in tab storage for up to 15 minutes, consumed on successful student return and restored through the fragment entry point. No redirect URL or token goes into provider query parameters. When tab storage is unavailable, the existing manual login fallback remains. Contributors can keep a stale append draft after reviewing the new version. Editing existing turns still requires a matching private document.
- The voice hook previously concatenated every recognition slot even when newer hypotheses repeated earlier content. Each recording now owns an indexed snapshot with final, interim and restart state. It replaces revisions from resultIndex, keeps typed text separate and ignores stale recognition events. PDF and Tutor use the same hook. Recognition APIs cannot distinguish every intentionally repeated phrase from an identical engine replay. No general repeated-word filter was added.
- Automated checks passed with 1,113 Node and 323 Vitest cases (1,436 total). TypeScript, targeted ESLint and production build passed. Existing large chunk warnings remain. Local PDF upload, indexing, citation and follow-up regression passed.
- Isolated PostgreSQL used a prepared owner history fixture, real create_pdf_link and follow-up SQL, and two distinct recipient identities. It verified competing reservations, stale rejection, retry, replay, role permissions, read-only, expiry, revocation, denied private reads and unchanged private history. Browser runs used desktop Chrome and Edge with 375, 768 and 1366 pixel viewports. Each tested guest login return via a simulated session, three dictated questions, one POST per double click, success headers, answers after refresh and reopen, and the owner snapshot. The local Vercel and Edge handlers ran with simulated external Auth, speech and provider responses. These tests do not prove production sign-in, actual provider quality or hardware microphone behavior. Verify real Android Chrome, iPhone and iPad Safari, Chrome and Edge before sign-off.

Standalone tests use the optional local Chrome and PGlite dependencies listed in the baseline setup. Edge requires Microsoft Edge installed.

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run build
node tests/pdfSnapshotIntegration.mjs
node --import tsx tests/pdfCollaborationBrowser.mjs
node --import tsx tests/pdfCollaborationBrowser.mjs --edge
node --import tsx tests/pdfUploadBrowser.mjs
```

## Archived v1.2.0 release evidence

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
