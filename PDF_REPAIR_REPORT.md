# StudyMate AI PDF Tutor review

## Sharing and composite diagrams, 29 December 2026

This section supersedes the earlier migration status and extraction-version notes below.

### Sharing failure and repair

In the original src/components/rag/StudyAnswer.tsx, ShareDialog.change line 93 called create_pdf_link and line 94 mapped every RPC error to a warning about private identifiers and URLs. A read-only linked schema query found no create_pdf_link, pdf_answer_shares, pdf_collaboration_jobs or conversation_id. Edge Function deployment did not install SQL. Independently, the original 20261228120000 migration lines 82-83 tested all serialized JSON for any HTTP URL. The original 20261229090000 migration repeated that test in creation and editing. No individual student's failed request was inspected.

The dialog sends a turn, scope, permission and expiry via the existing authenticated answer API. The server resolves owner history and storage with the caller's authorization. The SQL functions rebuild the answered parent chain in chronological order or select one answer. Shared fields include question, answer, marks, author alias, timestamps, page, printed label, figure number, caption, normalized coordinates and an opaque asset reference. Internal IDs, document paths, filenames, excerpts and unrelated branches are excluded as structured data. Per-field cleaning replaces known record IDs, private paths, storage links, temporary image references and contacts. Credential patterns block sharing. Ordinary URLs, academic UUIDs, Markdown, code and math remain permissible. Review free text before sharing because automatic filters cannot recognize every personal detail.

The server renders only matched crops from original PDF bytes. Full private page previews stay private. PNGs are stored in pdf_link_assets with no direct client grants. read_pdf_figure rechecks the token, link version, mode, expiry, revocation and current snapshot membership. Revoking a link prevents further reads, including asset fetches. Previously downloaded copies cannot be recalled. Token hashes drive lookup, while the existing owner-only token field allows copying a link again. The route is /#/pdf-share/<token> on the current application origin. Production requires HTTPS and excludes loopback origins.

### Migration and browser evidence

Only the following approved files were applied on zsbtxwiumftuknheynrh after local rollback tests, hash comparison and a two-file isolated linked dry-run.

- supabase/migrations/20261228120000_pdf_conversations.sql
- supabase/migrations/20261229090000_pdf_link_permissions.sql

Post-apply SQL confirmed both migration entries, the history index, zero null conversation IDs, the owner policy, RLS on history, links, jobs and assets, authenticated creation, anonymous scoped figure reads, and no anonymous edit or direct asset SELECT privilege. The isolated dry-run then reported up to date. The CLI could not cache a local schema catalog because Docker Desktop was unavailable. The server-side migration succeeded. Existing unthreaded rows remain independent where no parent was recorded.

Headless Chrome opened generated read-only and editable URLs in a separate browser context, refreshed, displayed both messages, and checked rendered ink at both lower corners, the top stroke, connecting arrow and arrowhead. The test checked anonymous read-only UI, the sign-in gate, editing, regeneration, continuation, downgrade and revocation. Local PGlite executed the real migrations and RPCs with distinct owner and collaborator identities. The browser harness used simulated authentication, HTTP, storage and answer generation. It exercised the application route, real creation logic and SQL tokens. This was not a hosted end-to-end student test. Collaborative edits retain the existing matching-PDF requirement and leave the owner history unchanged.

### Composite figure failure and repair

The previous grouping pass joined paths across gaps up to 4.2% of the shorter page dimension. The fixture's 40-point gaps on a 600-point wide page left the arrow and two raster blocks isolated. The crop already contained only the right block and legend before display. Detached flowchart nodes and tree branches failed for the same reason.

Extraction version 3 keeps connector geometry while joining aligned endpoints and branches. A centered caption can also bind aligned panels. Legends expand the combined bounds. The full-page scan checks surrounding ink, text and neighboring figures, expands clipped nearby components and retries once with a lighter threshold when no region survives. Outward rounding follows viewport projection and adaptive padding. Stale private boxes are rechecked from the authorized PDF. An unresolved stale box falls back to a labelled private preview. No PDF upload or history deletion is required. The image fits the default viewport and preserves zoom, scrolling and full-screen access.

![Previous composite crop](docs/pdf-figures/before-composite.png)

![Recovered composite crop](docs/pdf-figures/after-composite.png)

[Top](docs/pdf-figures/after-top.png) / [Middle](docs/pdf-figures/after-middle.png) / [Bottom](docs/pdf-figures/after-bottom.png)

The composite test compares every RGBA channel in the known source figure against the decoded PNG and checks the separate blocks, arrow, arrowhead, legend, label and caption. These are actual renders from generated PDFs. The original problematic textbook was unavailable. Ambiguous layouts, the existing 12-page candidate limit and incomplete scans can still prevent extraction. Unverifiable or nearly full-page crops are withheld from public sharing. A stored preview alone is not an extracted diagram. The sharing RPC limits PNGs to 4 MiB each and the image payload to 32 MiB.

### Changed files and checks

