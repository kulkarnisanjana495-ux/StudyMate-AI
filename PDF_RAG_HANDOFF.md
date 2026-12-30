# StudyMate AI PDF RAG Technical Handoff

This document describes the current PDF Learning implementation in this project tree. It is a code-level snapshot, not proof of the deployed application or remote Supabase state. No remote Supabase objects were changed.

## 1. Architecture

### User flow

1. The protected `/modules/pdf-learning` route opens the subject/PDF library.
2. A signed-in user creates or selects a subject, uploads one or more PDFs, and selects a PDF to process.
3. After processing, the user selects the PDF, enters a question, chooses marks (including custom marks supported by the current application), and submits. Existing question history and follow-up questions are available in the panel.
4. The answer endpoint retrieves evidence, asks Gemini first and Groq on fallback, validates the response, formats marks distribution and source references, and persists the result. The UI renders the answer as Markdown.

### Important files

| File | Responsibility |
|---|---|
| `src/App.tsx` | Protected PDF Learning route. |
| `src/pages/PdfLearningPage.tsx` | Subject and document library, upload/processing controls, and PDF selection. |
| `src/components/rag/PdfQuestionPanel.tsx` | Question/marks entry, answer and history display, Markdown rendering, citations, and follow-ups. |
| `src/services/pdfLearning/pdfLearningService.ts` | Supabase subject/document operations, PDF upload, and source-page access. |
| `src/services/pdfLearning/questionService.ts` | Calls the PDF APIs and loads answered history. |
| `api/pdf-learning/process.ts` | Authenticated PDF processing endpoint and chunk persistence. |
| `api/pdf-learning/answer.ts` | Auth, retrieval orchestration, context/prompt construction, provider requests, answer persistence, timing/provider diagnostics, and development-only Markdown/retrieval diagnostics. |
| `server/pdfLearning/auth.ts` | Bearer-token verification, authenticated Supabase client, and API error responses. |
| `server/pdfLearning/pdfProcessing.ts` | PDF text extraction, page rendering for diagram requests, and page-local chunking. |
| `server/pdfLearning/answerContext.ts` | Deduplication, context selection limits, overlap merging, page-labeled context formatting, and safe candidate-versus-selected metadata. |
| `server/pdfLearning/answerFormat.ts` | JSON/answer validation, PDF concept matching, Markdown checks and diagnostic metadata, server-derived marks distribution, and answer formatting. |
| `server/pdfLearning/groqProviderGate.ts` | Process-local Groq serialization and rate-limit cooldown handling. |
| `vitePdfApiPlugin.ts` | Local Vite middleware for the two PDF API endpoints; forwards route response statuses. |
| `tests/pdfQuestionAnswer.test.ts` | Mocked retrieval/provider/validation/diagnostic tests, including no-content diagnostic assertions. |
| `tests/pdfProcessing.test.ts` | PDF extraction, chunking, rendering, and figure-label tests. |
| `tests/pdfQuestionHistory.test.ts` | Answered-history filtering and ordering tests. |

### Authentication, Supabase, and storage

The browser Supabase client uses the public URL/anonymous-key configuration. API routes verify the bearer token with Supabase Auth and use an authenticated client, so row-level security applies; the PDF routes do not need a service-role key.

The local migrations describe these PDF resources:

- `pdf_subjects`: user-owned subject folders.
- `pdf_documents`: user-owned PDF metadata and processing state.
- `pdf_document_chunks`: extracted page/chunk text and its English full-text search vector.
- `pdf_question_history`: question, marks, answer, page-source snapshots, and pending/answered/unsupported/failed status.
- Private Storage bucket `pdf-learning`, limited by the migration to PDF files up to 25 MiB. Storage policies scope objects to the owning user and document.

Relevant RPCs:

- `claim_pdf_document_processing(p_document_id, p_stale_before)`: atomically claims an eligible or stale processing job for the authenticated user.
- `search_pdf_document_chunks(p_document_id, p_query, p_limit)`: performs scoped PostgreSQL full-text search and returns page, chunk, content, and `ts_rank_cd` score. It uses `websearch_to_tsquery('english', ...)`.

The local migration sequence is:

