-- Forward-only Migration: Student Cohort Approvals Re-review and Audit Trail
-- 
-- 1. Creates public.live_quiz_student_request_audit_logs to record every status transition
--    (pending -> approved, approved -> pending, approved -> rejected, rejected -> pending, etc.)
-- 2. Creates atomic stored procedure public.set_student_cohort_approval_status
-- 3. Enables RLS and grants appropriate permissions

-- 1. Create audit table for student cohort requests
CREATE TABLE IF NOT EXISTS public.live_quiz_student_request_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.live_quiz_student_requests (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  college_id TEXT NOT NULL REFERENCES public.colleges (id) ON DELETE CASCADE,
  admin_id UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL CHECK (new_status IN ('pending', 'approved', 'rejected')),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS live_quiz_student_request_audit_logs_req_idx
  ON public.live_quiz_student_request_audit_logs (request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS live_quiz_student_request_audit_logs_user_idx
  ON public.live_quiz_student_request_audit_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS live_quiz_student_request_audit_logs_college_idx
  ON public.live_quiz_student_request_audit_logs (college_id, created_at DESC);

-- Enable RLS
ALTER TABLE public.live_quiz_student_request_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_quiz_student_request_audit_logs FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.live_quiz_student_request_audit_logs TO authenticated;
GRANT ALL ON public.live_quiz_student_request_audit_logs TO service_role;

DROP POLICY IF EXISTS "Students read own cohort audit logs" ON public.live_quiz_student_request_audit_logs;
CREATE POLICY "Students read own cohort audit logs"
  ON public.live_quiz_student_request_audit_logs FOR SELECT TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "College admins read college cohort audit logs" ON public.live_quiz_student_request_audit_logs;
CREATE POLICY "College admins read college cohort audit logs"
  ON public.live_quiz_student_request_audit_logs FOR SELECT TO authenticated
  USING (public.is_live_quiz_admin_for_college(college_id));

DROP POLICY IF EXISTS "College admins insert college cohort audit logs" ON public.live_quiz_student_request_audit_logs;
CREATE POLICY "College admins insert college cohort audit logs"
  ON public.live_quiz_student_request_audit_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_live_quiz_admin_for_college(college_id));

-- Ensure profiles has academic_verified column
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS academic_verified BOOLEAN NOT NULL DEFAULT false;

-- 2. Stored procedure: set_student_cohort_approval_status
CREATE OR REPLACE FUNCTION public.set_student_cohort_approval_status(
  p_request_id UUID,
  p_college_id TEXT,
  p_admin_id UUID,
  p_target_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  user_id UUID,
  college_id TEXT,
  full_name TEXT,
  email TEXT,
  usn TEXT,
  department TEXT,
  year_of_study TEXT,
  branch TEXT,
  division TEXT,
  semester TEXT,
  status TEXT,
  rejection_reason TEXT,
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_req public.live_quiz_student_requests%ROWTYPE;
  v_prev_status TEXT;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_college_name TEXT;
  v_effective_admin_id UUID;
BEGIN
  -- Validate target status
  IF p_target_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'Invalid target cohort approval status: %. Must be pending, approved, or rejected.', p_target_status;
  END IF;

  -- Authoritative Administrator Resolution:
  -- Never trust a browser-supplied admin ID when called by an authenticated user.
  IF auth.uid() IS NOT NULL THEN
    v_effective_admin_id := auth.uid();
  ELSE
    v_effective_admin_id := p_admin_id;
  END IF;

  IF v_effective_admin_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required: administrator identity could not be verified.';
  END IF;

  -- Verify that the effective administrator is authorized for this college
  IF NOT EXISTS (
    SELECT 1 FROM public.live_quiz_admin_colleges AS m
    WHERE m.user_id = v_effective_admin_id
      AND m.college_id = p_college_id
      AND m.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'You are not an authorized administrator for college %', p_college_id;
  END IF;

  -- Lock student request row
  SELECT * INTO v_req
  FROM public.live_quiz_student_requests AS req
  WHERE req.id = p_request_id
    AND req.college_id = p_college_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The student academic request was not found for the specified college.';
  END IF;

  v_prev_status := v_req.status;

  -- Get college name for profile sync
  SELECT c.name INTO v_college_name
  FROM public.colleges AS c
  WHERE c.id = p_college_id;

  IF v_college_name IS NULL THEN
    v_college_name := p_college_id;
  END IF;

  -- Update live_quiz_student_requests row
  UPDATE public.live_quiz_student_requests AS req
  SET
    status = p_target_status,
    rejection_reason = CASE
      WHEN p_target_status = 'rejected' THEN COALESCE(p_reason, 'Rejected by college administrator.')
      ELSE NULL
    END,
    reviewed_by = v_effective_admin_id,
    reviewed_at = v_now,
    updated_at = v_now
  WHERE req.id = p_request_id
  RETURNING * INTO v_req;

  -- Synchronize public.profiles
  -- When approved: academic_verified = true
  -- When pending or rejected: academic_verified = false, but preserve all submitted academic details!
  UPDATE public.profiles AS p
  SET
    college_id = v_req.college_id,
    college_name = COALESCE(v_college_name, p.college_name),
    usn = v_req.usn,
    department = v_req.department,
    branch = v_req.branch,
    division = v_req.division,
    year_of_study = v_req.year_of_study,
    semester = v_req.semester,
    academic_verified = (p_target_status = 'approved'),
    updated_at = v_now
  WHERE p.id = v_req.user_id;

  -- Record audit log entry without deleting prior records
  INSERT INTO public.live_quiz_student_request_audit_logs (
    request_id,
    user_id,
    college_id,
    admin_id,
    previous_status,
    new_status,
    reason,
    created_at
  ) VALUES (
    v_req.id,
    v_req.user_id,
    v_req.college_id,
    v_effective_admin_id,
    v_prev_status,
    p_target_status,
    p_reason,
    v_now
  );

  RETURN QUERY
  SELECT
    v_req.id,
    v_req.user_id,
    v_req.college_id,
    v_req.full_name,
    v_req.email,
    v_req.usn,
    v_req.department,
    v_req.year_of_study,
    v_req.branch,
    v_req.division,
    v_req.semester,
    v_req.status,
    v_req.rejection_reason,
    v_req.reviewed_by,
    v_req.reviewed_at,
    v_req.created_at,
    v_req.updated_at;
END;
$$;

-- Grant permissions for stored procedure
REVOKE ALL ON FUNCTION public.set_student_cohort_approval_status(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_student_cohort_approval_status(UUID, TEXT, UUID, TEXT, TEXT) TO authenticated, service_role;

-- Grant direct write policies for authorized college admins
GRANT UPDATE ON public.live_quiz_student_requests TO authenticated;
DROP POLICY IF EXISTS "College admins update college academic requests" ON public.live_quiz_student_requests;
CREATE POLICY "College admins update college academic requests"
  ON public.live_quiz_student_requests FOR UPDATE TO authenticated
  USING (public.is_live_quiz_admin_for_college(college_id))
  WITH CHECK (public.is_live_quiz_admin_for_college(college_id));
