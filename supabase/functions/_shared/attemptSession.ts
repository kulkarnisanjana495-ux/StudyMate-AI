import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export async function bindAttemptSession(admin:SupabaseClient, token:string, user:string,
  kind:'mock'|'arena', attempt:unknown) {
  if (typeof attempt !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(attempt)) return false;
  const {data,error}=await admin.auth.getClaims(token);
  const claims=data?.claims;
  if (error || claims?.sub!==user || typeof claims.session_id!=='string') return false;
  const bound=await admin.rpc('bind_restricted_attempt',{
    p_user:user,p_session:claims.session_id,p_kind:kind,p_attempt:attempt,
  });
  return !bound.error && bound.data===true;
}

export const attemptSessionError='Continue this attempt in its original session. To change devices, sign out there first.';