1. `supabase/migrations/20261009_create_pdf_learning_tables.sql` — subjects, documents, ownership policies, storage bucket/policies.
2. `supabase/migrations/20261009120000_create_pdf_rag_history.sql` — chunks, search/claim RPCs, question history, related policies/grants.
3. `supabase/migrations/20261116120000_allow_custom_pdf_question_marks.sql` — changes history marks to an integer and replaces the 2/5/10-only constraint with a positive-marks constraint while retaining existing values.

These files describe intended schema, not actual remote migration history. Remote Supabase state has **not** been verified in this handoff. Do not run migrations or `supabase db push` based on this document.

## 2. Current implementation

### Upload and processing

- PDFs are uploaded to the private `pdf-learning` bucket and associated with a subject/document row.
- `/api/pdf-learning/process` verifies the user and document, claims processing through the RPC, downloads the stored file, checks its PDF signature and size, and extracts selectable text with PDF.js.
- Pages with no selectable text do not produce chunks. If the entire document has no selectable text, processing reports that OCR is unavailable; scanned/image-only PDFs are not OCR’d.
- Text is chunked per page at approximately 1,200 characters with 160 characters of overlap. Chunks are saved in batches. Processing returns page/chunk counts and a warning when some pages have no extractable text.
- Diagram questions have a separate bounded visual path: the endpoint downloads the PDF, identifies up to three candidate pages (or samples pages as a fallback), and renders images for the provider. This is not a general OCR pipeline.

### Retrieval and context

For a question, `retrieveQuestionChunks` currently:

1. Queries the exact question and an OR-expanded query built from up to 12 non-stopword terms, requesting up to eight matches for each.
2. Adds a focused `data models` search (up to 12) only when that phrase occurs in the question.
3. Looks up adjacent chunks around up to three high-ranked anchors.
4. If fewer than 12 candidates have accumulated, searches up to the first three question terms, requesting up to four matches per term.
5. Deduplicates candidates, prioritizes retrieval stage and full-text score, then applies context selection.

The selector retains at most six chunks and 5,600 characters, with no more than two chunks from one page. It favors higher retrieval stage/score, so relevant evidence may be excluded by ranking or caps. `formatAnswerContext` orders selected chunks by page/chunk and merges consecutive overlapping chunks when a sufficient overlap is found; each context block is labeled with its PDF page.

The existing retrieval log includes stage counts and selected page/chunk coordinates. A new development-only selection diagnostic reports the candidate count before selection/deduplication, unique-content count, selected count, candidate and selected coordinates, page, retrieval stage, and raw retrieval score. Excluded candidates are labeled with `six_chunk_limit`, `5600_character_limit`, `two_chunks_per_page_limit`, `duplicate_content`, or `empty_content`. Their raw score is compared with the lowest selected raw score; this comparison does not change selection, and retrieval stage remains the higher-priority sort key. No question or chunk text is included. These metadata do not establish that selected evidence contains every concept needed for a request.

### Prompt, providers, and output limits

The shared prompt directs the provider to use only supplied PDF evidence, review all supplied chunks, create an internal checklist of relevant categories/components/steps/explanations/examples/comparisons, and scale explanation depth to marks. It asks for completed sentences, list items, and tables. Data-model questions also receive evidence-derived concept instructions.

Provider order is **Gemini primary, Groq fallback**:

- Gemini model: `gemini-3.8-flash`; low thinking level; JSON response/schema mode. Output caps use a marks‑based scaling formula: `min(8192, max(600, marks * 300))` tokens. This gives ~600 tokens at 2 marks, ~1,500 at 5 marks, and ~3,000 at 10 marks, with upward scaling for higher mark values. (Previously: 500 at 2, 1,100 at 5, 2,200 at 10, formula min(8192, max(900, marks*300)).)
- Groq model: `qwen/qwen3.8-27b`; `reasoning_effort: low`; strict JSON Schema response format. Its completion cap is `min(1536, max(384, marks × 192))` (384 at 1‑2 marks, 960 at 5 marks, and 1,536 at 10 marks or higher).
- Both provider schemas require `supported` (boolean), `answer` (string), `diagram_requested` (boolean), `diagram_available` (boolean), `diagram_page` (integer), and `figure_number` (string). Groq sets `strict: true` and `additionalProperties: false`. The provider does not supply marks allocation; the server derives it.
- The route makes one Gemini attempt and, if that fails or its answer is invalid, one Groq fallback attempt. It does not run answer-repair loops or retry provider requests. The Groq gate serializes requests within one process and observes rate-limit cooldowns; it is not a cross-instance shared lock.

