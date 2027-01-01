# StudyMate v1.3.0 maintenance

Run the blocks separately in the same PowerShell session from the repo root. Production steps require approval. Stop on any failure. Confirm a recoverable backup and pause privileged writers first. Do not replay the SQL if its outcome is uncertain.

## Prepare

Confirm quiz-mock v18 and live-quiz-arena v75 are still deployed. Use clean download directories. The offline patch pins both entry files and retains their separate dependencies. Inspect any drift before proceeding.

```powershell
$ErrorActionPreference='Stop'
function Assert-ReleaseExit { if ($LASTEXITCODE) { throw "Command failed $LASTEXITCODE" } }
$ref='zsbtxwiumftuknheynrh'
if ((Get-Content supabase/.temp/project-ref -Raw).Trim() -ne $ref) { throw 'Wrong link' }
supabase.cmd functions list --project-ref $ref
Assert-ReleaseExit
foreach ($fn in 'quiz-mock','live-quiz-arena') {
  $stage="node_modules/.cache/maintenance-$fn"
  New-Item -ItemType Directory -Force $stage | Out-Null
  supabase.cmd functions download $fn --project-ref $ref --use-api --workdir $stage
  if ($LASTEXITCODE) { throw "Download failed" }
}
node scripts/prepareQuizMaintenance.mjs
if ($LASTEXITCODE) { throw "Staging failed" }
$env:TEST_QUIZ_STAGE='1'
node --test tests/quizMaintenance.test.mjs
Assert-ReleaseExit
Remove-Item Env:TEST_QUIZ_STAGE
node --test tests/quizMaintenance.test.mjs
Assert-ReleaseExit
node scripts/prepareSessionRelease.mjs
Assert-ReleaseExit
$sql='node_modules/.cache/studymate-required.sql'
function Assert-QuizDrain {
  $data = supabase.cmd db query --linked "select (select count(*) from public.live_quiz_attempts where status='in_progress') arena,(select count(*) from public.quiz_mock_sessions where status in ('ready','in_progress') and session_type='mock') mock,(select count(*) from public.quiz_mock_sessions where status='in_progress' and session_type='practice') practice" --output-format json
  Assert-ReleaseExit
  $row = @(($data -join "`n") | ConvertFrom-Json)[0]
  $row
  if ($row.arena -ne 0 -or $row.mock -ne 0) { throw 'Wait for restricted attempts to finish' }
}
Add-Type -AssemblyName System.Net.Http
function Test-QuizGate([bool]$enabled) {
  $token = Read-Host 'Verified student access token' -AsSecureString
  $http = [Net.Http.HttpClient]::new()
  try {
    $http.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',[Net.NetworkCredential]::new('', $token).Password)
    foreach ($fn in 'quiz-mock','live-quiz-arena') {
      if ($fn -eq 'quiz-mock') {
        $body='{"action":"start_mock","session_id":"invalid"}'
        $normal=404
      } else {
        $body='{"action":"begin_attempt"}'
        $normal=400
      }
      $content=[Net.Http.StringContent]::new($body,[Text.Encoding]::UTF8,'application/json')
      $res=$http.PostAsync("https://$ref.supabase.co/functions/v1/$fn",$content).GetAwaiter().GetResult()
      $payload=$res.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
      $status=[int]$res.StatusCode
      "$fn $status $($payload.code)"
      if ($enabled) {
        if ($status -ne 503 -or $payload.code -ne 'quiz_maintenance') { throw 'Gate not verified' }
      } elseif ($status -ne $normal -or !$payload.error) { throw 'Normal validation not verified' }
    }
  } finally { $http.Dispose() }
}
```

## Enable and install compatible handlers

The flag alone has no effect on unpatched versions. Both deployments must finish. The staged config retains in-handler authentication. Use an existing authorized student token locally only.

```powershell
supabase.cmd secrets set QUIZ_ATTEMPT_MAINTENANCE=true --project-ref $ref
Assert-ReleaseExit
foreach ($fn in 'quiz-mock','live-quiz-arena') {
  supabase.cmd functions deploy $fn --project-ref $ref --use-api --workdir "node_modules/.cache/maintenance-$fn"
  Assert-ReleaseExit
}
Test-QuizGate $true
Assert-QuizDrain
```

Wait for rollout and pre-switch requests to drain. Confirm in logs that old versions are no longer serving starts. Practice is informational only. Never close or delete sessions to clear this check.

## Apply the four required migrations once

```powershell
Test-QuizGate $true
if ((Get-Content supabase/.temp/project-ref -Raw).Trim() -ne $ref) { throw 'Wrong link' }
if ((Get-FileHash $sql).Hash -ne '618a3db475efef8876b5358a884eb78d8dc7e7e0b072b5bc7771d8fffc62bd7c') { throw 'Review SQL drift' }
Assert-QuizDrain
supabase.cmd db query --linked --file $sql
Assert-ReleaseExit
supabase.cmd db query --linked "select to_regprocedure('public.bind_restricted_attempt(text,uuid,uuid,uuid)') as binding"
Assert-ReleaseExit
```

Confirm the transaction succeeded and binding is present. The existing SQL generator does not repair migration history.

## Deploy the release

```powershell
foreach ($fn in 'quiz-mock','live-quiz-arena','admin-auth','pdf-rag-v2','ai-tutor') {
  supabase.cmd functions deploy $fn --project-ref $ref --use-api
  Assert-ReleaseExit
}
Test-QuizGate $true
Assert-QuizDrain
```

Verify practice history, results, and release health before reopening. On failure keep maintenance enabled and investigate. Redeploying the staged pair can restore pre-release dispatch but cannot undo SQL or replace session binding.

## Disable after approval

```powershell
supabase.cmd secrets set QUIZ_ATTEMPT_MAINTENANCE=false --project-ref $ref
Assert-ReleaseExit
Test-QuizGate $false
```

The probes use deliberately invalid identifiers. Confirm real starts separately with approved test accounts.
