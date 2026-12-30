// Interactive dashboard monitor. Never persist sessions or raw log rows.
const {chromium}=require('playwright-core');
const requestId=process.argv[2];
if(!/^[a-f0-9-]{36}$/i.test(requestId))throw Error('Expected a PDF request ID');
const seen=new Set();
function inspect(message){
  if(typeof message!=='string'||!message.includes(requestId)||!message.includes('pdf-rag-v2'))return;
  const clean=message.replace(/\x1b\[[0-9;]+m/g,'').replace(/["']/g,'');
  const safe={requestId};
  for(const field of ['configured','eligible','cooling','attempt','status']){
    const n=clean.match(new RegExp('\\b'+field+'\\s*:\\s*(\\d{1,4})\\b'));
    if(n)safe[field]=Number(n[1]);
  }
  const providers=clean.match(/\b(GEMINI|GROQ|NVIDIA)\b/g);
  if(providers)safe.providers=providers;
  safe.stage=clean.match(/pdf-rag-v2 (request|validated|incomplete|exhausted|fallback|attempt|outcome)/)?.[1]||'inventory';
  const line=JSON.stringify(safe);
  if(!seen.has(line)){console.log(line);seen.add(line)}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:false});
  const page=await browser.newPage();
  const path='/dashboard/project/zsbtxwiumftuknheynrh/functions/pdf-rag-v2/logs';
  const origin='https://supabase.com';
  page.on('response',async res=>{
    try{
      const u=new URL(res.url());
      if(!page.url().startsWith(origin+path)||!['supabase.com','api.supabase.com'].includes(u.hostname)||
         !/analytics|logs/i.test(u.pathname)||!res.ok())return;
      const data=await res.json();
      const rows=data?.result??data?.data?.result??data?.data??data;
      if(!Array.isArray(rows))return;
      console.log('Dashboard log batch received');
      for(const row of rows)inspect(row?.event_message);
    }catch{}
  });
  await page.goto(origin+path,{waitUntil:'domcontentloaded'});
  console.log('Dashboard window ready');
  let state='';
  const timer=setInterval(async()=>{
    try{
      const url=new URL(page.url());
      const next=url.origin===origin && url.pathname.startsWith(path)?'function logs':url.origin===origin && url.pathname==='/dashboard/projects'?'projects':'awaiting navigation';
      if(next!==state){state=next;console.log(next)}
      if(next==='projects')await page.goto(origin+path,{waitUntil:'domcontentloaded'});
      if(next==='function logs'){
        const messages=await page.evaluate(id=>Array.from(document.querySelectorAll('tr,[role=row],pre')).map(e=>e.textContent).filter(s=>s.includes(id)&&s.length<1800),requestId);
        messages.forEach(inspect);
      }
    }catch{}
  },3000);
  await new Promise(resolve=>browser.once('disconnected',resolve));
  clearInterval(timer);
})().catch(()=>{console.error('Dashboard connection unavailable');process.exitCode=1});
