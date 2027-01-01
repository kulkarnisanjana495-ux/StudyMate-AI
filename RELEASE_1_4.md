# StudyMate AI v1.4.0 release rehearsal

Frontend follow-up on feature/v1.4.0-collaboration-papers at 1035db3. The previous frontend baseline for compatibility tests is 4892908. Run from the repository root in PowerShell. The new tests follow the existing local PGlite and Playwright fixture layout. They use synthetic identities and data. Chrome must be installed.

## Local checks

```powershell
npm.cmd ci
npm.cmd install --no-save --prefix node_modules/.cache/diagram-pg @electric-sql/pglite@0.6.4
npm.cmd install --no-save --prefix node_modules/.cache/apt-browser playwright-core@1.66.1
npm.cmd run lint
npm.cmd test
node --test tests/v14Integration.mjs
npm.cmd run build
node --test tests/v14Browser.mjs
node --import tsx tests/pdfCollaborationBrowser.mjs
node tests/aptitudeLatency.mjs --baseline
node tests/aptitudeLatency.mjs
deno check --no-lock --config supabase/functions/aptitude-generate/deno.json --node-modules-dir=none supabase/functions/aptitude-generate/index.ts
deno check --no-lock --no-config --node-modules-dir=none supabase/functions/pdf-rag-v2/index.ts
```

To exercise the v1.3.0 client, API and Edge handler against the proposed RPCs, use a fresh cache directory and synthetic configuration. All browser traffic is intercepted.

```powershell
$dir='node_modules/.cache/v14-legacy'
if (Test-Path $dir) { throw 'Use a fresh checkout or verify the cached baseline first' }
New-Item -ItemType Directory -Force $dir | Out-Null
git archive --format=tar --output=node_modules/.cache/v14-legacy.tar 4892908 src server api supabase/functions index.html public vite.config.ts vitePdfApiPlugin.ts viteAptitudeApiPlugin.ts quizMockDev.ts tsconfig.json package.json
if ($LASTEXITCODE) { throw 'Baseline archive failed' }
tar -xf node_modules/.cache/v14-legacy.tar -C $dir
if ($LASTEXITCODE) { throw 'Baseline extraction failed' }
$prior=$env:VITE_SUPABASE_ANON_KEY
Push-Location $dir
try {
  $env:VITE_SUPABASE_ANON_KEY='local-test-fixture'
  node ../../vite/bin/vite.js build
  if ($LASTEXITCODE) { throw 'Baseline build failed' }
} finally {
  Pop-Location
  $env:VITE_SUPABASE_ANON_KEY=$prior
}
node --import tsx tests/pdfCollaborationBrowser.mjs --legacy
```

Stop at any failure. The lint script runs TypeScript. The database tests use separate temporary databases, overlapping reservations and simulated Storage policies. They do not test simultaneous independent database connections. Browser tests use fixture services. The PDF browser regression runs the built app with a simulated AI provider.

## Local authenticated test

The optional test uses the existing local GoTrue service on port 54321 and an in-memory PDF database. It signs up two randomly named test accounts and signs each out. It leaves the local accounts in place. The test credentials exist only during the run. Use only the local test stack with mail auto-confirm enabled. Keep the local CLI output private.

```powershell
$dir='node_modules/.cache/v14-auth'
New-Item -ItemType Directory -Force "$dir/supabase" | Out-Null
Set-Content "$dir/supabase/config.toml" 'project_id = "StudyMate-AI-question-papers-git"' -Encoding ascii
$config=supabase.cmd status --workdir $dir --output json 2>$null | ConvertFrom-Json
if (!$config.ANON_KEY -or $config.API_URL -ne 'http://127.0.0.1:54321') { throw 'Local Auth unavailable' }
try {
  $env:STUDYMATE_LOCAL_AUTH=$config.ANON_KEY
  node --test tests/v14Browser.mjs
  if ($LASTEXITCODE) { throw 'Local browser tests failed' }
} finally {
  Remove-Item Env:STUDYMATE_LOCAL_AUTH -ErrorAction SilentlyContinue
  $config=$null
}
```

## Frontend rollout after approval

Both v1.4 migrations and the pdf-rag-v2 release are already deployed according to the release owner. Do not repeat them. No further SQL, Edge deployments, changes to secrets, or migration-history operations are part of this patch.

1. Review the focused diff and run the local checks. Keep local diagnostic files out of the PR.
2. After approval update the existing PR. In the Vercel preview confirm that the expected frontend is loaded and verify the owner discussion from history. Use approved test data only. Do not use production writes without permission.
3. Verify the existing pdf-rag-v2 version 12 marker pdf-rag-v2.20270102.1 and existing postflight results. Stop on drift.
4. Complete the device checklist. After separate approval merge the reviewed PR into main and monitor the existing Vercel pipeline. Verify the served commit and reload in a fresh browser context.
5. Check authentication, PDF history and sharing, deterministic formulas, question navigation, saving, and submission. Roll back by promoting the previous Vercel deployment if necessary. Keep the database and Edge versions unchanged.

## Physical-device checklist

Run with Android Chrome, Samsung Internet, iPhone Safari and iPadOS Safari on HTTPS. Record device model, OS and browser version and whether the standard or prefixed speech API was available. Use non-sensitive test speech only.

- In AI Tutor, PDF private questions, PDF follow-ups and editable shared discussions, type a prefix, dictate the reported sentence slowly and pause several times. Expect a single sentence. Try intentional repetitions and the device language.
- Type after the dictated text while recording. Edit inside dictated text to take manual control. Cancel, rapidly stop and restart, submit successive questions, navigate away and return. Verify no delayed edits.
- Deny and restore permission, interrupt with a phone call or offline transition, switch tabs and rotate the screen. Confirm typing remains usable and only one microphone can be active. For unsupported browsers verify the fallback.
- With two accounts, check a recipient post via the owner's original history, reload, background and return, then post a private follow-up and confirm it stays private.

## Retry contract

The browser keeps a random ID with an outstanding submission. On an ambiguous failure review refreshed history first. Rebasing an unchanged draft keeps its ID. A replay of a reserved ID is refused before generation, even after a version advance. A confirmed success or explicit cancellation clears the ID. After a failed reservation, cancel and intentionally submit anew only after checking for a saved answer. A fresh page has no in-memory draft. Legacy callers that omit IDs only have same-version protection. Do not prune job records used for deduplication.

## Acceptance and rollback

- Use three approved student accounts and a non-sensitive PDF. Check the owner panel and both editable sessions. Post overlapping questions, refresh, sign out and back in, and verify one answer per submission. Send a private follow-up and verify it is absent from both recipient views. Test rotation, read-only access, expiration and revocation.
- Use approved student and secret-authenticated admin sessions. Upload a test paper from each, preview and download from the other account, and compare file bytes. Check cross-account modification and deletion are unavailable. Verify a fresh request after admin proof revocation is denied. Existing short-lived signed URLs may remain usable until expiry.
- If a UI regression occurs, promote the previous Vercel deployment. Leave the SQL and access restrictions in place. If the Edge release also needs rollback, first restore the previous Vercel version, then redeploy the previously verified pdf-rag-v2 artifact with approval. Legacy flows retain the old RPC signatures and lack cross-version IDs. Stop rollout on a database regression and prepare a reviewed corrective migration. Do not drop shared data or overwrite newer contributions.
