import {supabase} from './supabase';

export function permissionStatus() {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (window.isSecureContext === false) return 'insecure';
  return Notification.permission;
}
export async function requestAlerts() {
  return permissionStatus()==='default' ? Notification.requestPermission() : permissionStatus();
}
let registration:Promise<ServiceWorkerRegistration>|undefined;
let container:ServiceWorkerContainer|undefined;
export async function worker() {
  if(!registration || container!==navigator.serviceWorker){
    container=navigator.serviceWorker;
    registration=activateWorker().catch(error=>{registration=undefined;throw error});
  }
  const ready=await registration;
  if(ready.active?.state==='redundant'){
    registration=undefined;
    return activateWorker();
  }
  return ready;
}
async function activateWorker() {
  if (!navigator.serviceWorker) throw Error('Service workers require a supported browser and HTTPS or localhost.');
  await navigator.serviceWorker.register('/study-reminders-sw.js',{scope:'/'});
  let timer:number|undefined;
  try{
    return await Promise.race([navigator.serviceWorker.ready,new Promise<never>((_,reject)=>{
      timer=window.setTimeout(()=>reject(Error('The reminder service worker did not activate. Reload and retry.')),15000);
    })]);
  }finally{clearTimeout(timer)}
}
export async function sendTest(timetable:string) {
  const permission=permissionStatus();
  if (permission!=='granted') throw Error('Notification permission is '+permission+'. Enable reminders or allow notifications in site settings.');
  const title='StudyMate AI – Test Reminder';
  const options={body:'Your study reminders are working successfully. You will receive notifications based on your examination timetable and study preferences.',
    icon:'/study-icon.svg',tag:'study-test',data:{timetable}};
  return displayAlert(title,options);
}
export async function displayAlert(title:string, options:NotificationOptions & {data:{timetable:string;reminderKey?:string}}) {
  if(navigator.serviceWorker){
    const registration=await worker().catch(()=>null);
    if(registration?.showNotification){
      const actions=(Notification as typeof Notification & {maxActions?:number}).maxActions
        ? [{action:'planner',title:'Open Study Planner'}] : [];
      return registration.showNotification(title,{...options,...(actions.length?{actions}:{})});
    }
  }
  await new Promise<void>((resolve,reject)=>{
    const notification=new Notification(title,options);
    notification.onclick=()=>{
      const url=new URL('/modules/exam-prep',location.origin);
      url.searchParams.set('studyReminder',options.data.timetable);
      if(options.data.reminderKey)url.searchParams.set('reminderKey',options.data.reminderKey);
      window.focus();location.assign(url);notification.close();
    };
    notification.onshow=()=>resolve();
    notification.onerror=()=>reject(Error('Browser reported a notification display failure.'));
  });
}

const bindingKey='study-push-binding';
export function deviceId(user:string) {
  const binding=localStorage.getItem(bindingKey);
  return binding?.startsWith(user+':') ? binding.slice(user.length+1) : '';
}
export function connectDevice(user:string,publicKey:string) {
  const register=()=>registerDevice(user,publicKey);
  return navigator.locks ? navigator.locks.request('study-device',register) : register();
}
async function registerDevice(user:string,publicKey:string) {
  if(!publicKey)throw Error('Background push requires a configured VAPID public key.');
  if(permissionStatus()!=='granted')throw Error('Allow notifications in browser site settings.');
  const reg=await worker();
  if(!reg.pushManager)throw Error('This browser does not support Web Push.');
  const key=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  let existing=await reg.pushManager.getSubscription();
  const prior=existing?.options?.applicationServerKey;
  if(existing && prior && (prior.byteLength!==key.length || new Uint8Array(prior).some((b,i)=>key[i]!==b))){
    await existing.unsubscribe();
    existing=null;
  }
  const subscription=existing ||
    await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const {data}=await supabase.auth.getSession();
  if(data.session?.user.id!==user)throw Error('The signed-in account changed.');
  const id=deviceId(user)||localStorage.getItem('study-consent:'+user)||crypto.randomUUID();
  const payload=subscription.toJSON();
  if(!payload.endpoint || !payload.keys?.auth || !payload.keys.p256dh)throw Error('The subscription has no encryption keys.');
  const result=await supabase.from('study_push_devices').upsert({
    user_id:user,id,endpoint:payload.endpoint,keys:payload.keys,active:true
  },{onConflict:'user_id,id'});
  if(result.error)throw Error(result.error.message);
  if((await supabase.auth.getSession()).data.session?.user.id!==user){
    await subscription.unsubscribe();
    throw Error('The signed-in account changed.');
  }
  const cache=await caches.open('study-reminders');
  await cache.put('/study-device',new Response(id));
  localStorage.setItem(bindingKey,user+':'+id);
  localStorage.setItem('study-consent:'+user,id);
  return id;
}
export async function disconnectDevice(user?:string) {
  const binding=localStorage.getItem(bindingKey);
  if(!binding){
    if(navigator.serviceWorker){
      const reg=await navigator.serviceWorker.getRegistration('/');
      if(reg)for(const n of await reg.getNotifications())if(n.tag.startsWith('study-'))n.close();
    }
    return;
  }
  const [owner,id]=binding.split(':');
  if(user && user!==owner)return;
  localStorage.removeItem(bindingKey);
  const cache=await caches.open('study-reminders');
  await cache.delete('/study-device');
  const reg=await navigator.serviceWorker?.getRegistration('/');
  if(reg){
    for(const n of await reg.getNotifications())if(n.tag.startsWith('study-'))n.close();
    await (await reg.pushManager?.getSubscription())?.unsubscribe();
  }
  if(user) {
      await supabase.from('study_push_devices').update({active:false}).eq('user_id',user).eq('id',id);
  }
}
export async function syncDeviceOwner(user?:string){
  if(!user || (localStorage.getItem(bindingKey) && !deviceId(user)))await disconnectDevice();
}
