const http=require('node:http'),fs=require('node:fs'),{spawn}=require('node:child_process'),os=require('node:os'),path=require('node:path');
const server=http.createServer((req,res)=>{
 if(req.url==='/study-reminders-sw.js'){res.setHeader('Content-Type','text/javascript');res.end(fs.readFileSync('public/study-reminders-sw.js'));return}
 if(['/studyReminders.ts','/triage.ts','/examPeriod.ts'].includes(req.url)){
   res.setHeader('Content-Type','text/javascript');
   res.end(require('node:module').stripTypeScriptTypes(fs.readFileSync('supabase/functions/_shared'+req.url,'utf8')));return
 }
 if(req.url==='/test.js'){res.setHeader('Content-Type','text/javascript');res.end(require('node:module').stripTypeScriptTypes(fs.readFileSync('src/lib/studyPush.ts','utf8').replace("import {supabase} from './supabase';",'')));return}
 if(req.url==='/study-icon.svg'){res.setHeader('Content-Type','image/svg+xml');res.end(fs.readFileSync('public/study-icon.svg'));return}
 res.setHeader('Content-Type','text/html');res.end('<title>Reminder test</title>');
});
server.listen(0,'127.0.0.1',async()=>{
 const origin='http://127.0.0.1:'+server.address().port;
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'study-notification-test-'));
 const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-pipe','--user-data-dir='+profile,origin],{windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe']});
 const done=()=>{chrome.kill();server.close();};const timeout=setTimeout(()=>{done();process.exit(2)},220000);
 let id=0,buffer='',pending={},registrationId;
 chrome.stdio[4].on('data',chunk=>{buffer+=chunk.toString();let i;while((i=buffer.indexOf('\0'))>=0){const msg=JSON.parse(buffer.slice(0,i));buffer=buffer.slice(i+1);if(msg.method==='ServiceWorker.workerRegistrationUpdated')for(const r of msg.params.registrations)if(r.scopeURL===origin+'/')registrationId=r.registrationId;pending[msg.id]?.(msg)}});
 const call=(method,params={},sessionId)=>new Promise((resolve,reject)=>{pending[++id]=m=>m.error?reject(m.error):resolve(m.result);chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0')});
 try{
 await new Promise(r=>setTimeout(r,2100));
 const {targetId}=(await call('Target.getTargets')).targetInfos.find(t=>t.type==='page' && t.url.startsWith(origin));
 const {sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
 await call('Browser.grantPermissions',{origin,permissions:['notifications']});
 await call('ServiceWorker.enable',{},sessionId);
 const result=await call('Runtime.evaluate',{expression:"(async()=>{const mod=await import('/test.js');await mod.sendTest('local');const reg=await navigator.serviceWorker.ready;const list=await reg.getNotifications();const result=[Notification.permission,reg.active.state,list.map(n=>[n.title,n.body])];list.forEach(n=>n.close());return result})()",awaitPromise:true,returnByValue:true},sessionId);
 console.log(JSON.stringify(result));
 if(result.result?.value?.[2]?.length!==1)throw Error('Missing browser test notification');
 const evaluate=async (sessionId,expression)=> (await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},sessionId)).result.value;
 if(process.argv.includes('--scheduled')){
   const result=await evaluate(sessionId,`(async()=>{
     const {defaults,dueEvents,localClock}=await import('/studyReminders.ts');
     const timezone='Asia/Kolkata';
     const target=new Date(Date.now()+90000);
     const {date,time}=localClock(target,timezone);
     const evening=localClock(new Date(+target+60000),timezone).time;
     const settings={...defaults,timezone,enabled:true,morning:time,evening};
     const exams=[{id:'1',subject:'Networks',date:new Date(Date.parse(date)+864000000).toISOString().slice(0,10)}];
     const tasks=[{examId:'1',date,status:'pending'}];
     const check=()=>dueEvents(new Date(),settings,exams,tasks)[0];
     if(check())throw Error('Early delivery');

     const reg=await navigator.serviceWorker.ready;
     const deliveries=[];
     for(const slot of ['morning','evening']){
       while(check()?.slot!==slot)await new Promise(r=>setTimeout(r,500));
       await reg.showNotification('StudyMate AI',{body:check().shortBody,tag:slot});
       deliveries.push([settings[slot],localClock(new Date(),timezone).time,(await reg.getNotifications({tag:slot}))[0]?.body]);
     }
     return deliveries;
   })()`);
   console.log('scheduled local',result);
   if(result?.length!==2 || result.some(([scheduled,observed,body])=>!body?.includes('Networks') || scheduled!==observed))throw Error('Scheduled check failed');
 }
 await evaluate(sessionId,"caches.open('study-reminders').then(c=>c.put('/study-device',new Response('test-device')))");
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const push=async (tag,sid)=>{
   const data=JSON.stringify({device:'test-device',timetable:'demo',body:'Demo study reminder',tag,expires:Date.now()+60000});
   await call('ServiceWorker.deliverPushMessage',{origin,registrationId,data},sid);
   await pause(600);
 };
 const read="navigator.serviceWorker.ready.then(r=>r.getNotifications()).then(ns=>ns.map(n=>n.tag))";
 await call('Page.navigate',{url:origin+'/another-module'},sessionId);await pause(450);
 await push('study-module',sessionId);
 await push('study-module',sessionId);
 console.log('another module',await evaluate(sessionId,read));
 const other=await call('Target.createTarget',{url:'about:blank'});
 const sid=(await call('Target.attachToTarget',{targetId:other.targetId,flatten:true})).sessionId;
 await call('ServiceWorker.enable',{},sid);
 await call('Target.activateTarget',{targetId:other.targetId});
 await push('study-background-tab',sessionId);
 const inactive=await evaluate(sessionId,read);
 console.log('other tab selected',inactive);
 if(!inactive.includes('study-background-tab') || inactive.filter(t=>t==='study-module').length!==1)throw Error('Background tab or duplicate check failed');
 await call('Target.closeTarget',{targetId});
 await pause(450);
 await push('study-closed',sid);
 await call('Page.navigate',{url:origin+'/reopened'},sid);await pause(700);
 const tags=await evaluate(sid,read);
 console.log('after tab closed and reopened',tags);
 if(!tags?.includes('study-closed'))throw Error('Missing worker notification');
 await call('Browser.close');
 }catch(e){console.error(e);process.exitCode=1}finally{clearTimeout(timeout);done()}
});
