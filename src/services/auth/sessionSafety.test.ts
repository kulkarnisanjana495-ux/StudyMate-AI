import {expect,it,vi} from 'vitest';
import {signOut} from './authService';
import {completeAdminAccountRegistration,studentMismatch,verifyAdminAccountSecret} from './adminAuthService';

const api=vi.hoisted(()=>({invoke:vi.fn(),logout:vi.fn(),refresh:vi.fn()}));
vi.mock('../../lib/supabase',()=>({
  isSupabaseConfigured:true,
  supabase:{functions:{invoke:api.invoke},auth:{signOut:api.logout,refreshSession:api.refresh}},
}));

it('ordinary logout targets this session and explicitly global logout targets all devices',async()=>{
  api.logout.mockResolvedValue({error:null});
  await signOut();
  await signOut('global');
  expect(api.logout.mock.calls).toEqual([[{scope:'local'}],[{scope:'global'}]]);
});

it.each(['student_account','email_unverified','intent_missing','intent_expired','invalid_credentials','invalid_secret'])(
  'admin rejection %s never includes endpoint diagnostics or triggers a role refresh',async code=>{
    api.refresh.mockClear();
    api.invoke.mockResolvedValue({error:{context:Response.json({code,error:'https://example.invalid/functions/v1/admin-auth HTTP 403'},{status:403})}});
    const result=await completeAdminAccountRegistration().catch(error=>error);
    expect(result.code).toBe(code);
    expect(result.message).not.toMatch(/https|admin-auth|403|server-issued/);
    expect(result.message===studentMismatch).toBe(code==='student_account');
    expect(api.refresh).not.toHaveBeenCalled();
  });

it('separates unavailable service and network failure from rejected secrets',async()=>{
  api.invoke.mockRejectedValueOnce(new Error('network'));
  await expect(verifyAdminAccountSecret('fixture')).rejects.toMatchObject({code:'network_failure'});
  api.invoke.mockResolvedValueOnce({error:{context:new Response(null,{status:503})}});
  await expect(verifyAdminAccountSecret('fixture')).rejects.toMatchObject({code:'temporary_failure'});
});

it.each([true,false])('trusted admin registration preserves configured=%s after role refresh',async configured=>{
  api.invoke.mockResolvedValue({data:{registered:true,secret_configured:configured}});
  api.refresh.mockResolvedValue({data:{user:{app_metadata:{account_role:'admin'}}}});
  await expect(completeAdminAccountRegistration('a'.repeat(64))).resolves.toMatchObject({secret_configured:configured});
  expect(api.invoke).toHaveBeenCalledWith('admin-auth',{body:{action:'complete_registration',registration_token:'a'.repeat(64)}});
});
