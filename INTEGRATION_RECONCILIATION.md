# StudyMate AI integration and release checklist

## Existing project and stop conditions

Use only the linked project `zsbtxwiumftuknheynrh`. This is a review plan. No migration, history repair, secret change, job installation or deployment was performed during integration.

Read-only inspection found 75 migration records. None of the 46 incoming Exam Preparation filenames had a matching recorded version. The existing schema nevertheless contains many of the objects these files create. The version prefix `20261009` collides between PDF and timetable migrations. Three timetable files use `20261116`. A blanket push or a bulk history repair would be unsafe.

## Reconcile before release

1. Have an authorized operator verify a recoverable backup, including private storage objects, before approving any data changes. Capture a schema-only comparison covering columns, types, defaults, indexes, grants, trigger definitions, functions, RLS and storage policies. Compare each historical statement with this baseline in an isolated local database. Keep an object-by-object record of matches, missing objects and differences. Preserve all original history files. Do not infer equivalent definitions from a matching object name.
2. The exam-timetables bucket, confirm_exam_timetable_owned and delete_exam_timetable_owned exist. RLS is enabled on exam_timetable_exams, exam_timetable_documents, exam_study_plans, exam_study_tasks, study_reminder_preferences, study_push_devices and study_reminder_history. Verify per-user policies and RPC grants with two synthetic owners. Check document deletion timestamps and retry semantics against the latest definitions, including pending deletions. Do not replay early cleanup or normalization scripts against existing rows.
3. Prepare uniquely versioned forward changes for confirmed differences only. Review 20261220000100 for the missing sync_planner_outcome function and trigger, then 20261229000100 and 20261229000200 for the missing study period and pending cleanup guards. Coordinate the date guard with clients sending the timezone preference. Test old plans, partial completion, regeneration, timezone boundaries and deletion retries before approval.
4. The academic tables referenced by 20261201000100 were absent. Review that migration separately for the auxiliary learning endpoint. Its parallel quiz and document tables must not replace existing Live Quiz Arena, Tutor, PDF RAG or Question Paper Hub data. Retain the current canonical UI routes.
5. Review existing 20261228090000 for missing refresh_pdf_index, 20261229120000 for missing host_user_id and store_admin_account_secret, and 20261229121000 for missing tutor_private.image_usage and the associated private view. Review the ownership backfill and signup trigger separately before execution. Preserve existing roles and credentials. Test email confirmation, admin secret verification, owner isolation, PDF refresh and SerpApi fallback with synthetic records.
6. Require explicit review of the resulting SQL and rollback strategy. Exercise it against a local baseline and compare row counts and ownership before and after. Apply only approved changes through the existing release process. Reconcile historical version bookkeeping separately after proving equivalence.

## Reminders and services

- The two reminder RPCs due_study_devices and claim_study_event exist. Check service-role-only grants and compare with 20261220000200. Its table creation statements must not be replayed on these tables.
- The remote inventory contains the ten previous Edge Functions. The new study-reminders function was absent. Confirm the existing deployed code versions against release artifacts before deciding which older functions need updating. Active status alone does not prove source parity.
- Follow STUDY_REMINDERS_SETUP.md after review. The scheduler uses a dedicated x-study-cron secret checked in the handler. Only this function needs the documented scheduler gateway exception. Verify requests without the secret fail before enabling cron. Keep user-facing functions' JWT and handler checks intact.
- pg_cron and Vault exist. pg_net was absent, neither study_function_url nor study_cron_secret was present in Vault, and there was no active study-reminders-minute job. Enable the missing prerequisite only after approval. Use secure secret entry, verify the function with one opted-in test device, review scripts/study-reminders-cron.sql and ensure only one active job. Verify cancellation, duplicate suppression, account switching and logout. Disable scheduling first if delivery misbehaves.

## Hosting and configuration

Use the existing Vercel site with npm ci and npm run build. One dynamic Aptitude entrypoint dispatches eight fixed POST paths. Keep the two PDF APIs, five exam/learning APIs, 180-second Aptitude generation budget, 60-second PDF and study-plan budgets, and root service worker assets. Check a preview with authenticated accounts before production approval.

- Public browser variables are VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY and VITE_STUDY_VAPID_PUBLIC_KEY. Set VITE_PUBLIC_APP_URL or the existing app URL fallback for public links.
- Configure GEMINI_API_KEY, GROQ_API_KEY, GROQ_API_KEY1, GROQ_API_KEY_02 and NVIDIA_API_KEY only for enabled adapters in the appropriate server environments. Optional model overrides are in .env.example. Keep SERPAPI_API_KEY and numbered slots in the existing Edge secret or Vault setup. Never expose provider keys or service-role credentials to Vite clients.
- Keep SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY and SUPABASE_DB_URL in the Edge runtime. Review ADMIN_AUTH_ALLOWED_ORIGINS, LIVE_QUIZ_ARENA_ALLOWED_ORIGINS and QUIZ_MOCK_ALLOWED_ORIGINS for the actual site. Restrict QUIZ_MOCK_ALLOW_LOCAL_DEV to authorized development.
- The reminder function uses STUDY_CRON_SECRET, STUDY_VAPID_SUBJECT, STUDY_VAPID_PUBLIC_KEY and STUDY_VAPID_PRIVATE_KEY. Reuse the existing VAPID pair if one exists. Check OAuth redirects, email confirmation and password recovery on the final origin. Email confirmation does not prove institutional affiliation.
