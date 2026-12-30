import {supabase} from './supabase';
import {permissionStatus,displayAlert,worker} from './studyPush';
import {examPeriod} from '../../supabase/functions/_shared/examPeriod';
import {reminderSnapshot} from '../../supabase/functions/_shared/reminderSnapshot';
import {defaults,localClock,dueEvents,type Settings} from '../../supabase/functions/_shared/studyReminders';

export const scheduleChanged='study-schedule-changed';
export const deliveryStatus='study-delivery-status';

async function preferences(db:typeof supabase,user:string){
  const {data,error}=await db.from('study_reminder_preferences').select('timetable_id,settings').eq('user_id',user);
  if(!error)return data || [];
  if(!['PGRST205','42P01'].includes(error.code))throw Error('Cannot refresh reminder settings. Check your connection.');
  const prefix='study-local-prefs:'+user+':';
  return Object.keys(localStorage).filter(k=>k.startsWith(prefix)).map(k=>({
    timetable_id:k.slice(prefix.length),settings:JSON.parse(localStorage.getItem(k) || '{}')
  }));
}

export function deliveredKeys(user:string,timetable:string):string[]{
  try{
    const saved=JSON.parse(localStorage.getItem('study-local:'+user+':'+timetable)||'[]');
    return Array.isArray(saved)?saved:[];
  }catch{return []}
}

async function deliver(db:typeof supabase,user:string,timetable:string,p:Settings,current:()=>boolean){
  if(!p.enabled)return;
  const clock=localClock(new Date(),p.timezone);
  if(clock.time!==p.morning && clock.time!==p.evening)return;
  const key='study-local:'+user+':'+timetable;
  const slot=clock.date+':'+(clock.time===p.morning?'morning':'evening');
  const previous=()=>deliveredKeys(user,timetable);
  if(previous().includes(slot))return;
  const {exams,tasks}=await reminderSnapshot(db,user,timetable);
  const {data:doc,error}=await db.from('exam_timetable_documents')
    .select('uploaded_at,confirmation_status,deletion_requested_at,storage_delete_completed_at')
    .eq('user_id',user).eq('id',timetable).maybeSingle();
  if(error)throw Error('Cannot check the latest timetable.');
  if(!doc?.uploaded_at || doc.confirmation_status!=='confirmed' || doc.deletion_requested_at || doc.storage_delete_completed_at)return;
  if(examPeriod(exams,localClock(new Date(doc.uploaded_at),p.timezone).date)?.status!=='open')return;
  const [event]=dueEvents(new Date(),p,exams,tasks);
  if(!event || event.key!==slot)return;
  const tag='study-'+timetable+'-'+slot;
  const show=async()=>{
    const cache=typeof caches!=='undefined' ? await caches.open('study-reminders').catch(()=>null) : null;
    const path='/study-delivery/'+encodeURIComponent(tag);
    if(previous().includes(slot) || await cache?.match(path))return;
    if((await db.auth.getSession()).data.session?.user.id!==user || !current() || permissionStatus()!=='granted')return;
    const now=localClock(new Date(),p.timezone);
    if(now.time!==event.time || now.date!==event.date)return;
    await displayAlert('StudyMate AI – Study Reminder',{
      tag,body:event.shortBody,icon:'/study-icon.svg',data:{timetable,reminderKey:slot}
    });
    localStorage.setItem(key,JSON.stringify([...previous(),slot].slice(-32)));
    await cache?.put(path,new Response(String(Date.now()+2*86400000)));
    if(cache)for(const request of await cache.keys()){
      if(new URL(request.url).pathname.startsWith('/study-delivery/') &&
        Number(await (await cache.match(request))?.text())<Date.now())await cache.delete(request);
    }
  };
  await (navigator.locks ? navigator.locks.request(tag,show) : show());
}

// One scheduler per authenticated app, independent of the current route.
export function startReminders(user:string,db=supabase){
  let generation=0,active=true,timer:number;
  const status=(message:string,timetable?:string)=>window.dispatchEvent(new CustomEvent(deliveryStatus,{detail:{user,timetable,message}}));
  let retry:number|undefined;
  const check=async(attempt=0)=>{
    clearTimeout(retry);
    let failed=false;
    const version=++generation;
    if(!active || permissionStatus()!=='granted')return;
    const current=()=>active && generation===version;
    try{
      const rows=await preferences(db,user);
      if(!current())return;
      if(navigator.serviceWorker && rows.some(row=>row.settings?.enabled))void worker().catch(()=>{});
      status('');
      await Promise.all(rows.map(async row=>{
        try{await deliver(db,user,row.timetable_id,{...defaults,...row.settings},current)}
        catch(e){failed=true;if(current())status(e instanceof Error?e.message:'Notification delivery failed.',row.timetable_id)}
      }));
    }catch{failed=true;if(current())status('Cannot refresh reminder settings. Check your connection.')}
    if(failed && current() && attempt<2 && Date.now()%60000<49000){
      retry=window.setTimeout(()=>void check(attempt+1),10000);
    }
  };
  const refresh=()=>void check();
  const tick=()=>{
    timer=window.setTimeout(tick,60000-Date.now()%60000+100);
    void check();
  };
  const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel(scheduleChanged);
  if(channel)channel.onmessage=refresh;
  const events=[scheduleChanged,'focus','online','pageshow'];
  events.forEach(name=>window.addEventListener(name,refresh));
  document.addEventListener('visibilitychange',refresh);
  tick();
  return ()=>{
    active=false;clearTimeout(timer);clearTimeout(retry);channel?.close();
    events.forEach(name=>window.removeEventListener(name,refresh));
    document.removeEventListener('visibilitychange',refresh);
  };
}