### Validation, citations, and history

`parsePdfAnswer` validates JSON shape, required fields/types, a nonempty answer, Markdown completeness, diagram fields/page verification, optional legacy coverage metadata, and the answer’s evidence model coverage where applicable. It rejects provider-supplied marks-distribution text. For supported answers, the server derives answer components and a marks distribution from the answer, then formats that distribution for display.

The Markdown validator has been reordered to check `findIncompleteListItemFailure` before the `unclosed_bold_markers` check. This prevents valid answers containing a stray `**` from being falsely rejected as `unclosed_bold_markers` when they are actually incomplete list items. The `unclosed_code_markers` check (`\`g`) remains in its original position.

A separate development-only, content-free diagnostic `diagnoseTruncatedEndingReason` sub-classifies `incomplete_markdown_truncated_ending` rejections into `trailing_ellipsis` (answer ends with `...` or `…`) or `dangling_final_line` (non-list final line ends in a dangling word such as `for`, `of`, `is`, `can`, `depends`). It returns `null` unless `hasIncompletePdfAnswerMarkdown` rejects with `incomplete_markdown_truncated_ending`, and never logs answer text, line content, tokens, questions, or PDF content - only the safe sub-reason category. The route emits this metadata-only diagnostic in development when an answer is rejected with `incomplete_markdown_truncated_ending`. Validator acceptance/rejection behavior is unchanged.

Known validator false positives (documented, behaviour unchanged): complete sentences/questions ending in a dangling word — e.g. `That's what it's used for.`, `It depends.`, `Yes, it can.`, `The answer is.`, `What does it contain?` — are currently rejected as `incomplete_markdown_truncated_ending`. These are locked in by regression tests; no validator change was made.

`validateEvidenceModelCoverage` is specific to supported data-model questions; it is not a general semantic completeness checker for every PDF topic. It extracts required concepts from retrieved evidence, checks normalized wording and predefined aliases, and applies marks-aware coverage rules. A concept extracted from an evidence heading is now required only when `modelConceptHasExplanation(evidence, concept)` confirms meaningful supporting text in the retained evidence; heading-only concepts with no supporting explanation are no longer required. This prevents `required_pdf_concept_missing` for concepts whose evidence is a heading only. Development logs report concept IDs, match status, fixed match-rule identifiers, or a safe no-match reason; they do not include the answer or retrieved PDF text. Prompt construction (`api/pdf-learning/answer.ts`) and answer validation (`server/pdfLearning/answerFormat.ts`) share the same evidence-supported concept set through `extractPdfModelConcepts`.

Page references are constructed from retrieved chunks, selecting a short, answer-relevant excerpt per page; a verified diagram page can also be included. The references are stored as page/excerpt snapshots in history. They are not an independent proof that every answer claim is supported.

The answer endpoint creates a pending history row before generation. A supported result is saved as `answered`; an unsupported result is saved as `unsupported`; failures are marked `failed`. The history query and UI list include only `answered` entries. The currently returned answer is displayed after submission, while failed/unsupported records do not become normal answered-history items.

Implemented behavior includes PDF upload/processing, text RAG, marks selection, answer generation, citations, diagrams, question history, follow-ups, and Gemini-to-Groq fallback. OCR, embedding/vector retrieval, and a generic semantic completeness guarantee across arbitrary topics are **not** implemented.

## 3. Previous fixes and decisions

