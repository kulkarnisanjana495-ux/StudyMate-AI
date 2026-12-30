# PDF RAG repair — local testing candidate

Changed only API answer generation, answer context selection, Markdown validation, and added targeted tests. Existing Supabase migrations and other modules are unchanged. No deployment or database operation was performed.

## Run on Windows
1. Extract into a separate folder. Copy your existing `.env` into this folder (not included for security).
2. Run `npm install` and `npm run dev` using Node 22.13+.
3. Upload/prepare a PDF and test 2, 5, 7, 10 and custom marks. Test comparison tables, code, multi-page questions and questions absent from the PDF. Test fallback by temporarily removing GEMINI_API_KEY locally and restarting the dev server. Restore it afterward.
4. Run `npm run lint`, `npm run build`, and `npx tsx --test tests/pdfQuestionAnswer.test.ts` before deployment. Some older tests may assert the previous retry or retrieval behavior and require updating after review.
5. Targeted tests: `node --experimental-strip-types --experimental-transform-types --test tests/ragRepair.test.ts` (5 passed in Node 22.16).

## Changes and limitations
- Gemini primary, Groq fallback; only normal finish reasons and validated responses accepted. Groq JSON mode replaces strict schema mode; local validation remains mandatory. Existing configured model names retained; optional GEMINI_MODEL and GROQ_MODEL environment overrides. Model availability and vision/JSON support have not been verified live.
- Broader marks-aware retrieval, generalized search terms, larger output budgets, and more time for fallback. Hosting must support the 60-second handler duration. Larger requests can increase latency or trigger provider limits.
- Removed partial-response salvage and destructive Markdown cleanup; unsupported answers retain unsupported status. Multiple tables and fenced code are validated without modifying the answer. Marks distribution is indicative, not an official grading scheme.
- Citation excerpts come from retrieved PDF chunks; unrelated zero-overlap fallback citations removed. Semantic citation accuracy and completeness are not guaranteed; retrieval remains lexical and bounded. Scanned PDFs may need OCR not provided here.
- Full dependency build, integration suite and live provider calls were not run. This is a test candidate, not a production-verified release.
- .env, .git, node_modules and dist excluded. Keep your original project and secrets separately. Do not overwrite your original working folder until testing succeeds.

## Follow-up update
The PDF question panel now offers a follow-up composer with editable marks, uses the existing Gemini/Groq endpoint and same-PDF context, and keeps earlier answers expandable during the current session. Saved answers remain individually available in history; thread relationships are not persisted. API key storage is unchanged. TSX syntax checked; live API and full build not verified.

## Original PDF diagrams
For a diagram request, the vision provider selects a source page and normalized bounding box. The browser downloads the original PDF through authenticated storage and renders/crops that page using PDF.js. If coordinates are missing or invalid, it displays the full source page instead. Metadata is stored in existing source_pages JSON; no migration. Existing history without diagram metadata needs regeneration. Current search inspects at most three candidate pages and supports one figure per answer. Live provider vision compatibility and browser build/rendering are not verified. Provider API key configuration is unchanged.
