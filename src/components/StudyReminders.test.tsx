// @vitest-environment jsdom
import {startReminders} from '../lib/reminderScheduler';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi,afterEach,beforeEach} from 'vitest';
import {Reminders} from './StudyReminders';
import {sendTest,connectDevice,disconnectDevice,permissionStatus} from '../lib/studyPush';
import * as providers from '../../server/aiProviderService';

const db=vi.hoisted(()=>({from:vi.fn(),auth:{getSession:vi.fn()}}));
vi.mock('../lib/supabase',()=>({supabase:db}));
const network=vi.fn();
const showNotification=vi.fn();
const subscribe=vi.fn();
const unsubscribe=vi.fn();
const register=vi.fn();
const update=vi.fn();
const requestPermission=vi.fn();
const subscription={unsubscribe,toJSON:()=>({endpoint:'https://fcm.googleapis.com/test',keys:{auth:'test',p256dh:'key'}})};
const reg={showNotification,getNotifications:async()=>[],pushManager:{getSubscription:vi.fn(),subscribe}};
let rows:any[]=[];
let settings:any;
beforeEach(()=>{
  vi.clearAllMocks();
  settings=null; rows=[];
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('fetch',network);
  vi.spyOn(providers,'callAiWithFailover').mockRejectedValue(Error('offline'));
  vi.stubGlobal('Notification',{permission:'granted',requestPermission});
  vi.stubGlobal('caches',{open:async()=>({put:vi.fn(),delete:vi.fn(),match:vi.fn(),keys:async()=>[]})});
  vi.stubGlobal('Response',class{});
  Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register,ready:Promise.resolve(reg),getRegistration:async()=>reg}});
  subscribe.mockResolvedValue(subscription);
  reg.pushManager.getSubscription.mockResolvedValue(null);
  db.auth.getSession.mockResolvedValue({data:{session:{user:{id:'u'}}}});
  db.from.mockImplementation((table:string)=>({
    get data(){return table==='study_reminder_preferences'?[{timetable_id:'t',settings}]:rows},eq(){return this},select(){return this},update(values:any){update(values);return this},
    upsert(row:any){if(table==='study_reminder_preferences')settings=row.settings;return this},
    single:async()=>({data:{settings}}),maybeSingle:async()=>({data:{settings,uploaded_at:'2034-12-20',confirmation_status:'confirmed'}})
  }));
});
afterEach(()=>{
  expect(network).not.toHaveBeenCalled();expect(providers.callAiWithFailover).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllGlobals();
});
it('registers the worker, submits a real notification request and reports OS API failure',async()=>{
  await sendTest('t');
  expect(register).toHaveBeenCalledWith('/study-reminders-sw.js',{scope:'/'});
  expect(showNotification).toHaveBeenCalledWith('StudyMate AI – Test Reminder',expect.objectContaining({tag:'study-test'}));
  showNotification.mockRejectedValueOnce(Error('blocked by device'));
  await expect(sendTest('t')).rejects.toThrow('blocked by device');
});
it('creates a device, reuses its subscription, then unbinds on logout',async()=>{
  const id=await connectDevice('u','YQ');
  reg.pushManager.getSubscription.mockResolvedValue(subscription);
  expect(await connectDevice('u','YQ')).toBe(id);
  expect(subscribe).toHaveBeenCalledTimes(1);
  await disconnectDevice('u');
  expect(update).toHaveBeenCalledWith({active:false});
  expect(unsubscribe).toHaveBeenCalledOnce();
});
it('handles unsupported browsers and denied permission',async()=>{
  vi.stubGlobal('Notification',undefined);
  expect(permissionStatus()).toBe('unsupported');
  vi.stubGlobal('Notification',{permission:'denied'});
  await expect(sendTest('t')).rejects.toThrow('denied');
  expect(showNotification).not.toHaveBeenCalled();
});
it('requests permission explicitly, restores preferences across remounts and disables',async()=>{
  vi.stubGlobal('Notification',{permission:'default',requestPermission});
  requestPermission.mockImplementation(async()=>{vi.stubGlobal('Notification',{permission:'granted'});return 'granted'});
  const host=document.createElement('div');
  const root=createRoot(host);
  const mount=()=>act(async()=>root.render(<Reminders user="u" timetable="t" exams={[]} tasks={[]}/>));
  const toggle=()=>host.querySelector<HTMLInputElement>('[role=switch]')!;
  await mount();
  expect(host.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
  expect(host.querySelectorAll('input[type=time]')).toHaveLength(2);
  expect(host.textContent).not.toMatch(/Upcoming exams|Emergency Triage|Include exam day|Final preparation day/);
  expect(requestPermission).not.toHaveBeenCalled();
  await act(async()=>toggle().click());
  expect(settings).toEqual({enabled:true,morning:'07:00',evening:'19:00',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone});
  await act(async()=>root.render(null));await mount();
  expect(toggle().checked).toBe(true);
  expect(requestPermission).toHaveBeenCalledOnce();
  await act(async()=>toggle().click());
  expect(settings.enabled).toBe(false);
  await act(async()=>root.unmount());
});

it('refreshes the preview from saved work and delivers only remaining work once on focus',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-01-01T01:29Z'));
  settings={enabled:true,timezone:'Asia/Kolkata'};
  const stop=startReminders('u');
  rows=['Math','Physics'].map((subject,id)=>({subject,id,exam_date:'2035-01-08',study_plan:[{date:'2035-01-01',status:'pending'}]}));
  const host=document.createElement('div');
  const root=createRoot(host);
  try{
    await act(async()=>root.render(<Reminders user="u" timetable="t" exams={[]} tasks={[]}/>));
    expect(host.textContent).toContain('7:00 AM IST');
    expect(host.textContent).toContain('Math (exam on 8 January)');
    rows[0].study_plan[0].status='completed';
    vi.setSystemTime(new Date('2035-01-01T01:30Z'));
    for(let i=0;i<2;i++)await act(async()=>{window.dispatchEvent(new Event('focus'))});
    expect(showNotification).toHaveBeenCalledOnce();
    const options=showNotification.mock.calls[0][1];
    expect(options.body).toContain('Physics');
    expect(options.body).not.toContain('Math');
    expect(options.data.reminderKey).toBe('2035-01-01:morning');
  }finally{
    stop();await act(async()=>root.unmount());
    vi.useRealTimers();
  }
});

