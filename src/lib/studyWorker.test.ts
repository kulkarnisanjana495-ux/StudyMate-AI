import {it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

it('opens the planner or focuses and navigates a matching tab without navigating other modules',async()=>{
  const listeners:Record<string,(event:unknown)=>void>={};
  const openWindow=vi.fn(),focus=vi.fn(),navigate=vi.fn(async()=>({focus}));
  const tabs=[{url:'https://study.example/modules/quiz',navigate,focus}];
  const self={location:{origin:'https://study.example'},addEventListener:(k:string,f:(event:unknown)=>void)=>listeners[k]=f,
    clients:{openWindow,matchAll:async()=>tabs}};
  runInNewContext(readFileSync('public/study-reminders-sw.js','utf8'),{self,URL});
  const click=(reminderKey?:string)=>new Promise<void>(resolve=>listeners.notificationclick({
    notification:{close:vi.fn(),data:{timetable:'abc',reminderKey}},waitUntil:resolve}));
  await click();
  expect(openWindow).toHaveBeenCalledWith('https://study.example/modules/exam-prep?studyReminder=abc');
  expect(navigate).not.toHaveBeenCalled();
  tabs.push({url:'https://study.example/modules/exam-prep',navigate,focus});
  await click('2026-12-23:morning');
  expect(navigate).toHaveBeenCalledWith('https://study.example/modules/exam-prep?studyReminder=abc&reminderKey=2026-12-23%3Amorning');
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(focus).toHaveBeenCalledTimes(1);
});

it('shares local delivery keys with push and records only a successful browser display',async()=>{
  const entries=new Map<string,Response>();
  entries.set('/study-device',new Response('device'));
  const cache={
    match:async(key:string)=>entries.get(key)?.clone(),
    put:async(key:string,value:Response)=>{entries.set(key,value)},
    keys:async()=>[]
  };
  const showNotification=vi.fn();
  const listeners:Record<string,(event:unknown)=>void>={};
  const self={registration:{showNotification},addEventListener:(k:string,f:(event:unknown)=>void)=>listeners[k]=f};
  runInNewContext(readFileSync('public/study-reminders-sw.js','utf8'),{
    self,URL,Response,caches:{open:async()=>cache},navigator:{}
  });
  const push=(tag:string)=>new Promise<void>(resolve=>listeners.push({
    waitUntil:resolve,data:{json:()=>({device:'device',body:'Networks',tag,expires:Date.now()+60000})}
  }));
  const tag='study-document-2035-01-01:morning';
  const key='/study-delivery/'+encodeURIComponent(tag);
  entries.set(key,new Response('local'));
  await push(tag);
  expect(showNotification).not.toHaveBeenCalled();
  entries.delete(key);
  showNotification.mockRejectedValueOnce(Error('blocked'));
  await expect(push(tag)).rejects.toThrow('blocked');
  expect(entries.has(key)).toBe(false);
  await push(tag);
  await push(tag);
  expect(showNotification).toHaveBeenCalledTimes(2);
  expect(entries.has(key)).toBe(true);
});