- **Evidence coverage:** Prior rigid coverage metadata requirements caused valid answers to fail on exact wording/order/format. `coverage_points` is no longer required by provider schemas; legacy metadata is optional and checked more flexibly. The server derives marks components from the answer. This did not remove the data-model evidence validation.
- **Data-model concept validation:** Evidence-derived required concepts and aliases were added, with marks-aware requirements. Development-only diagnostics now reveal which canonical concept matched, the matching rule, or a safe reason for no match.
- **Topic completeness prompt:** A shared checklist instruction was added for both providers to inspect all supplied chunks and cover relevant points at mark-appropriate depth. This improves prompting but cannot recover evidence excluded before generation, and it is not a general semantic validator.
- **Incomplete Markdown:** Structural checks reject some truncated endings, dangling list items/headings, and incomplete tables. Investigation reproduced a false positive: a valid item such as `- The relational model:` followed by an indented explanation can be rejected because the validator analyzes the bullet line alone and recognizes the noun phrase as unfinished. Newly added development-only diagnostics report the validation sub-rule, line number, continuation presence, final/intermediate position, and structural line class without line text. The actual live answer in the latest failure has not been inspected, and validator behavior remains unchanged.
- **Groq structured-output diagnostics:** The development-only HTTP 400 `json_validate_failed` diagnostic reports status, code/type, `failed_generation` presence, length, `failedGenerationAssessment`, and `failedGenerationStructure` (`missing`, `empty`, `non_text`, `valid_json`, `truncated_json_prefix`, `tag_or_xml_prefix`, `non_json_text`) without logging generated text or arbitrary provider-supplied field names.
- **Retrieval diagnostics:** Newly added, development-only metadata compares pre-selection candidates to selected chunks and records exclusion reasons and safe score comparisons. The underlying selector, ranking order, caps, and context formatting remain unchanged.
- **Provider retries/repairs:** The current design does not issue extra repair calls. Earlier repair paths added latency and token use, made strict-JSON failures harder to reason about, and risked worsening the known Groq quota pressure. Each request uses one Gemini attempt and, if necessary, one Groq fallback; do not reintroduce repair calls without explicit approval and measured evidence.

- **Groq key fallback:** Both `GROQ_API_KEY1` and `GROQ_API_KEY2` are now read from environment variables. The fallback logic tries the primary key first, then the secondary key on transient errors (rate limits/429, auth errors 401/403). Schema validation errors (400) stop the fallback loop since the same invalid request would fail again with another key. A `let groqStarted = 0;` variable is declared before the try loop and set to `Date.now()` before each `generateWithGroq` call, allowing the catch block to reliably track request duration.
- **Status discrepancy & duplicate error log:** The combined Gemini 503/429 + Groq 400 path in `POST` returns HTTP 503, while `generateWithGroq` throws `ApiError(502)` after logging the original Groq `400`. Previously, `POST` caught that `ApiError` and emitted a second `[pdf-learning] Groq request failed` log with `status: 502, reason: 'fallback_provider_failure'`. `POST` now only calls `logProviderFailure` for non-`ApiError` exceptions so Groq's original `400` and `json_validate_failed` remain the sole provider-failure log without altering HTTP response behavior.
- **Last reported verification after topic-completeness work:** PDF answer tests passed 104/104, TypeScript check passed, and the production build passed with existing warnings. The handoff itself is documentation-only; these results were not rerun for this file.

## 4. Current unresolved issues

### A — Incomplete-list validation

- Live logs show Groq `finishReason: stop`, about 390/1536 completion tokens (capped by `marks * 128`, floored at 384, ceiling at 1,536), and `incomplete_markdown_incomplete_list_item`.
- A synthetic, content-free case confirmed a false positive for a continued Markdown list item (`- The relational model:` followed by an indented explanation).
- New metadata can show whether a similar live failure had an indented continuation and identify the rule/line without disclosing content.
- The actual live answer has not been inspected. It is not yet known whether the specific output was genuinely unfinished or only matched the validator bug.

### B — Groq JSON validation error

- Live Groq fallback requests returned HTTP 400 `json_validate_failed` with short `failed_generation` lengths (5, 7, 13, 14 characters, and previously 0).
- Schema and model compatibility were verified against Groq docs (`qwen/qwen3.8-27b` supports `strict: true` and `reasoning_effort: 'low'`). A plausible unverified cause is `reasoning_effort: 'low'` exhausting most of the `384–768` `max_completion_tokens` budget (or emitting a `<think>` prefix with `reasoning_format` omitted), leaving truncated JSON or non-JSON text.
- Current diagnostic logs now include `failedGenerationStructure` to distinguish truncated JSON prefixes from tag/XML prefixes or other non-JSON text without exposing generated content.

