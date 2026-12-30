const planner = '/modules/exam-prep';
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('push', event => event.waitUntil(display(event.data?.json())));

async function display(message) {
  if(!message?.tag)return;
  const show=()=>displayOnce(message);
  return navigator.locks ? navigator.locks.request(message.tag,show) : show();
}
async function displayOnce(message) {
  if (!message?.device || !message.body || Date.now() >= message.expires) return;
  const cache = await caches.open('study-reminders');
  const binding = await cache.match('/study-device');
  if (!binding || await binding.text() !== message.device) return;
  const key = '/study-delivery/' + encodeURIComponent(message.tag);
  if (await cache.match(key)) return;

  await self.registration.showNotification('StudyMate AI – Study Reminder', {
    ...(self.Notification?.maxActions ? {actions:[{action:'planner',title:'Open Study Planner'}]} : {}),
    body:message.body, tag:message.tag, icon:'/study-icon.svg', data:{timetable:message.timetable,reminderKey:message.reminderKey}
  });
  await cache.put(key,new Response(String(Date.now()+2*86400000)));
  for (const request of await cache.keys()) {
    if (new URL(request.url).pathname.startsWith('/study-delivery/') &&
        Number(await (await cache.match(request))?.text()) < Date.now()) await cache.delete(request);
  }
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(openPlanner(event.notification.data?.timetable,event.notification.data?.reminderKey));
});
async function openPlanner(id,key) {
  const url = new URL(planner,self.location.origin);
  if (id) url.searchParams.set('studyReminder',id);
  if (key) url.searchParams.set('reminderKey',key);
  const windows = await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const current = windows.find(c=>new URL(c.url).pathname === planner);
  if (current) {
    const target = id && current.url !== url.href ? await current.navigate(url.href) : current;
    return target ? target.focus() : self.clients.openWindow(url.href);
  }
  return self.clients.openWindow(url.href);
}
