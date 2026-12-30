DO $$
DECLARE
  trg_rec RECORD;
  fn_oid OID;
  fn_sql TEXT;
BEGIN
  FOR trg_rec IN
    SELECT t.tgname, p.oid AS func_oid, p.proname, n.nspname
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_proc p ON p.oid = t.tgfoid
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE cn.nspname = 'public'
      AND c.relname = 'live_quiz_security_audit_logs'
      AND NOT t.tgisinternal
  LOOP
    fn_sql := pg_get_functiondef(trg_rec.func_oid);
    IF fn_sql ILIKE '%append-only%' OR fn_sql ILIKE '%prohibited%' OR fn_sql ILIKE '%RAISE EXCEPTION%' THEN
      fn_sql := regexp_replace(
        fn_sql,
        '(BEGIN\s*)',
        E'\\1\n  IF COALESCE(current_setting(''app.permanently_deleting_quiz'', true), '''') = ''true'' THEN\n    RETURN OLD;\n  END IF;\n',
        'i'
      );
      EXECUTE fn_sql;
      EXECUTE format('ALTER FUNCTION %I.%I() OWNER TO postgres', trg_rec.nspname, trg_rec.proname);
    END IF;
  END LOOP;
END
$$;