In addition to the two SQL files, this change updates api/pdf-learning/answer.ts, server/pdfLearning/shareFigures.ts, server/pdfLearning/figureRegions.ts, src/components/rag/StudyAnswer.tsx, src/components/rag/PdfOriginalDiagram.tsx, src/services/pdfLearning/questionService.ts, tests/checkPdfPermissions.cjs, tests/checkTutorBrowser.cjs, tests/fixtures/shareDb.cjs, tests/fixtures/browserSharing.cjs, tests/pdfComposite.test.ts, this report and docs/pdf-figures/*-composite.png.

298 tests passed, zero failed or skipped. Both PostgreSQL scripts and the Chrome suite passed. The project lint script runs TypeScript with --noEmit. It passed. The production build passed with a chunk-size warning.

```powershell
node --import tsx --test tests/*.test.ts
node tests/checkConversations.cjs
node tests/checkPdfPermissions.cjs
node --import tsx tests/checkTutorBrowser.cjs
npm.cmd run lint
npm.cmd run build
```

### Remaining release step

Publish the frontend and answer API together through the existing deployment workflow. For an already linked and verified Vercel workspace the command is `npx vercel --prod`. No further db push or Edge Function deployment is needed. No hosting deployment was performed. Create fresh links from the updated application to include the new private figure assets.


## Position-independent diagram extraction

### Reproduced failures

The component scan already started at pixel zero. The old page-number rule discarded a detached numeric label in the top 8% or bottom 11% of the page. A nearby running header starting with "Architecture" outranked the numbered caption below the figure. A captionless page after a matching explanation also failed selection because its own text had no topic match. All three new tests failed before the changes. The original student PDF was unavailable, so these findings describe the reproduced failures.

### Original PDF crops

The fixtures draw real PDF paths and selectable labels. These PNGs come from the rendered source pixels. Compare the external 7 at upper right and the strokes at both physical page boundaries. The automated comparison aligns the drawings and checks every nonwhite pixel below intensity 245, including its position and grayscale value. Only available white padding varies.

| Location | Previous extraction | Current extraction |
| --- | --- | --- |
| Top | ![Previous top](docs/pdf-figures/before-top.png) | ![Top](docs/pdf-figures/after-top.png) |
| Middle | ![Previous middle](docs/pdf-figures/before-middle.png) | ![Middle](docs/pdf-figures/after-middle.png) |
| Bottom | ![Previous bottom](docs/pdf-figures/before-bottom.png) | ![Bottom](docs/pdf-figures/after-bottom.png) |
| Running header | ![Previous header](docs/pdf-figures/before-header.png) | ![Correct caption](docs/pdf-figures/after-header.png) |

### Implementation and files

- `server/pdfLearning/figureLayout.ts` and `server/pdfLearning/pdfProcessing.ts` project all four text-run corners through the same PDF.js viewport used to render the visible page. This handles rotation, CropBox offsets and inversion once. Outer rows are compared across distinct pages by displayed position and text or page-number progression.
- `server/pdfLearning/figureRegions.ts` checks page numbers against nearby drawing components, favors numbered captions on either side, checks for intersected text and ink, and retries faint components once when no region survives. Padding is clamped independently to 0 and 1000 in stored top-left thousandths. Pixel conversion rounds outward using actual canvas dimensions. CSS zoom and device pixel ratio require no second scale. An unresolved matching caption or visual hint can yield a labelled page preview.
- `api/pdf-learning/answer.ts` reserves space for the strongest retrieved text page and its neighbors alongside caption matches. Sparse single-figure pages can use strong nearby topic evidence. The existing pdf-rag-v2 path still receives visual input for weak adjacent matches.
- `src/services/pdfLearning/questionService.ts` and `src/components/rag/PdfOriginalDiagram.tsx` version new regions at 2 and recheck legacy boxes from the authorized PDF on display. Repairs are in memory. A failed rescan retains the saved crop. For a missing diagram or a saved page preview, use Edit Question and Save & Regenerate on the existing upload. No history rewrite or record deletion is required.
- `tests/fixtures/positionFigures.ts`, `tests/pdfPositions.test.ts` and `tests/checkTutorBrowser.cjs` cover the new fixtures and deliberately clipped legacy crops. Chrome checks the recovered numeric label and upper and lower strokes at all three positions using local storage and API fixtures.

### Verification

All 294 automated tests passed with zero failures or skips. The two-session Chrome fixture suite passed, including stale history, page previews, zoom, editing, copying and share revocation. The project lint command runs TypeScript with --noEmit and passed. The production build passed with a warning about chunks over 500 kB. No live deployment or student data was used for these checks.

### Release

Publish the frontend and the PDF answer API together. Keep the existing pdf-rag-v2 deployment. No migration, new secret, PDF upload or reindex is needed. The existing 12-page visual inspection budget still applies. Sparse scans without matching text, densely overlapping objects and ambiguous figures can still require manual source inspection.


## Current provider and original-figure repair

This section supersedes the historical deployment and extraction notes below. The linked CLI reported **pdf-rag-v2 version 2 ACTIVE**. The revised handler is local build pdf-rag-v2.20261229.3. No function, migration or secret was changed remotely.

### Generation evidence

All browser generation operations use the same authenticated question service and /api/pdf-learning/answer. The server retrieves authorized evidence and invokes pdf-rag-v2. The old provider route is restricted to synthetic tests. Gemini is preferred, so a complete Gemini answer stops the queue. That alone explains seeing only Gemini on successful first attempts. There is no trace establishing the cause of every historical failure. One concrete exclusion was that diagram intent selected only vision slots even when a private PDF figure could be extracted separately. A healthy text-only NVIDIA model was therefore excluded for those questions.

The registry reads Edge runtime environment values, with no copies in the frontend. The linked project has five compatible Edge secret names, one Gemini, three Groq and one NVIDIA. Vault had zero rows and no provider configuration table was identified. FreeLLMs has no identified project adapter. Duplicate, disabled, incompatible and cooling credentials are filtered. The queue tries fresh eligible keys before compact or corrective retries. Network and provider failures stay internal. Model checks and activation rules are in server/pdfLearning/providers.ts.

When local extraction identifies a matching figure and text evidence exists, the new handler can request text alone. When visual inspection is needed it first uses compatible image models. It can fall back to remaining text slots with text evidence only. An image-only PDF still requires vision. A complete answer that lacks a requested figure is retained while other visual candidates are tried. The application never sends images to the default NVIDIA text model.

A separate diagram-specific live check exposed a response-contract bug. After simulated Gemini failure Groq returned HTTP 200, but validation reported invalid_answer_fields and diagram_request_mismatch. The independent text path had asked for visual fields even though the application already handled the figure. The new text schema asks only for support and answer. A neutral diagram-request flag is accepted for that path, but a fabricated visual location is rejected. Repeating the same synthetic prompt with --fallback --figure returned a validated five-mark live Groq answer on attempt two (request f244ab1b-83d9-4fe7-a53c-a30dc64f4fad). The independent diagram crop and persistence are exercised separately with real PDF fixtures.

Two local Deno HTTP checks used synthetic textbook evidence and existing local credentials. Both saw two configured and two eligible slots. Gemini returned HTTP 200. In a separate run a controlled Gemini 503 led to real Groq HTTP 200 on attempt two, with both required concepts and an exact five-mark total. Request ID 0eda804c-521a-4877-9830-07bddfcb478f identifies the fallback run. The five-slot integration fixture reached NVIDIA after a Gemini 503 and three Groq failures. Tests also exercise alternate Gemini and Groq credentials, text-only NVIDIA with and without independent extraction, invalid credentials, cooldown, incomplete and malformed output, formatting repair and total failure. Live NVIDIA was unavailable locally. The newly opened signed-in test harness had not received a submission at the last check. Five is a count of hosted secret names, not a verified count of live healthy credentials. The hosted trace in the older section is from the prior session.

### Why the old crop failed

Sparse pages used the extent of every ink mark, including headers and paragraphs. Dense pages used a predicted rectangle with fixed 15/1000 padding. The model often saw four small pages on one sheet. A prediction ending above the last arrow or caption stayed too short after padding. There was no explicit rule rejecting the last page rows. The missing step was verifying the region against actual components through the final pixel row. Rejections from vision models could also prevent a figure from being considered at all.

The new page analysis renders candidate pages independently at up to 1600 pixels on the long side before any thumbnail scaling. PDF.js supplies the displayed CropBox and rotation transform. The detector maps selectable text using that same viewport and temporarily masks glyphs only in a working bitmap. It groups connected foreground pixels, neighbours, arrow tips, labels and nearby captions, then uses adaptive padding. Every edge is independently clamped. Left and top round down, right and bottom round up. Saved coordinates are relative to the displayed page on a 0 to 1000 scale. The browser renders the original authorized PDF at up to 3200 pixels, crops the original page, keeps its aspect ratio and supports scrollable zoom and full-screen preview.

The search ranks captions across extracted pages, requested figure numbers, explicit physical pages, current-topic evidence and neighbouring pages. It resolves dependent questions before selecting figures. Verified continued figures are ordered by page. An uncertain visual match can show a labelled full-page preview. A failed match produces a missing-figure notice. Metadata in source_pages includes the physical page, printed label when recognized, caption, figure identifier, method, relevance and normalized box. The existing history row supplies the document ID. Authorized shared viewers re-render from their own matching document. No signed URLs are stored.

### Before and after

The synthetic feedback diagram reproduces the failure with a deliberately short input rectangle. These are actual PDF renders, not student documents. The old result ends at 805/1000 and cuts through both lower boxes. The detected rectangle ends at 956/1000 and includes both boxes, the arrows, feedback label and caption. The paragraph stays outside.

[Full source page](docs/pdf-figures/source.png)

| Former padding | Component crop |
|---|---|
| ![Clipped boxes](docs/pdf-figures/before.png) | ![Complete figure](docs/pdf-figures/after.png) |

Run `node --import tsx tests/checkFigureOutput.ts` to regenerate these examples.

### Verification

- 288 automated tests passed with zero failures or skips. PDF fixtures check rendered bounds at the top, middle, bottom, above a footer, below prose, touching the page edge, with and without captions, raster and vector content, rotated nonstandard pages, scans, multiple figures, nearby pages, continuations, follow-ups, edits, topic changes, negative matches and history restoration.
- Chrome with local HTTP and authentication fixtures verified actual pixels at both lower corners, arrowheads and lines in saved and authorized shared crops. It also verified aspect ratio, full-screen zoom controls, removal of stale figures after editing, copy, sharing and revocation.
- TypeScript via npm.cmd run lint, Deno check and npm.cmd run build passed. Vite reported large bundles. A scan of nine built files found neither available local provider value.
- Limits remain. At most 12 candidate pages are rendered per question. Uncaptioned scans outside that sample may be missed. Specifying the physical page helps. Scans have visual inspection without OCR. Extremely dense, noisy, ambiguous or overlapping artwork may still need a full-page preview. No arbitrary-book accuracy guarantee follows from these fixtures.

### Files and rollout

- api/pdf-learning/answer.ts and process.ts
- server/pdfLearning/figureRegions.ts, pdfProcessing.ts, answerFormat.ts and intent.ts
- supabase/functions/pdf-rag-v2/handler.ts
- src/components/rag/PdfOriginalDiagram.tsx and src/services/pdfLearning/questionService.ts
- tests/checkV2.mjs, tests/fixtures/pdfFixtures.ts, tests/pdfFigureRegions.test.ts, tests/pdfChat.test.ts, tests/pdfQuestionAnswer.test.ts, tests/checkTutorBrowser.cjs and tests/checkFigureOutput.ts
- docs/pdf-figures/*.png and PDF_REPAIR_REPORT.md

Deploy just the reviewed function with the same CLI setup used previously, then publish the updated API and frontend together. Restart local Vite with npm.cmd run dev. No new database columns or credential copies are required. Existing saved crops are preserved. Regenerate older answers to compute new regions. Previously failed scan-only uploads need preparation again.

```powershell
supabase.cmd functions deploy pdf-rag-v2 --project-ref zsbtxwiumftuknheynrh
```

---

## Deployed v2 integration review, December 29, 2026

This section supersedes earlier routing, deployment and test status below.

### What actually happened

The original error was assembled in api/pdf-learning/answer.ts at pre-repair line 1043 after the former local queue failed. It included a Gemini/Groq-specific branch. Neither message fragment remains in the current source or browser build. Before this review the API could still select the older function through environment flags or silently try local credentials after Edge failure. The exact reported message requires older code or previously saved error text. The older failing request was unavailable, so its individual provider failures cannot be reconstructed.

The linked CLI reported pdf-rag-v2 ACTIVE, version 1, JWT verification enabled. The isolated CLI source download refused a shared import outside its extraction root, so a byte-for-byte comparison was unavailable. No function was deployed or modified remotely during this review.

A real signed-in student submitted a PDF question in Chrome using the local application against zsbtxwiumftuknheynrh. Request 34f505b0-cea5-4b41-b9b9-41d65761b94c completed retrieval, invoked pdf-rag-v2, validated a Gemini answer, persisted the history update and returned HTTP 200 with the matching request ID and generation header. An anonymous client received HTTP 401 from the live function. The web production deployment was not inspected.

### Request flow

PdfQuestionPanel.tsx lines 97, 145 and 222 cover initial questions, follow-ups, reopened threads and editing. Edit only opens a draft. Saving regenerates the answer. StudyAnswer.tsx uses editSharedTurn for collaborative edits, regeneration and follow-ups. All generation calls enter src/services/pdfLearning/questionService.ts lines 58 and 99, POST /api/pdf-learning/answer with a user session, and reach api/pdf-learning/answer.ts lines 791 and 796. The server uses the existing Supabase client to invoke https://zsbtxwiumftuknheynrh.supabase.co/functions/v1/pdf-rag-v2 with the same bearer session, request ID, pending history ID, evidence coordinates, optional rendered sheets, reference context and deadline. Browser traffic is same-origin. The server-to-Edge call needs no browser CORS exception.

Only synthetic fixtures can select the previous local adapter. Normal requests cannot switch to legacy generation through the former flags, a failed Edge response or a browser parameter. The client checks the generation header. Publish frontend and API together to avoid version skew. A version 1 answer is accepted. The revised local Edge build pdf-rag-v2.20261229.2 also correlates sanitized counts, build and attempt with the server request. The API keeps internal inventory out of student responses.

### Provider evidence

The linked project has five compatible Edge secret names across Gemini (one), Groq (three) and NVIDIA (one). Vault had zero rows. No protected provider configuration table was identified. Other modules use server variables or Edge secrets. FreeLLMs has no verified adapter. No credentials were retrieved, duplicated or changed. The installed CLI had no hosted log command, and dashboard sign-in was blocked. Actual version 1 runtime counts, health, deduplication and attempt order therefore remain unconfirmed. The live trace proves Gemini worked. No hosted outage was induced.

The registry rotates and deduplicates slots, disables invalid credentials per warm instance, honors rate limits and prioritizes untouched eligible keys before queued corrections. Current model references include [Gemini](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite), [Groq Qwen](https://console.groq.com/docs/model/qwen/qwen3.8-27b) and [NVIDIA Nemotron](https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b/modelcard). The revised registry includes default Groq Qwen for vision. NVIDIA's default model is text-only. Explicit overrides remain available. An unsupported response is held while other eligible slots are attempted. Neutral omitted text-only diagram fields and absent-figure placeholders can be repaired. Real conflicting identifiers and unsupported citations remain rejected.

### Verification and changes

- 264 automated tests passed, zero failed or skipped. Five distinct synthetic runtime credentials were eligible in the end-to-end service fixture. Gemini 503, Groq 401, Groq 429 and malformed Groq output led to validated NVIDIA success. Tests also cover cooldown, replacement keys, unavailable providers, stale routing flags, formatting, citations and secret redaction.
- The local Deno fallback check used synthetic evidence, simulated Gemini 503 and live Groq. It rejected unexpected figure metadata and succeeded on the corrective Groq attempt. The subsequent neutral-placeholder repair passed regression checks. Live NVIDIA remains untested.
- TypeScript via npm.cmd run lint, Deno check, production build, Chrome fixture tests and both local PostgreSQL suites passed. Vite reports large chunks. Nine built files contained neither local credential nor either obsolete message fragment.
- Changed api/pdf-learning/answer.ts, src/services/pdfLearning/questionService.ts, supabase/functions/pdf-rag-v2/handler.ts, server/pdfLearning/providers.ts, server/pdfLearning/answerFormat.ts, vite.config.ts, .env.example and this report.
- Test changes in tests/pdfQuestionAnswer.test.ts, tests/pdfConversation.test.ts, tests/pdfChat.test.ts, tests/checkTextbook.ts and tests/checkTutorBrowser.cjs. Added interactive tests/checkHostedPdf.cjs and tests/inspectPdfLogs.cjs.

### Release steps

Use the same compatible CLI setup as the successful deployment. From the repository root run only the following function deployment, then publish the updated API and frontend together via the existing hosting workflow. Restart any old Vite process with npm.cmd run dev. No provider flags or key copies are needed.

```powershell
supabase.cmd functions deploy pdf-rag-v2 --project-ref zsbtxwiumftuknheynrh
```

The linked schema lacks the conversation columns, share table and collaboration jobs. Local PGlite checks passed. A linked dry-run isolated against fetched remote history proposed only 20261228120000_pdf_conversations.sql for persistent threads and snapshots, then 20261229090000_pdf_link_permissions.sql for collaborative permissions and revocation. Both remain pending approval. Basic PDF generation already works without them. Avoid pushing the divergent migration directory.

---

## Earlier PDF provider repair, December 29, 2026

**261 tests passed with zero failures and zero skips.** This section supersedes the earlier provider routing and deployment notes below.

### Diagnosis

Before the fix, api/pdf-learning/answer.ts line 1043 joined two provider-specific strings after the local queue was exhausted. The branch ran when Gemini and Groq were configured and NVIDIA was absent from the eligible provider names. The displayed error did not establish which underlying HTTP or validation failure occurred. No original request trace was available. Multiple local aliases could already be tried, but this checkout has only two distinct local credentials. The old v2 opt-in was unset locally and false in .env.example. Local keys suppressed the automatic remote path. The linked project had neither pdf-rag-v2 nor pdf-rag-generate deployed. A further blocker was the v2 query requiring conversation_id, parent_id and revision_of. All three are absent from the linked history schema.

PdfQuestionPanel.tsx lines 97, 145 and 222 call askPdfQuestion. questionService.ts lines 58 and 93 use POST /api/pdf-learning/answer for private and shared turns. vitePdfApiPlugin.ts line 12 maps local requests to the same API handler checked in for hosting. The deployed web build and its environment were not available for inspection. The API authenticates, selects the caller's evidence and reserves history. It now defaults to invoking /functions/v1/pdf-rag-v2 with the caller's bearer session at api/pdf-learning/answer.ts lines 628 and 790. The function reloads the pending owner row and chunks under RLS. It uses only columns available on the existing project. Provider calls and server credentials stay out of the browser. The API validates again, formats, saves once and returns the existing response. The UI stays in its current loading state until the API finishes.

### Inventory and fallback

Read-only checks on zsbtxwiumftuknheynrh found five compatible Edge secret names. They are GEMINI_API_KEY, GROQ_API_KEY, GROQ_API_KEY1, GROQ_API_KEY_02 and NVIDIA_API. Vault contained zero records. Schema metadata showed no AI credential table. Other modules use server variables or Edge runtime secrets. FreeLLMs has no identifiable adapter or verified endpoint in this project. SERPAPI_API_KEY is a search credential. Neither is sent to any model endpoint. No secret values were downloaded or changed.

- Hosted text inventory has up to five distinct eligible keys. Only Gemini has a default vision model. Actual distinct, enabled, healthy and funded counts require the hosted runtime. Local inventory was two eligible text keys, one Gemini and one Groq.
- Both runtimes use the same registered adapter definitions and numbered-key discovery. Only known endpoints receive keys. Healthy Gemini slots run first, followed by Groq and NVIDIA. Rotation, deduplication and health apply within each runtime. HTTP 401 and 403 disable the credential in the warm instance. A replacement value is eligible immediately. HTTP 429 honors bounded Retry-After cooldown. Instance restarts clear health. Separate runtimes cannot deduplicate credentials across the network.
- The Edge queue divides a bounded deadline among remaining attempts. It defers compact and corrective retries behind other slots. Citation relevance uses the same code in both runtimes. Grounded generation strips a trailing redundant marks table before validation and deterministic reallocation. Text-only architecture and graph questions can use all text adapters. Logs correlate request IDs, endpoints, counts, models, slot names, attempts, validation, cooldown and outcome. Missing or failed Edge service falls back to compatible local server credentials within the API deadline.
- The mock browser-service integration exercised the actual API and v2 handler with the current history schema. Five distinct slots were eligible after deduplication. A Gemini 503, Groq 401, Groq 429 and malformed Groq answer led to a valid NVIDIA answer with one history update. A separate missing-Edge test reached local NVIDIA. Mock coverage includes invalid key replacement, cooldown expiry, unavailable providers, incomplete responses, scope, citation checks and formatting repair.
- Local Deno HTTP with synthetic PDF evidence and simulated Supabase authentication returned a complete five-mark answer from live Gemini. With a simulated Gemini 503 the second run returned a complete five-mark answer from live Groq. No hosted keys or live NVIDIA calls were tested. TypeScript via npm.cmd run lint, Deno check, production build and local Chrome regression passed. Nine production HTML, JS, map or CSS files were scanned with zero matches for the two local provider values. Vite still warns about large chunks.

### Files changed for provider repair

- api/pdf-learning/answer.ts
- server/pdfLearning/providers.ts, citations.ts and answerFormat.ts
- supabase/functions/pdf-rag-v2/handler.ts
- vite.config.ts and .env.example
- tests/pdfQuestionAnswer.test.ts, pdfConversation.test.ts, checkTextbook.ts and checkV2.mjs
- PDF_REPAIR_REPORT.md

### Deployment after review

No remote changes were made. With a CLI compatible with the checked-in configuration, run the following from the repository root after confirming the function name is still unused.

```powershell
supabase.cmd functions list --project-ref zsbtxwiumftuknheynrh
supabase.cmd functions deploy pdf-rag-v2 --project-ref zsbtxwiumftuknheynrh
```

If the installed CLI rejects the blank orioledb_version entry, use a compatible CLI or a temporary workspace with only that entry omitted and the same relative paths for supabase/functions/pdf-rag-v2 and server/pdfLearning. Publish the updated API through the existing hosting workflow. Explicitly set PDF_RAG_V2_ENABLED=true if an old false override or legacy flag exists. For local Vite restart npm.cmd run dev. Set PDF_RAG_V2_ENABLED=false and PDF_RAG_EDGE_ENABLED=false for local-only rollback. No database migration is needed for this provider fix. Conversation and sharing migrations remain separate. After deployment, use a signed-in synthetic PDF request to verify the hosted runtime inventory and request ID. A successful first provider does not verify the remaining keys.

## Previous conversation and sharing review, December 29, 2026

**256 tests passed, zero failed, zero skipped.** The new Edge Function and two migrations remain local, as requested. No remote function was created, replaced, renamed or deleted. No database migration, history repair, secret change or student-data write was performed on the linked project.

### Marks and formatting

The earlier allocator returned a generic Answer label for plain prose, accepted a single title as the component list and used a separate fallback for references. The panel also discarded the split distribution in one rendering path. The renderer now uses the same stored Markdown for current answers, history and shared snapshots.

- The parser derives labels from populated headings, bold and colon labels, list items, comparison rows or prose. Verified diagrams receive a component. The allocator groups components if marks are scarce and uses section size, terms in the request and PDF evidence to weight the share of remaining marks. Integer rounding uses largest remainders. Totals are checked before persistence. Provider-supplied allocations are discarded in the grounded generation path. The canonical data is an array of {point, marks}. The migration adds a database validation check for new structured allocations while accepting legacy null values.
- Auto honors explicit marks, otherwise selects 2, 5 or 10 according to question wording. Presets include 2, 5, 7, 10 and 15. Custom marks remain positive whole numbers. These are suggested exam allocations and may still need instructor judgment. An atomic answer can have one item.
- Provider prompts request exam Markdown. Conservative repair handles escaped Markdown line breaks. A shared React Markdown component uses GFM, KaTeX and syntax highlighting, skips raw HTML, disables external images and active Markdown links, and constrains wide content. Original private diagrams stay in the authenticated renderer. The separate marks section, code indentation, math and tables survive reopening.
- Copy with pages adds deduplicated page references. Copy without pages strips recognized citation patterns outside code. Both use plain text and rich HTML when supported. The diagram viewer can copy its rendered PNG separately. Clipboard errors produce feedback.

### Conversation persistence

The local route formerly inserted one independent history row per turn. The frontend kept the only thread in React memory. The separate deployed ai_tutor tables reference a different document model. Reusing the current pdf_question_history table preserves the existing PDF owner, subject, document, timestamps, status and citation fields.

The new migration adds conversation_id, parent_id, revision_of and marks_allocation. The authenticated API checks the referenced turn, owner, subject and PDF before inserting. An invoker trigger derives the root and parent from an answered turn. Legacy rows without reliable links remain standalone. One row stores a question/answer pair. Revisions create new rows in the same conversation. Editing an earlier turn starts a new branch at its parent. Earlier branches remain available in the saved-version picker and do not silently become context for the revised question.

History is paginated, grouped by root and sorted by latest activity. The first question supplies a title without a model call. Opening a chat reconstructs its parent chain and selects the corresponding PDF. A tab stores only the active chat ID and restores it from owner-scoped history. New Chat clears that selection. The first submission creates the new root. Independent questions still start fresh retrieval.

### Sharing

The Share dialog defaults to the active conversation branch and read-only access. Selecting a question uses only that turn. Every new link has its own snapshot. Editable links require sign-in to view, and edits and follow-ups affect only the copy behind that URL. Changing access preserves this copy. An owner can copy, rotate legacy links, change mode or revoke individual links or all links in the conversation. Optional lifetimes are one, seven or thirty days.

The forward migration extends pdf_answer_shares with mode, version, expiry, revocation and owner_token. Lookup uses the existing SHA-256 hash of two random UUIDs. New tokens are also recoverable in plaintext by their owner under existing RLS for repeat copying. Protect privileged database access and backups accordingly. Older hash-only URLs require replacement for re-copying. URLs use the HTTPS app origin and /#/pdf-share/<token>. Fragments carry no permission flag.

The open_pdf_link RPC and the older read path enforce expiry, revocation and authenticated access for editable copies. The shared page refreshes on focus and checks the version every ten seconds while visible. begin_pdf_edit locks the share for the check, verifies scope, checks for a ready document already owned by the caller, and reserves a job. Another copy must match the original file size and the complete page, chunk and text index. This can reject differently indexed copies. Only the caller's PDF is used for generation and original figures. A share never provides a download grant.

The private pdf_collaboration_jobs table tracks five reservations per minute and fifty per rolling day per actor, including failed attempts. A collaboration_job flag separates generated rows from private chat lists. The API ignores supplied private context, resolves references within the shared prefix and follows the existing provider route. finish_pdf_edit rechecks actor, document, mode, expiry, revocation and version under a row lock. A competing commit invalidates stale edits. Edited messages retain original authorship and timestamp plus pseudonymous editor and edit time. Shared text is user-editable content. Since existing history RLS allows users to write their own answer rows, the database alone cannot attest that a contributor's text came from an AI provider.

The public RPC returns saved questions, marks, formatted answers, pseudonymous attribution, timestamps and page/figure references. It excludes storage paths, PDF excerpts, original image bytes, account metadata, hidden versions and future turns. The application has no verified textbook redistribution permission, so public viewers receive private-figure references instead of page images. Link creation rejects common personal identifier and credential patterns. Students still need to check their own text for private details. Revocation prevents future reads. It cannot erase copies already received.

### Provider diagnosis and isolation

A fresh read-only CLI inspection of zsbtxwiumftuknheynrh found nine deployed functions. pdf-rag-v2 was unused. Its two local source files are separate from the existing Edge Functions. No existing Edge Function source file was edited in this phase.

The project has **five relevant Edge secret names** including GEMINI_API_KEY, GROQ_API_KEY, GROQ_API_KEY1, GROQ_API_KEY_02 and NVIDIA_API. Values were not downloaded. This represents up to five text slots and one default vision slot before runtime deduplication, capability checks and cooldown. The local server had **two distinct configured text credentials**, both eligible at the start of the local test. A local Node process cannot read hosted Edge secrets. No new individual key configuration is needed in the hosted function.

The old generic message came from the exhausted-candidate path, which also covered no eligible slots. It concealed the reason the queue ended. There is no historical per-request trace for the student's original failure, so a single upstream cause for that event cannot be established. During local verification Gemini returned 503. A restricted Deno run also reached a Node-only environment diagnostic while processing a valid fallback. The fix isolates that diagnostic, normalizes provider payloads, requests schema-compatible output and adds bounded corrections. On the successful repeat, Gemini returned 503 and real Groq returned a validated two-component answer totaling five marks. Separate API runs passed live Gemini generation and live Groq with a simulated Gemini outage.

The registry handles numbered and underscored aliases, the existing NVIDIA alias, duplicate values, provider disable flags and vision capability. It prioritizes Gemini, rotates within providers, respects cooldowns and Retry-After, and uses a request deadline. The v2 adapter can retry a smaller request after 413 without dropping textbook evidence and retry specific validation failures. Logs use request IDs, model and slot names, counts, order, outcome and bounded error categories. Health state is per process or Edge instance.

The PDF API still owns authentication, retrieval, original page rendering, final citation validation and history persistence. When PDF_RAG_V2_ENABLED=true, it sends the pending row ID, coordinates and optional rendered sheets to pdf-rag-v2. The function rechecks the session and pending owner row and reloads the selected chunks under the caller's RLS. It also supports owner-authorized share/revoke operations. The browser uses owner-scoped database operations and the public snapshot RPC. No unrelated API route changed.

### Current verification

| Check | Result |
|---|---|
| node --import tsx --test tests/*.test.ts | 256 passed, 0 failed, 0 skipped. The previous 30 failures remain resolved. |
| npm.cmd run lint | Passed. This repository defines lint as tsc --noEmit. |
| npm.cmd run build | Passed. Vite reports large chunks and existing extension warnings. Neither local provider credential appeared in built JavaScript. |
| node tests/checkConversations.cjs | Isolated PostgreSQL via PGlite passed rollback, legacy preservation, ownership, four turns, branching, allocation checks, anonymous reads, snapshot scope, privacy checks, denied cross-user access and revocation. |
| node tests/checkPdfPermissions.cjs | PGlite passed read and edit scope, anonymous rejection, owner-only token access, matching evidence, wrong PDF rejection, two competing reservations, conflict on second commit, downgrade during generation, quota, legacy rotation, expiry and revocation. |
| Linked Supabase CLI dry-run | Passed in an isolated copy with remote history freshly fetched. Only 20261228120000_pdf_conversations.sql and 20261229090000_pdf_link_permissions.sql were proposed. The unrelated historical and reindex migrations were excluded. |
| node --import tsx tests/checkTutorBrowser.cjs | Local Vite and headless Chrome passed edits, failure preservation, topic switching, automatic restoration, New Chat, code, two tables, math, raw script suppression, theme switch, both copy options, diagram crop/zoom, separate guest browser, reload, sign-in gate, authorized figure, shared edit and regeneration, follow-up, permission changes and revocation. Browser HTTP and auth were fixtures. |
| deno check --no-config --no-lock supabase/functions/pdf-rag-v2/index.ts | Passed. |
| tests/checkV2.mjs | Actual loopback Deno HTTP test with synthetic user, pending row, document evidence and real provider calls. Anonymous request denied, live fallback passed, both concepts present, total five. |
| tests/checkTextbook.ts --live and --live --fallback | Provider calls passed synthetic Selection Sort multi-page coverage and page 2/3 checks. Supabase was mocked. |
| Live Supabase | Read-only CLI metadata, secret names, migration history and dry-run only. No deployed v2, live student login, live snapshot or hosted NVIDIA generation test. |

### Permission sharing files

- supabase/migrations/20261229090000_pdf_link_permissions.sql
- api/pdf-learning/answer.ts
- src/components/rag/StudyAnswer.tsx, PdfQuestionPanel.tsx and PdfOriginalDiagram.tsx
- src/services/pdfLearning/questionService.ts and shareUrl.ts
- tests/checkPdfPermissions.cjs, checkTutorBrowser.cjs, pdfQuestionAnswer.test.ts and pdfShareUrl.test.ts
- PDF_REPAIR_REPORT.md

The permission changes used local fixtures for providers, authentication and browser HTTP. The live provider and Deno results in this document are from earlier work. No Edge Function files or secrets changed during this update.

### Earlier PDF repair files

- API and generation logic in api/pdf-learning/answer.ts, server/pdfLearning/answerFormat.ts and server/pdfLearning/providers.ts.
- New supabase/functions/pdf-rag-v2/index.ts, supabase/functions/pdf-rag-v2/handler.ts and supabase/migrations/20261228120000_pdf_conversations.sql.
- Frontend in src/main.tsx, src/pages/PdfLearningPage.tsx, src/components/rag/PdfQuestionPanel.tsx, PdfOriginalDiagram.tsx, StudyAnswer.tsx and studyAnswer.css.
- Services in src/services/pdfLearning/questionService.ts, conversations.ts and copyAnswer.ts.
- Configuration and dependencies in vite.config.ts, .env.example, package.json and package-lock.json.
- Tests in tests/checkConversations.cjs, tests/checkTutorBrowser.cjs, tests/checkV2.mjs, tests/pdfChat.test.ts and tests/pdfQuestionAnswer.test.ts. The atomic two-mark assertion now checks the real component label instead of the literal placeholder Answer.

### Review and rollout boundary

No command is required for local review. The existing project has divergent migration history and an unsupported local CLI configuration entry. Do not push the entire local migration set. The isolated dry-run used a temporary configuration without orioledb_version and the fetched linked history.

Only after separate approval, apply the reviewed conversation migration followed by the link permissions migration in the existing project and publish the updated frontend and PDF API. Verify with two hosted accounts before rollout. For optional v2 routing, deploy only pdf-rag-v2 from a compatible Supabase CLI workspace, and set PDF_RAG_V2_ENABLED=true on the PDF API server. Set it back to false for provider rollback. Keep PDF_RAG_EDGE_ENABLED=false unless intentionally using the earlier review adapter. Until migration approval, the current hosted schema cannot persist the new grouping or serve snapshot links. Until function deployment approval, remote-only secret slots are unavailable to the local route.

The browser tests are representative, not a guarantee for all PDFs. Remaining constraints include lexical grounding, ambiguous references, dense or scanned pages, rights to redistribute diagrams, and provider availability. Existing unrelated modules were covered by the available regression suite, not separate live walkthroughs.

---

## Earlier repair record

The following is the historical baseline, retained for the original 30-failure analysis. The current results above supersede earlier deployment instructions and test counts.

## Earlier PDF Tutor verification report

## Result

239 automated tests passed, 0 failed, 0 skipped. The previous run had 204 passes and 30 failures. The local API also passed separate synthetic textbook checks with real provider calls. No Edge Function was deployed, no secrets changed, and no migration was applied to the linked project.

## Original 30 failures

Numbers below follow the failure order in the original full-suite output. The source was inspected together with the failing assertions. There was no baseline before the first repair session.

| # | Failure and cause | Repair or test correction |
|---|---|---|
| 1 | Structured marks and citations expected pages 3 and 4 for a generic answer sharing no supporting terms. | Use an answer referring to both excerpts. Keep exact page and excerpt assertions and verify the adaptive 10-mark budget. |
| 2 | Large retrieval used an unrelated generic answer, an old six-page limit and the length of the Gemini contents array. | Check actual prompt text, inclusion and exclusion of whole evidence blocks, a related answer and the page bound for 20 chunks at three per page. |
| 3 | Diagnostics expected the six-chunk cap on a five-mark request. Term weighting produced fractional stage numbers. | Exercise the six-chunk limit at two marks. Store weighted priority as an integer and keep exclusion and privacy checks. |
| 4 | Groq payload builder created a strict schema that the sender replaced with JSON object mode. | Use strict schema for Groq text by default. Assert the crop field and 4000-token ten-mark budget. |
| 5 | HTTP 429 lost the combined failure explanation and safe warning metadata. | Restore the combined message and bounded warning codes. Check the two-mark 1024-token allowance and one call per key. |
| 6 | Missing-field test expected the former 640-token ceiling. | Assert 2000 for five marks and retain rejection and failure persistence checks. |
| 7 | Escaped quotes and newlines fixture claimed energy conservation using unrelated excerpts. | Supply two supporting passages and a distractor. Check exact cited pages, content and adaptive budget. |
| 8 | Schema rejection lost both-provider status. | Return combined 503 after both fail and do not penalize a key for a bad request. |
| 9 | Failed-generation metadata treated optional legacy crop information as essential, masking wrong field types. | Check core fields separately. Strict new text requests still require the crop field. Reset health between independent mocked cases. |
| 10 | Prior simulated provider failures cooled down later independent diagnostic cases. | Separate simulated requests with fresh provider health and avoid cooldown on HTTP 400. |
| 11 | Invalid Groq fallback lost the Gemini failure context. | Reject malformed JSON, retain the combined failure and do not save an answer. |
| 12 | Truncated fallback asserted an obsolete five-mark budget. | Assert 2000 tokens and retain rejection without rewriting text. |
| 13 | Groq length termination returned 502 without finish or token diagnostics. | Preserve combined 503, report finish reason, actual usage and configured limit separately, and reject the partial payload. |
| 14 | Dual truncation produced only the last provider error. | Keep both-provider failure semantics and failed history status. |
| 15 | Output-token throttling lost its category. | Identify OTPM using a fixed category and avoid logging the upstream body. |
| 16 | Gemini authorization failures became generic 503 responses. | Preserve 502 and the safe authentication explanation after fallback fails. |
| 17 | Dual failure lost request-rejection diagnostics. | Restore allowlisted status, model, category and code data and retain one failed history row. |
| 18 | The original Groq 400 event was missing. | Emit one development request-failure event and separate structure-only details. |
| 19 | Echoed PDF text was suppressed without the expected safe marker. | Allow only fixed diagnostic messages, including the redaction marker. |
| 20 | MAX_TOKENS lost the combined failure explanation. | Reject before parsing and preserve failed status and fallback context. |
| 21 | Seven-mark test assumed the old 768-token ceiling. | Assert 2800, the exact marks instruction and a single insert. |
| 22 | Six-mark test assumed the same old ceiling. | Assert 2400 and preserve the evidence coverage instruction. |
| 23 | Markdown checks required punctuation even for complete list labels and misclassified malformed list items. | Check list structure and dangling endings before punctuation, preserving complete list items, tables and fences. |
| 24 | Groq compatibility test found JSON object mode instead of strict schema. | Keep strict text mode and omit reasoning_effort. Vision and explicit object-mode models use JSON mode with local validation. |
| 25 | Timeout test coupled the timeout to the obsolete 1100-token limit. | Preserve the 25-second timeout and use 2000 tokens for five marks. The network timeout test checks the actual timeout diagnostic. |
| 26 | A complete concise explanation without final punctuation was rejected. | Accept complete concise prose while checking dangling articles, connectors, verbs, list structure and provider finish status. |
| 27 | Cooldown test assumed Gemini would retry immediately after a 503 and expected the previous combined error. | Both failed keys cool down. Assert no second call to either and keep combined status for these configured providers. |
| 28 | A test explicitly required known false positives for grammatical short sentences. | Assert acceptance for grammatical endings and rejection for the two incomplete examples. |
| 29 | The parser test also required those false positives. | Verify exact preservation of each complete response through parsing. |
| 30 | The schema-failure fixture actually returned a successful Gemini answer. | Simulate Gemini unavailability and a real Groq HTTP 400 json_validate_failed envelope. Require a failed response and one Groq attempt. |

No failing tests were removed or skipped. Provider fixtures, budgets, grammatical expectations and citation evidence were updated where the previous expectations conflicted with the requested behavior. Token limits are ceilings, not target lengths.

## Retrieval, generation and UI changes

- The panel resolves explicit topics independently. A reference selects one appropriate earlier turn. The server checks the reference again. The exact Bubble Sort, Selection Sort, time complexity, Binary Search and algorithm sequence is covered. Previous answers are contextual only. Each turn and edit runs retrieval again.
- Page-aware extraction preserves lines, NFC text and logical breaks. It uses conservative two-column detection and overlapping chunks. Independent searches run together. Focused misses trigger additional term searches. Neighbours can cross page boundaries. Exact token matches influence ranking. Marks and question complexity set context and generation budgets.
- Validation checks finish reasons, code fences, table shape, lists, relevant term overlap, requested formulas and algorithm steps. A targeted correction can run for specific omissions within the remaining time budget. Unsupported payloads remain unsupported. Marks are allocated server-side. Long step labels no longer stop at five words.
- Citation generation scores excerpts from the selected document, removes duplicate pages, excludes generic figure words, and checks explicit PDF page references. Physical pages remain navigation targets. Recognized standalone Page labels can supply printed numbers.
- Edit creates a new version. Cancel and provider failure leave the original intact. Successful edits discard subsequent turns from the active branch while retaining saved history. The UI displays the marks breakdown, copies the saved Markdown and renders stored diagrams with zoom.
- A live vision check returned a caption-only crop. For sparse single-figure pages the renderer now measures the visible ink, adds padding and includes the entire figure. Tiny unverified boxes on dense pages fall back to a labelled page preview. Up to twelve pages can be reviewed in labelled sheets.

## Verification performed

| Check | Actual result |
|---|---|
| node --import tsx --test tests/*.test.ts | 239 passed, zero failures, cancellations and skips |
| npm.cmd run lint | Passed. This repository uses tsc --noEmit as lint. There is no separate ESLint script. |
| npm.cmd run build | Passed with a bundle-size advisory |
| deno check --no-config --no-lock supabase/functions/pdf-rag-generate/index.ts | Passed |
| node tests/checkReindex.cjs | Passed in isolated PGlite PostgreSQL using the project chunk schema and policies, synthetic users, document and history. Verified transaction rollback, duplicate and empty input rejection, ownership, refresh and unchanged history. |
| node --import tsx tests/checkTutorBrowser.cjs | Headless Chrome and local Vite passed root edit, marks, cancel, dependent follow-up, failed regeneration, independent replacement, branch reset, saved answer reopening, table, code, clipboard including Windows line endings, original vector crop, raster page preview, zoom and stale figure removal. Auth, history, storage and answer HTTP calls were mocked. |
| node --env-file=.env --import tsx tests/checkTextbook.ts --live | Real Gemini returned HTTP 200. PDF.js extraction, chunking, the local API and validation produced the minimum, swap, repetition, quadratic time and constant space, with only physical pages 2 and 3 cited. |
| Same command with --fallback | Simulated Gemini 503, real Groq 200, same algorithm coverage and page assertions passed. An earlier genuine Gemini 504 also fell back to Groq successfully. |
| Same command with --diagram | Live Gemini identified Figure 1.1 on page 2 only. The corrected normalized crop 60,51,872,571 contained the caption, both vector blocks and arrow. |
| Edge HTTP contract | Mocked authorization, ownership, evidence reload, rejected truncation, three Groq aliases, NVIDIA fallback, replay throttling and secret non-disclosure passed. |

Live checks used generated PDFs and local provider credentials. The database, user session, search RPC and history writes in those tests were simulated. No student PDF or authentication token was sent to a provider. Live provider behavior is variable. The browser and SQL scripts use playwright-core with installed Chrome, and @electric-sql/pglite, respectively. These were installed as external verification tools, outside the application manifest.

## Supabase status

The linked project is zsbtxwiumftuknheynrh. Read-only inspection confirmed the PDF document, chunk and history columns, owner policy names and search RPC signature. Separate ai_tutor tables also exist. No student rows were queried. The current checkout uses pdf_document_chunks and search_pdf_document_chunks. A separate matching RPC exists, but this table has no embedding column. No incompatible vector store was substituted.

The CLI listed ai-tutor, ai-tutor-process-pdf, process-pdf and pdf-study among other functions. The ai-tutor source download stopped on a path outside the CLI extraction directory. Its available entry file and the downloaded pdf-study files showed authenticated access and runtime environment reads. Local aptitude generation also uses server environment keys.

Verified secret names include GEMINI_API_KEY, GROQ_API_KEY, GROQ_API_KEY1, GROQ_API_KEY_02 and NVIDIA_API. Names alone cannot establish whether values are distinct, valid or funded. Secret values were not downloaded. The new handler reads configured aliases at runtime, deduplicates keys, rotates them and cools down failures. Gemini has priority. Other visual providers need an explicit compatible vision model. The Edge handler verifies the bearer session and pending question, reloads evidence under user RLS and uses fixed provider endpoints. No service-role key is required. Health and replay state are per runtime instance.

The new Edge Function remains local for review by request. PDF_RAG_EDGE_ENABLED defaults to false. Remote-only secrets are therefore unavailable to the running local route. No deployment command is required for local use. After review, enabling the remote path requires deployment of pdf-rag-generate and setting PDF_RAG_EDGE_ENABLED=true in the API server environment. Deployment and live NVIDIA generation remain unverified.

## Reindexing

No remote migration was applied. The checked-in CLI configuration contains an unsupported orioledb_version entry, and the checkout and linked migration histories differ. The linked dry-run used a temporary configuration without that entry and a fresh copy of the remote migration history plus only 20261228090000_refresh_pdf_index.sql. The dry-run succeeded and proposed exactly that one migration. No migration history was repaired or reset.

The forward-only function is security invoker. It locks the caller's ready document, checks nonempty input, and replaces only derived chunks in one transaction, preserving the original on failure. Existing indexes immediately benefit from query and ranking changes. New extraction and chunk boundaries require reprocessing existing documents. To enable that option after review, run only supabase/migrations/20261228090000_refresh_pdf_index.sql in the existing project's SQL editor, then select Refresh PDF index for the desired document. Do not push the divergent historical migration set.

## Files in this repair

- api/pdf-learning/answer.ts and api/pdf-learning/process.ts
- server/pdfLearning/answerFormat.ts, intent.ts, pdfProcessing.ts and providers.ts
- src/components/rag/PdfQuestionPanel.tsx and PdfOriginalDiagram.tsx
- src/pages/PdfLearningPage.tsx and src/services/pdfLearning/questionService.ts
- vite.config.ts and .env.example
- supabase/functions/pdf-rag-generate/index.ts and supabase/migrations/20261228090000_refresh_pdf_index.sql
- tests/pdfQuestionAnswer.test.ts, pdfConversation.test.ts, pdfEdge.test.ts, pdfProcessing.test.ts and fixtures/pdfFixtures.ts
- tests/checkTutorBrowser.cjs, checkReindex.cjs and checkTextbook.ts
- PDF_REPAIR_REPORT.md

## Remaining limits

The full deployed student workflow was not exercised. Exact factual entailment cannot be guaranteed by lexical checks. Arbitrary layouts, formulas, implicit references, multiple figures on one page and dense diagram crops remain challenging. OCR is unavailable for fully scanned textbooks. Reopening a saved row restores its answer and citations, not an entire persisted thread. The local entry points and the linked project's separate deployed AI Tutor implementation should not be assumed to be identical.
