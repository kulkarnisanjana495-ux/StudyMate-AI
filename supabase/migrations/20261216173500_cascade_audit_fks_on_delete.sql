DO $$
DECLARE
  fk_rec RECORD;
BEGIN
  FOR fk_rec IN
    SELECT
      c.conname,
      rel.relname AS table_name,
      pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    JOIN pg_class rel ON rel.oid = c.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND c.contype = 'f'
      AND rel.relname IN (
        'live_quiz_reopen_permissions',
        'live_quiz_result_history',
        'live_quiz_security_audit_logs'
      )
  LOOP
    IF fk_rec.def ILIKE '%ON DELETE RESTRICT%' OR fk_rec.def ILIKE '%ON DELETE NO ACTION%' THEN
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', fk_rec.table_name, fk_rec.conname);
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I %s',
        fk_rec.table_name,
        fk_rec.conname,
        regexp_replace(fk_rec.def, 'ON DELETE (RESTRICT|NO ACTION)', 'ON DELETE CASCADE', 'i')
      );
    END IF;
  END LOOP;
END
$$;