### C — Retrieval completeness

- The selected context is capped at six chunks and 5,600 characters, with a two-chunk-per-page limit. Development logs now identify candidate/selected coordinates, stages, scores, and the selector exclusion reason.
- Candidate ranking and selection can exclude relevant evidence. There is no confirmed evidence that excluded context caused the reported failures because the affected selected PDF context has not been examined.

### D — Gemini quota

- Gemini has repeatedly returned HTTP 429/503, so the single Groq fallback is important. The route and diagnostics do not establish when the quota will recover.

## 5. Next steps for the next assistant

1. **Use the new diagnostics to inspect one affected request locally.**
   - With the user’s authorization and access to local diagnostic material, inspect the affected generated answer and selected context locally without printing complete questions, answers, or PDF text into terminal logs.
   - Correlate the Markdown validation rule/line/continuation fields with the locally inspected output. Use candidate and selected coordinates/stages/scores to determine whether relevant chunks were excluded.
   - Treat an empty `failed_generation` only as an empty diagnostic field, not evidence that the actual model response was empty.
2. **Make a separate, evidence-supported implementation decision.**
   - The diagnostics did not fix the known Markdown false-positive or change retrieval. If local inspection confirms the false positive, add a narrowly scoped validator change and tests that preserve rejection of genuinely unfinished items. If retrieval exclusion is confirmed, propose the smallest selection improvement separately.
   - Do not make either behavioral change merely because a diagnostic identifies a condition.
3. **Verify live behavior only when authorized and available.**
   - Run the PDF test suites, TypeScript check, and production build after any subsequent change.
   - Live provider and remote Supabase behavior remain unverified; do not claim reliability from mocked tests alone.

## 6. Safety and scope restrictions

- Never expose API keys, authorization headers, `.env` contents, or environment-variable values.
- Never log complete questions, answers, prompts, or retrieved PDF text. Keep diagnostics development-only, bounded, and metadata-focused.
- Do not reset the database, delete user data, or modify remote Supabase objects without explaining the exact change and obtaining approval.
- Do not run migrations or `supabase db push` blindly. The remote schema/migration history is unverified.
- Do not modify Aptitude, Quiz Mock, PDF Learning behavior outside the approved fix, or unrelated modules.
- Preserve existing functionality and the current light-theme UX.
- Do not change provider settings, model, schema, token limits, prompts, retrieval strategy, or validation rules without evidence and approval appropriate to the change.
- Do not weaken answer validation merely to make answers pass. Do not add retries or repair calls without explicit approval.

## 7. Environment and testing

Required variable **names** (values intentionally omitted):

- Provider: `GEMINI_API_KEY`, `GROQ_API_KEY1`.
- Supabase browser configuration: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
- Supabase API-route aliases accepted by the server: `SUPABASE_URL`, `SUPABASE_ANON_KEY`.
- `NODE_ENV` controls development-only diagnostics. `DISABLE_HMR` is an optional local Vite setting.

The PDF answer route uses `GROQ_API_KEY1`; `GROQ_API_KEY` is not its fallback key. Never copy values from `.env` into code, logs, or this document.

Use Node.js `>=22.13.0`. From the project root:

```powershell
npm run dev
npx tsx --test tests\pdfQuestionAnswer.test.ts
npx tsx --test tests\pdfProcessing.test.ts
npx tsx --test tests\pdfQuestionHistory.test.ts
npx tsx --test tests\aptitudeModule.test.ts
npm run lint
npm run build
```

`npm run dev` starts Vite on port 3000 and registers the local PDF API middleware. `npm run lint` is the project TypeScript check (`tsc --noEmit`). `npm run test:pdf` runs only `tests/pdfProcessing.test.ts`; it does not run the PDF answer/history suites. The Aptitude test is listed only as an unrelated-module regression guard when a change could affect shared infrastructure.

Verification for the current Groq diagnostic cleanup:

