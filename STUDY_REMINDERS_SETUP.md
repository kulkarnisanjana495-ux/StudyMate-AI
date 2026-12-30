# StudyMate AI study reminders

## Deployment order

Nothing in these instructions creates a Supabase project. Run from the project root in PowerShell after approval. Use the existing project reference, a PostgreSQL connection string from its Connect panel, and a real monitored contact. Install Node, the Supabase CLI, and psql first. Keep the database password in the psql prompt or a protected password file. Use an HTTPS production origin.

### 1. Select the existing project and generate keys once

Reuse an existing VAPID key pair for repeat deployments. Rotating it requires browsers to subscribe again. The following captures keys without printing them. Save both values in a password manager. Do not put private values in Vite configuration, source control, shell history or logs.

```powershell
$project = Read-Host 'Existing Supabase project ref'
$db = Read-Host 'Existing Supabase PostgreSQL URI without password, with sslmode=require'
$contact = Read-Host 'Monitored VAPID contact email'
supabase.cmd login
supabase.cmd link --project-ref $project
$vapid = (npx.cmd --yes web-push@3.6.7 generate-vapid-keys --json | Out-String | ConvertFrom-Json)
$cronSecret = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
if (!$vapid.privateKey -or !$vapid.publicKey -or !$cronSecret) { throw 'Key generation failed' }
```

### 2. Check the existing reminder tables

The linked project already has these tables. Skip the following command there. It is for an installation missing the reminder infrastructure only. Do not push other pending migrations.

```powershell
psql.exe --dbname=$db -v ON_ERROR_STOP=1 -f supabase/migrations/20261220000200_study_reminders.sql
```

The new tables are study_reminder_preferences, study_push_devices and study_reminder_history. Student clients have owner-only access. The delivery claims and due-device query are service-role only. No planner data is rewritten.

### 3. Install backend secrets and deploy the scheduler

Hosted Supabase supplies SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The private VAPID key and scheduler secret belong only on the backend. Use a private administrator session. The temporary secrets file below is outside the repository.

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

### 4a. Apply the first-exam guard after approval

The updated client supplies the detected IANA timezone on planner writes via the PostgREST Prefer header. Verify this header reaches the database before installing the guard. Older clients without a timezone cannot generate new plans once the guard is installed. Review the four trigger targets and existing policies first. Run only this file against the existing database, once, after explicit approval.

~~~powershell
psql.exe --dbname=$db -v ON_ERROR_STOP=1 -f supabase/migrations/20261229000100_guard_study_period.sql
~~~

The guard reads all examination dates owned by the student for the timetable. PostgreSQL computes today using its statement timestamp and the supplied timezone. A browser timezone is user-controlled. It is not evidence of physical location. The guard blocks new planning and reminder opt-ins from the first paper onward. Existing enabled reminders may change timing and continue examination alerts until the last paper.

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

Check the job and counts in the SQL editor without printing subscription data.

```sql
select jobid,jobname,active from cron.job where jobname='study-reminders-minute';
select state,count(*) from public.study_reminder_history group by state;
-- To pause delivery
select cron.alter_job(job_id := jobid, active := false)
from cron.job where jobname='study-reminders-minute';
```

Cron checks each minute. The SQL candidate query looks back 15 minutes. The handler filters those candidates to the selected minute in the saved IANA timezone, with up to three attempts and a push TTL bounded by the end of that minute. Overlapping events are grouped. Each daily event represents one timetable summary per local date and morning or evening slot, scoped by student and device. Changing subjects within an already delivered summary does not cause a repeat. Saving settings captures the current device timezone. Only the enable switch and the two delivery times are configurable. Legacy category flags are ignored. Clicking a reminder opens details regenerated from current saved progress for that date and slot. Deploy the frontend (including the worker) and the study-reminders function together outside the delivery window to avoid overlap with the previous event keys. A nonexistent local clock time during a spring-forward transition may be skipped.

## Local verification

The Chrome check uses Node 24 and an isolated Windows Chrome profile with localhost permission. It injects simulated push events using the developer protocol. The database check uses disposable PostgreSQL and local VAPID keys. Neither script deploys anything.

```powershell
node scripts/test-study-notifications.cjs
node scripts/check-reminder-schedule.cjs
npm.cmd install --prefix "$env:TEMP\studymate-push-validation" --no-save --ignore-scripts --no-audit --no-fund @electric-sql/pglite web-push@3.6.7
node scripts/test-study-push-db.cjs
```

## Operational limits

Local reminders require a signed-in StudyMate AI tab with notification permission. The tab may be on any module. The browser must allow the tab to run during the selected minute. Frozen, suspended and discarded tabs may miss the slot. If the reminder tables are missing, settings apply only in that browser. Save settings again after deployment. Push delivery depends on browser support, installed web app requirements, network access, OS permissions, focus modes and power management. There is no guarantee of delivery after force-quitting the browser. A push accepted by the provider before disabling a reminder may already be in transit.

## References

[Supabase scheduled functions](https://supabase.com/docs/guides/functions/schedule-functions) · [Function secrets](https://supabase.com/docs/guides/functions/secrets) · [Web Push CLI](https://github.com/web-push-libs/web-push)
