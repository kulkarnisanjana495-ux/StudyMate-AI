import {scheduleChanged,deliveryStatus,deliveredKeys} from '../lib/reminderScheduler';
import {examPeriod} from '../../supabase/functions/_shared/examPeriod';
import {reminderSnapshot} from '../../supabase/functions/_shared/reminderSnapshot';
﻿import React,{useEffect,useState} from 'react';
import {Button} from './ui/Button';
import {supabase} from '../lib/supabase';
import {connectDevice,deviceId,permissionStatus,requestAlerts,sendTest} from '../lib/studyPush';
import {defaults,dueEvents,nextReminder,eventsFor,previewLabels,localClock,type Settings,type Subject,type Assignment} from '../../supabase/functions/_shared/studyReminders';

function settingsOf(raw:Partial<Settings>={}):Settings{
  const {enabled,morning,evening,timezone}={...defaults,...raw};
  return {enabled,morning,evening,timezone};
}
const zone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone;
const describe=(e:unknown)=>e instanceof Error ? e.message : String(e);
const publicKey=import.meta.env.VITE_STUDY_VAPID_PUBLIC_KEY || '';

export async function saveSettings(user:string,timetable:string,settings:Settings){
  const result=await supabase.from('study_reminder_preferences').upsert({
    user_id:user,timetable_id:timetable,settings
  },{onConflict:'user_id,timetable_id'}).select('settings').single();
  if(result.error || !result.data)throw Error(result.error?.message || 'No settings were returned.');
  return result.data.settings as Settings;
}

