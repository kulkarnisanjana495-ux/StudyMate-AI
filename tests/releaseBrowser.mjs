import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome',headless:true});
const c=await b.newContext({serviceWorkers:'block'});
const base='http://localhost:35176',key='sb-zsbtxwiumftuknheynrh-auth-token';
const profile={id:'aaaa1111-1111-4111-b111-111111111111',name:'Student Demo',year_of_study:'2',semester:'4',college_name:'Demo College'};
const session=role=>({access_token:'test.jwt.demo',refresh_token:'demo',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:{id:profile.id,app_metadata:{account_role:role,provider},user_metadata:{},email:'demo@example.org',email_confirmed_at:new Date().toISOString()}});
const logouts=[];
let requests=[],configured=false,provider='google';let role='student',verified=false;
const route=async r=>{
 const u=new URL(r.request().url()),p=u.pathname;
 if(u.origin===base && !/^\/(api|functions)\//.test(p)){
 const f='dist'+p;
 return r.fulfill({path:fs.existsSync(f)&&fs.statSync(f).isFile()?f:'dist/index.html'});
 }
 if(p.endsWith('/ai_tutor_conversations')&&r.request().method()==='POST')return r.fulfill({json:{...r.request().postDataJSON(),id:crypto.randomUUID()}});
 if(p.endsWith('/ai-tutor')){requests.push(r.request().postDataJSON());await new Promise(r=>setTimeout(r,400));return r.fulfill({json:{messages:[]}})}
 if(p.endsWith('/logout')){
   logouts.push(u.searchParams.get('scope'));
   return r.fulfill({status:204});
 }
 if(p.endsWith('/admin-auth')){
 const action=r.request().postDataJSON()?.action;
 if(action==='complete_registration'){if(role==='student'&&r.request().postDataJSON().registration_token!=='a'.repeat(64))return r.fulfill({status:403,json:{code:'student_account',error:'This account has no valid server-issued Admin Signup intent.'}});role='admin';return r.fulfill({json:{registered:true,secret_configured:configured}})}
 if(action==='get_secret_options')return r.fulfill({json:{options:['OptionOne','OptionTwo','OptionThree'],already_configured:false,department:'Math'}});
 if(action==='get_account_status')return r.fulfill({json:{configured}});
 if(action==='verify_secret')verified=true;
 if(action==='verify_session'&&!verified)return r.fulfill({status:403,json:{error:'verification required'}});
 }
 if(p.endsWith('/profiles'))await new Promise(res=>setTimeout(res,350));
 return r.fulfill({json:p.endsWith('/live-quiz-arena')?{colleges:[],quizzes:[],stats:{},recent_quizzes:[],live_quizzes:[],upcoming_quizzes:[],attempts:[],results:[],requests:[],students:[],alerts:[]}:p.endsWith('/profiles')?[profile]:p.endsWith('/token')?session(role):p.endsWith('/user')?session(role).user:p.endsWith('/admin-auth')?{authorized:true,user_id:profile.id}:[]});
};
await c.route('**/*',route);
const t=await c.newPage();t.setDefaultTimeout(7000);
const set=async r=>{role=r;await t.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,session(role)])};

try{
const button=(name)=>t.getByRole('button',{name,exact:true}).first();
await t.goto(base);
for(const path of ['/login','/admin/login','/signup','/admin/signup','/modules/ai-tutor']){
 await t.goto(base+path);await button('Back to home').click();await t.waitForURL(base+'/')
}console.log('home passed');
const phone=await b.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
await phone.route('**/*',route);
const mobile=await phone.newPage();
await mobile.goto(base);
await mobile.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,{...session('student'),access_token:'phone.jwt.test'}]);
await mobile.goto(base+'/dashboard');
await mobile.getByText('Academic Portal',{exact:false}).first().waitFor();
for(const pc of ['google','github']){
 provider=pc;
 await set('student');
 await t.goto(base+'/auth/callback?admin=true');
 await t.waitForURL('**/admin/login');
 await t.getByText('This account is registered as a student. Please use Student Login.',{exact:true}).waitFor();
 assert.doesNotMatch(await t.locator('body').innerText(),/server-issued|HTTP 403|functions\/v1|Resend verification/i);
 assert.equal(logouts.at(-1),'local');
 await t.getByRole('link',{name:'Go to Student Login'}).click();
 await t.waitForURL('**/login');
 await mobile.reload();
 await mobile.getByText('Academic Portal',{exact:false}).first().waitFor();
 console.log(pc,'inline mismatch, local logout and independent student context passed');
}
await phone.close();
for(const pc of ['Google','GitHub']){
 provider=pc.toLowerCase();
 await t.goto(base+'/admin/login');await button('Continue with '+pc).click();await t.getByText('Register a new administrator').click();await t.waitForURL('**/admin/signup?provider='+pc.toLowerCase());await button('Continue with '+pc).waitFor();
 await set('student');configured=false;
 await t.evaluate(()=>{sessionStorage.setItem('admin_oauth_intent','a'.repeat(64));sessionStorage.setItem('pending_admin_email','demo@example.org')});
 await t.goto(base+'/auth/callback?next=%2Flive-quiz-arena%2Fadmin');await t.waitForURL('**/admin/secret-key-setup');await t.getByText('OptionOne',{exact:true}).first().waitFor();await t.reload();await t.getByText('OptionOne',{exact:true}).first().waitFor();
 configured=true;await t.goto(base+'/auth/callback?admin=true');await t.waitForURL('**/admin/login');await t.getByPlaceholder(/Enter your administrator secret key/).waitFor();await t.evaluate(()=>localStorage.clear());console.log(pc,'signup routing, refresh, returning passed')
}
await set('student');
for(const [level,marks] of [['Beginner','2'],['Intermediate','7'],['Expert','15']]){
await t.goto(base+'/modules/ai-tutor');await t.locator('textarea').first().fill('Explain the working principle of a transformer');await button('Send').click();await t.getByText(marks+' Marks',{exact:true}).click();const n=requests.length;
await t.getByText(level,{exact:true}).evaluate(e=>{e.click();e.click()});await t.getByText('Generating your answer...').first().waitFor();await t.waitForTimeout(900);assert.equal(requests.length,n+1);assert.equal(requests[n].difficulty,level.toLowerCase());assert.equal(String(requests[n].marks),marks);console.log(level,'single request',marks)
}
}catch(e){console.log(t.url(),(await t.locator('body').innerText()).slice(-300));throw e}finally{await b.close()}
