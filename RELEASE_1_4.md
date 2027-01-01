# StudyMate AI v1.4.0 release rehearsal

Base commit 4892908 on origin/main. Run from the repository root in PowerShell. The new tests follow the existing local PGlite and Playwright fixture layout. They use synthetic identities and data. Chrome must be installed.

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

## Only after release approval

Confirm a recoverable database backup and Storage recovery path. Recheck the linked project and the v1.3.0 RPC definitions. Stop if the four PDF functions or the admin authorization helper have drifted. Use a quiet window and let pending generation requests finish. The SQL requests both collaboration locks with NOWAIT. It aborts immediately if a table is busy or a linked, uncommitted job is less than three minutes old. Wait for completion or age-out and retry only after confirming rollback. Never delete jobs to clear this check. Keep paper_private outside exposed schemas and do not grant client roles schema USAGE.

Run once after approval. The transaction covers only the two named migrations. If the result is unclear, check the catalog before attempting anything else.

```powershell
$ErrorActionPreference = 'Stop'
$ref = 'zsbtxwiumftuknheynrh'
if ((Get-Content supabase/.temp/project-ref -Raw).Trim() -ne $ref) { throw 'Unexpected project' }
$check = supabase.cmd db query --linked --output json "select count(*) as pending from public.pdf_collaboration_jobs where link_id is not null and committed_at is null and created_at>clock_timestamp()-interval '3 minutes'"
if ($LASTEXITCODE) { throw 'Pending job check failed' }
$pending = ($check | ConvertFrom-Json).rows[0].pending
if ($null -eq $pending -or [int]$pending -ne 0) { throw 'Wait for pending PDF jobs' }
# The transaction checks again under lock.
$files = @(
  'supabase/migrations/20270102100000_shared_pdf_appends.sql',
  'supabase/migrations/20270102101000_paper_hub_access.sql'
)
$body = ($files | ForEach-Object { Get-Content -LiteralPath $_ -Encoding UTF8 -Raw }) -join "`n"
$out = Join-Path (Get-Location) 'node_modules/.cache/studymate-v14.sql'
[IO.File]::WriteAllText($out, "begin;`nset local lock_timeout='5s';`n$body`ncommit;", [Text.UTF8Encoding]::new($false))
supabase.cmd db query --linked --file $out
if ($LASTEXITCODE) { throw 'Check transaction outcome before continuing' }
supabase.cmd db query --linked "select to_regprocedure('public.begin_pdf_followup(text,integer,text,uuid)') as followup_rpc,to_regprocedure('public.begin_pdf_edit(text,integer,integer,text,integer,uuid)') as edit_rpc,has_schema_privilege('authenticated','paper_private','usage') as direct_labels,to_regprocedure('public.paper_access()') as access_rpc,to_regprocedure('public.paper_uploaders(uuid[])') as uploaders_rpc,exists(select from pg_trigger where tgrelid='public.pdf_answer_shares'::regclass and tgname='pdf_append_boundary') as guarded"
if ($LASTEXITCODE) { throw 'Verify schema before frontend rollout' }
```

Verify all four RPCs resolve, guarded is true and direct_labels is false. Save the release SQL and execution record for migration-history reconciliation. Direct SQL does not register CLI migration versions. Do not run a blanket push or repair history as part of this release.

## Edge deployment after database verification and explicit approval

Keep JWT verification enabled. Deploy only pdf-rag-v2 before releasing the new browser and Vercel API. Confirm the linked project again.

```powershell
$ref='zsbtxwiumftuknheynrh'
if ((Get-Content supabase/.temp/project-ref -Raw).Trim() -ne $ref) { throw 'Unexpected project' }
supabase.cmd functions deploy pdf-rag-v2 --project-ref $ref --use-api
if ($LASTEXITCODE) { throw 'Stop before Vercel release' }
supabase.cmd functions list --project-ref $ref
```

Verify an approved existing client can post one test follow-up. Confirm the new build marker pdf-rag-v2.20270102.1 in the function log. If verification fails, keep the previous frontend active. No new secret, bucket or Realtime publication is required. The owner reads link metadata under RLS and the existing link RPC refreshes messages every ten seconds while visible and on focus. This avoids publishing bearer links or private rows.

With separate Git and deployment approval, merge the reviewed feature PR into main and use the existing Vercel production pipeline. Confirm the correct project and release commit in Vercel before promotion. Do not deploy the working directory with unrelated local files.

## Retry contract

The browser keeps a random ID with an outstanding submission. On an ambiguous failure review refreshed history first. Rebasing an unchanged draft keeps its ID. A replay of a reserved ID is refused before generation, even after a version advance. A confirmed success or explicit cancellation clears the ID. After a failed reservation, cancel and intentionally submit anew only after checking for a saved answer. A fresh page has no in-memory draft. Legacy callers that omit IDs only have same-version protection. Do not prune job records used for deduplication.

## Acceptance and rollback

- Use three approved student accounts and a non-sensitive PDF. Check the owner panel and both editable sessions. Post overlapping questions, refresh, sign out and back in, and verify one answer per submission. Send a private follow-up and verify it is absent from both recipient views. Test rotation, read-only access, expiration and revocation.
- Use approved student and secret-authenticated admin sessions. Upload a test paper from each, preview and download from the other account, and compare file bytes. Check cross-account modification and deletion are unavailable. Verify a fresh request after admin proof revocation is denied. Existing short-lived signed URLs may remain usable until expiry.
- If a UI regression occurs, promote the previous Vercel deployment. Leave the SQL and access restrictions in place. If the Edge release also needs rollback, first restore the previous Vercel version, then redeploy the previously verified pdf-rag-v2 artifact with approval. Legacy flows retain the old RPC signatures and lack cross-version IDs. Stop rollout on a database regression and prepare a reviewed corrective migration. Do not drop shared data or overwrite newer contributions.