export function Reminders({user,timetable,exams,tasks,openedKey,existingOnly=false}:{existingOnly?:boolean;openedKey?:string;user:string;timetable:string;exams:Subject[];tasks:Assignment[]}) {
  const [draft,setDraft]=useState({...defaults,timezone:zone()});
  const [saved,setSaved]=useState(draft);
  const [permission,setPermission]=useState(permissionStatus);
  const [connected,setConnected]=useState(false);
  const [busy,setBusy]=useState(true);
  const [message,setMessage]=useState('');
  const [now,setNow]=useState(()=>new Date());
  const [problem,setProblem]=useState('');
  const [localOnly,setLocalOnly]=useState(false);
  const fallback='study-local-prefs:'+user+':'+timetable;
  const clock=localClock(now,saved.timezone);
  const ended=examPeriod(exams,clock.date)?.status==='expired';
  const active=!ended && saved.enabled && permission==='granted';
  useEffect(()=>{
    let live=true;
    const refresh=()=>{setPermission(permissionStatus());setNow(new Date())};
    const timer=window.setInterval(refresh,30000);
    window.addEventListener('focus',refresh);
    const channel=typeof BroadcastChannel!=='undefined' ? new BroadcastChannel('study-settings-'+user+timetable) : null;
    const load=async()=>{
      try{
        const {data,error}=await supabase.from('study_reminder_preferences').select('settings')
          .eq('user_id',user).eq('timetable_id',timetable).maybeSingle();
        if(!live)return;
        if(error && ['PGRST205','42P01'].includes(error.code)){
          setLocalOnly(true);
          const stored=localStorage.getItem(fallback);
          if(stored){
            const prefs=settingsOf(JSON.parse(stored));
            setSaved(prefs);setDraft(prefs);
          }
          return;
        }
        if(error)throw Error(error.message);
        if(data?.settings){
          const prefs=settingsOf(data.settings);
          setSaved(prefs);setDraft(prefs);
          if(prefs.enabled && examPeriod(exams,localClock(new Date(),prefs.timezone).date)?.status!=='expired' && publicKey && permissionStatus()==='granted' && (deviceId(user) || localStorage.getItem('study-consent:'+user))){
            try{await connectDevice(user,publicKey);if(live)setConnected(true)}
            catch{if(live){setConnected(false);setProblem('Could not register background push. Local reminders remain available.')}}
          }else if(live)setConnected(false);
        }
      }catch(e){if(live)setProblem('Could not load settings. '+describe(e))}
      finally{if(live)setBusy(false)}
    };
    if(channel)channel.onmessage=()=>void load();
    void load();
    return ()=>{live=false;clearInterval(timer);channel?.close();window.removeEventListener('focus',refresh)};
  },[user,timetable]);
  const [snapshot,setSnapshot]=useState<{exams:Subject[];tasks:Assignment[]} | null>(null);
  const [readError,setReadError]=useState('');
  const revision=JSON.stringify([exams,tasks]);
  const refreshKey=clock.date+clock.time;
  const [deliveryError,setDeliveryError]=useState('');
  useEffect(()=>{
    const report=(e:Event)=>{
      const detail=(e as CustomEvent).detail;
      if(detail.user===user && (!detail.timetable || detail.timetable===timetable))setDeliveryError(detail.message);
    };
    window.addEventListener(deliveryStatus,report);
    return ()=>window.removeEventListener(deliveryStatus,report);
  },[user,timetable]);
  useEffect(()=>{
    if(!active && !openedKey)return;
    let live=true;
    let request=0;
    const refresh=async()=>{
      const id=++request;
      try{
        const latest=await reminderSnapshot(supabase,user,timetable);
        if(!live || id!==request)return;
        setReadError('');
        setSnapshot(latest);
      }catch(e){if(live && id===request)setReadError(describe(e))}
    };
    void refresh();
    window.addEventListener('focus',refresh);
    return ()=>{live=false;window.removeEventListener('focus',refresh)};
  },[active,openedKey,user,timetable,revision,refreshKey,saved,connected,localOnly,busy]);
  const opened=openedKey && snapshot ? eventsFor(openedKey.split(':')[0],{...saved,enabled:true},snapshot.exams,snapshot.tasks)
    .find(event=>event.key===openedKey) : null;
  const details=React.useRef<HTMLDivElement>(null);
  useEffect(()=>{if(openedKey && snapshot)details.current?.scrollIntoView?.({block:'center'})},[openedKey,!!snapshot]);
  const summary=active && snapshot ? dueEvents(now,saved,snapshot.exams,snapshot.tasks)[0]?.body : '';
  const run=async(fn:()=>Promise<void>)=>{
    setBusy(true);setMessage('');setProblem('');
    try{await fn()}catch(e){setProblem(describe(e))}finally{setBusy(false)}
  };
  const persist=async (settings:Settings)=>{
    if(!settings.morning || !settings.evening || settings.morning>=settings.evening)throw Error('Choose an evening time later than the morning time.');
    if(settings.enabled && !saved.enabled && (existingOnly || (exams.length && examPeriod(exams,localClock(new Date(),zone()).date)?.status!=='open')))throw Error('The examination period has started.');
    const current=settingsOf({...settings,timezone:zone()});
    if(localOnly)localStorage.setItem(fallback,JSON.stringify(current));
    const prefs=localOnly ? current : await saveSettings(user,timetable,current);
    setSaved(prefs);setDraft(prefs);setConnected(false);
    setMessage(localOnly?'Reminder settings saved on this browser only.':'Reminder settings saved.');
    window.dispatchEvent(new Event(scheduleChanged));
    if(typeof BroadcastChannel!=='undefined'){
      const scheduler=new BroadcastChannel(scheduleChanged);
      scheduler.postMessage('reload');scheduler.close();
      const channel=new BroadcastChannel('study-settings-'+user+timetable);
      channel.postMessage('reload');channel.close();
    }
    if(!localOnly && prefs.enabled && permissionStatus()==='granted' && publicKey){
      try{await connectDevice(user,publicKey);setConnected(true)}
      catch{setProblem('Background push registration failed. Keep StudyMate AI open for local reminders.')}
    }
  };
  const toggle=async(enabled:boolean)=>{
    if(enabled){
      const result=await requestAlerts();
      setPermission(result);
      if(result!=='granted')throw Error('Notification permission is '+result+'.');
    }
    await persist(enabled ? {...draft,enabled} : {...saved,enabled});
  };
  if(existingOnly && !saved.enabled)return null;
  if(ended)return <p role="status">No upcoming reminders. Your examination period has ended.</p>;
  const next=active && snapshot && !readError && !deliveryError ? nextReminder(now,saved,snapshot.exams,snapshot.tasks,deliveredKeys(user,timetable)) : null;
  const labels=next && previewLabels(next,saved.timezone);
  return <section className="mt-5 space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-lg font-bold">Study Reminders</h3>
      <label className="flex items-center gap-2 font-semibold"><input type="checkbox" role="switch" disabled={busy}
        checked={draft.enabled && permission==='granted'} onChange={e=>void run(()=>toggle(e.target.checked))}/>Enable Study Reminders</label>
    </div>
    <p>Browser permission · <strong>{permission}</strong></p>
    {permission==='denied' && <p>Open your browser’s site settings, allow Notifications, then return here.</p>}
    {permission==='unsupported' && <p>This browser does not support notifications. Try a supported browser or installed web app.</p>}
    {permission==='insecure' && <p>Open StudyMate AI over HTTPS or localhost.</p>}
    {localOnly && <p role="status">The reminder tables are not installed. Settings are local to this browser and scheduled alerts require a StudyMate AI tab to stay open.</p>}
    {active && <p>Keep a StudyMate AI tab open and stay signed in for local alerts. {connected?'Device registered. Closed-tab delivery is unverified.':'Background push is unavailable on this device.'}</p>}
    {active && deliveryError && <p role="alert">{deliveryError}</p>}
    {saved.enabled && permission!=='granted' && <Button variant="outline" disabled={busy} onClick={()=>void run(()=>toggle(false))}>Disable saved reminders</Button>}
    <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
      {(['morning','evening'] as const).map(k=><label key={k} className="flex flex-wrap items-center gap-2 capitalize">{k} delivery
        <input type="time" required className="rounded-lg border border-slate-300 p-2 dark:bg-slate-800" value={draft[k]}
          onChange={e=>setDraft({...draft,[k]:e.target.value})}/></label>)}
    </fieldset>
    <p className="text-xs">{localOnly ? 'Browser only.' : 'Settings apply to this timetable across registered devices.'}</p>
    {openedKey && snapshot && <div ref={details} className="rounded-xl border border-indigo-300 p-4">
      <h4 className="font-bold">Reminder details</h4>
      <p className="whitespace-pre-line">{opened?.body || 'This reminder no longer applies to your saved plan.'}</p>
    </div>}
    <div className="space-y-2 rounded-xl bg-indigo-50 p-4 dark:bg-indigo-950">
      <h4 className="font-bold">Next Reminder</h4>
      {readError && <p role="alert">{readError}</p>}
      {next && labels ? <>
        <p><strong>Date:</strong> {labels.date}</p>
        <p><strong>Time:</strong> {labels.time}</p>
        <p><strong>Category:</strong> {next.categories.join(' / ')}</p>
        {next.subjects.length>0 && <><strong>Subjects to study or revise</strong>
          <ul className="list-disc pl-5">{next.subjects.map(name=><li key={name}>{name}</li>)}</ul></>}
        {next.exams.length>0 && <><strong>Examination dates</strong>
          <ul className="list-disc pl-5">{next.exams.map((e,i)=><li key={i}>{e.subject} &mdash; {e.date}</li>)}</ul></>}
        <p className="whitespace-pre-line"><strong>Reason</strong><br/>{next.body}</p>
      </> : readError || deliveryError ? null : !active?'Off':snapshot?examPeriod(snapshot.exams,clock.date)?.status==='expired'?'No upcoming reminders. Your examination period has ended.':'No upcoming reminders.':!readError?'Checking your timetable...':null}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={()=>void run(async()=>{await sendTest(timetable);setMessage('Test accepted by the browser. Check your notifications.');})}>Send Test Notification</Button>
      <Button disabled={busy} onClick={()=>void run(()=>persist(draft))}>Save Reminder Settings</Button>
    </div>
    {message && <p role="status">{message}</p>}
    {problem && <p role="alert" className="break-words text-rose-700 dark:text-rose-300">{problem}</p>}
    {summary && summary!==opened?.body && <p role="status" className="whitespace-pre-line">{summary}</p>}
  </section>;
}