it('hides settings for a rejected timetable, shows saved exam alerts, then stops automatically',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-01-02T00:30Z'));
  rows=[{id:'a',subject:'Math',exam_date:'2035-01-01'},{id:'b',subject:'Networks',exam_date:'2035-01-03'}];
  const exams=rows.map(r=>({id:r.id,subject:r.subject,date:r.exam_date}));
  const host=document.createElement('div');
  const root=createRoot(host);
  const mount=()=>act(async()=>root.render(<Reminders user="u" timetable="t" existingOnly exams={exams} tasks={[]}/>));
  try{
    await mount();
    expect(host.textContent).toBe('');
    await act(async()=>root.render(null));
    settings={enabled:true,timezone:'Asia/Kolkata',upcoming:false,examDay:false};
    await mount();
    expect(host.textContent).toContain('Exam tomorrow');
    expect(host.textContent).toContain('Networks');
    expect(host.textContent).not.toContain('Emergency Triage');
    vi.setSystemTime(new Date('2035-01-04T00:30Z'));
    await act(async()=>{window.dispatchEvent(new Event('focus'))});
    expect(host.textContent).toBe('No upcoming reminders. Your examination period has ended.');
    expect(showNotification).not.toHaveBeenCalled();
  }finally{await act(async()=>root.unmount());vi.useRealTimers()}
});

it('delivers on consecutive dates, suppresses repeated checks and stops on logout',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-01-01T01:29:59Z'));
  settings={enabled:true,timezone:'Asia/Kolkata'};
  rows=[{subject:'Networks',id:'1',exam_date:'2035-01-15',study_plan:[1,2,3].map(day=>({date:'2035-01-0'+day,status:'pending'}))}];
  const stop=startReminders('u');
  try{
    for(const day of [1,2]){
      vi.setSystemTime(new Date('2035-01-0'+day+'T01:29:59Z'));
      if(day===1)await vi.advanceTimersByTimeAsync(1200);
      else {
        vi.setSystemTime(new Date('2035-01-02T01:30:01Z'));
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(0);
      }
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
      expect(showNotification).toHaveBeenCalledTimes(day);
      expect(showNotification.mock.calls[day-1][1].data.reminderKey).toBe('2035-01-0'+day+':morning');
    }
    stop();
    vi.setSystemTime(new Date('2035-01-03T01:30Z'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(showNotification).toHaveBeenCalledTimes(2);
  }finally{stop();vi.useRealTimers()}
});

it('does not commit a failed notification and retries within the selected minute',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-01-01T01:30Z'));
  settings={enabled:true,timezone:'Asia/Kolkata'};
  rows=[{id:'a',subject:'Math',exam_date:'2035-01-02'}];
  showNotification.mockRejectedValueOnce(Error('device failure'));
  const stop=startReminders('u');
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem('study-local:u:t')).toBeNull();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(showNotification).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('study-local:u:t')).toContain('2035-01-01:morning');
  }finally{stop();vi.useRealTimers()}
});

it.each([
  {deletion_requested_at:'2035-01-01'},
  {storage_delete_completed_at:'2035-01-01'},
  {confirmation_status:'pending'},
  {uploaded_at:'2035-01-02'}
])('suppresses ineligible timetable %j',async change=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2035-01-01T01:30Z'));
  const dbFixture={from:(table:string)=>({
    select(){return this},eq(){return this},
    get data(){return table==='study_reminder_preferences'?[{timetable_id:'t',settings:{enabled:true,timezone:'Asia/Kolkata'}}]:
      [{id:'a',subject:'Math',exam_date:'2035-01-02'}]},
    maybeSingle(){return {data:{uploaded_at:'2034-12-01',confirmation_status:'confirmed',...change}}}
  }),auth:db.auth};
  const stop=startReminders('u',dbFixture as never);
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(showNotification).not.toHaveBeenCalled();
    expect(localStorage.getItem('study-local:u:t')).toBeNull();
  }finally{stop();vi.useRealTimers()}
});

it('uses the active page notification constructor when there is no service worker',async()=>{
  Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:undefined});
  const created=vi.fn();
  class PageNotification {
    static permission='granted';
    onshow?:()=>void;
    constructor(title:string,options:NotificationOptions){
      created(title,options);
      queueMicrotask(()=>this.onshow?.());
    }
  }
  vi.stubGlobal('Notification',PageNotification);
  await sendTest('t');
  expect(created).toHaveBeenCalledWith('StudyMate AI – Test Reminder',expect.objectContaining({icon:'/study-icon.svg'}));
});
