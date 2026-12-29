-- Run once in the existing project after deploying and testing the Edge Function.
-- Enable pg_cron and pg_net first. Add study_function_url and study_cron_secret
-- using Supabase Vault. The URL must end with /functions/v1/study-reminders.
select cron.schedule('study-reminders-minute','* * * * *',$job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='study_function_url'),
    headers := jsonb_build_object('Content-Type','application/json','x-study-cron',
      (select decrypted_secret from vault.decrypted_secrets where name='study_cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 50000
  );
$job$);