- `npx tsx --test --test-name-pattern="Groq" tests\pdfQuestionAnswer.test.ts` — 41 passed, 0 failed.
- `npx tsx --test tests\pdfQuestionAnswer.test.ts` — 113 passed, 1 pre-existing failure in `malformed Markdown and unfinished answers are rejected` (`hasIncompletePdfAnswerMarkdown('- **')` returns `'unclosed_bold_markers'` rather than `'incomplete_list_item'`; Markdown validation was not modified).
- `npm run lint` — passed (`tsc --noEmit`).
- `npm run build` — passed. It emitted the existing Vite native config-loader/import-extension warnings and a large-chunk warning.

These are local automated/mocked checks. No live Gemini/Groq request or remote Supabase migration verification was performed.

### Change record for this diagnostic cleanup

Changed files:

- `api/pdf-learning/answer.ts`
- `server/pdfLearning/answerFormat.ts`
- `tests/pdfQuestionAnswer.test.ts`
- `PDF_RAG_HANDOFF.md`

The Git worktree was already non-clean at task start on `feature/pdf-rag`: tracked changes included `.env.example`, `package.json`, `src/App.tsx`, `src/components/Sidebar.tsx`, `src/pages/DashboardPage.tsx`, and `vite.config.ts`; many PDF/Aptitude source, test, API, and migration paths were already untracked. These unrelated entries were preserved and not cleaned up.

Implemented and verified locally: `classifyFailedGenerationStructure` / `failedGenerationStructure` on Groq HTTP 400 `json_validate_failed` diagnostics (`missing`, `empty`, `non_text`, `valid_json`, `truncated_json_prefix`, `tag_or_xml_prefix`, `non_json_text`) without logging generated text; suppression of the duplicate/misleading `status: 502, reason: 'fallback_provider_failure'` log in `POST` when `generateWithGroq` rejects with `ApiError`; and regression tests covering all `failed_generation` structures and single-log HTTP 400 preservation. Also added: development-only `diagnoseTruncatedEndingReason` in `server/pdfLearning/answerFormat.ts` (sub-classifies `incomplete_markdown_truncated_ending` into `trailing_ellipsis` / `dangling_final_line`, content-safe), wired into `logMarkdownValidationDiagnostic` in `api/pdf-learning/answer.ts`, and regression tests in `tests/pdfQuestionAnswer.test.ts` covering the new diagnostic, documented validator false positives (behaviour unchanged), retrieval stage priority, character-budget exclusion, adjacent-chunk exclusion, deduplication, and overlap merging.

Implemented and verified locally: evidence-supported concept filtering in `extractPdfModelConcepts` (`server/pdfLearning/answerFormat.ts`) — a concept extracted from an evidence heading is required only when `modelConceptHasExplanation(evidence, concept)` confirms meaningful supporting text; heading-only concepts are no longer required. Prompt construction (`api/pdf-learning/answer.ts`) and validation (`validateEvidenceModelCoverage`) share the same filtered set with no duplicated logic. Regression tests in `tests/pdfQuestionAnswer.test.ts` cover heading-with-explanation (still required), heading-only (not required), unrelated-text keyword (not extracted), mixed support (only supported concepts required), and rejection when a supported concept is missing from the answer.

Implemented but not live-tested: the new `failedGenerationStructure` field and single-log behavior in an actual running provider request. Their behavior is covered by local mocked tests only.

Still unresolved: whether the actual live incomplete-list failure is a validator false positive, whether any needed retrieval candidates were excluded, why Groq returned short 5–14 character `failed_generation` outputs (reasoning-token exhaustion vs. `<think>`/prefix emission), and Gemini quota recovery.

## 8. Suggested first files to open

For answer failures, start with `api/pdf-learning/answer.ts`, `server/pdfLearning/answerFormat.ts`, and `tests/pdfQuestionAnswer.test.ts`. For candidate selection, inspect `retrieveQuestionChunks` in `api/pdf-learning/answer.ts` and `server/pdfLearning/answerContext.ts`. For extraction/processing, inspect `api/pdf-learning/process.ts` and `server/pdfLearning/pdfProcessing.ts`. For UI/history/citations, inspect `src/components/rag/PdfQuestionPanel.tsx` and `src/services/pdfLearning/questionService.ts`.
