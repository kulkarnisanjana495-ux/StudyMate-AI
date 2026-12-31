import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const b=await chromium.launch({channel:'chrome',headless:true});
const c=await b.newContext({serviceWorkers:'block'});
const base='http://localhost:35176',key='sb-zsbtxwiumftuknheynrh-auth-token';
const profile={id:'aaaa1111-1111-4111-b111-111111111111',name:'Student Demo',year_of_study:'2',semester:'4',college_name:'Demo College'};
const session=role=>({access_token:'test.jwt.demo',refresh_token:'demo',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:{id:profile.id,app_metadata:{account_role:role},user_metadata:{},email:'demo@example.org',email_confirmed_at:new Date().toISOString()}});
let role='student',verified=false;
await c.route('**/*',async r=>{
 const u=new URL(r.request().url()),p=u.pathname;
 if(u.origin===base && !/^\/(api|functions)\//.test(p)){
 const f='dist'+p;
 return r.fulfill({path:fs.existsSync(f)&&fs.statSync(f).isFile()?f:'dist/index.html'});
 }
 if(p.endsWith('/admin-auth')){
 const action=r.request().postDataJSON()?.action;
 if(action==='verify_secret')verified=true;
 if(action==='verify_session'&&!verified)return r.fulfill({status:403,json:{error:'verification required'}});
 }
 if(p.endsWith('/profiles'))await new Promise(res=>setTimeout(res,30));
 return r.fulfill({json:p.endsWith('/live-quiz-arena')?{colleges:[],quizzes:[],stats:{},recent_quizzes:[],live_quizzes:[],upcoming_quizzes:[],attempts:[],results:[],requests:[],students:[],alerts:[]}:p.endsWith('/profiles')?[profile]:p.endsWith('/token')?session(role):p.endsWith('/user')?session(role).user:p.endsWith('/admin-auth')?{authorized:true,user_id:profile.id}:[]});
});

try{
const t=await c.newPage();await t.goto(base);await t.getByText('Start Learning',{exact:true}).waitFor();
await t.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,session(role)]);
for(const path of ['/','/login','/signup','/admin/login','/admin/signup','/dashboard','/modules/ai-tutor','/modules/pdf-learning','/modules/aptitude','/modules/quiz','/modules/mock-test','/live-quiz-arena','/modules/exam-prep','/question-papers','/profile','/live-quiz-arena/admin','/live-quiz-arena/admin/quizzes']){
if(path==='/login')await t.evaluate(()=>localStorage.clear());
if(['/dashboard','/live-quiz-arena/admin'].includes(path)){if(path.includes('admin')){role='admin';verified=true}await t.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[key,session(role)])}
const tab=await c.newPage();const sizes=new Set();let n=0;tab.on('request',r=>{if(r.url().includes('/profiles?'))n++;if(r.url().startsWith(base+'/assets/')&&r.url().endsWith('.js'))sizes.add(r.url().slice(base.length))});
const widths=[];let times=[];
for(let i=0;i<2;i++){
await tab.goto(base+path);await tab.waitForTimeout(500);
times.push(await tab.evaluate(()=>Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd)));
if(!i)for(const width of [320,360,375,390,414,768,1024,1366,1920]){
await tab.setViewportSize({width,height:800});
const overflow=await tab.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
if(overflow>0)widths.push(width+'+'+overflow)
}}
console.log(path,times,Math.round([...sizes].reduce((n,f)=>n+fs.statSync('dist'+f).size,0)/1024),n,widths.join(','));assert.deepEqual(widths, [], path);await tab.close()
}}finally{await b.close()}
