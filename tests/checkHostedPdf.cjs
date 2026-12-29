// Interactive only. Sign in manually. No cookies, credentials or content are recorded.
const {chromium}=require('playwright-core');
(async()=>{
  const {createServer}=await import('vite');
  process.env.DISABLE_HMR='true';
  const vite=await createServer({logLevel:'silent',server:{host:'127.0.0.1',port:5194,strictPort:true,watch:null}});
  const print=console.log;
  for(const level of ['info','warn','error','log']){
    console[level]=(label,event)=>{
      if(!event?.requestId || !String(label).startsWith('[pdf-learning]'))return;
      const {requestId,endpoint,status,provider,outcome,reason,build,configured,eligible,attempt}=event;
      print(JSON.stringify({label,requestId,endpoint,status,provider,outcome,reason,build,configured,eligible,attempt}));
    };
  }
  let browser;
  try{
    await vite.listen();
    browser=await chromium.launch({channel:'chrome',headless:false});
    const page=await browser.newPage();
    page.on('response',async res=>{
      const url=new URL(res.url());
      if(url.origin==='http://127.0.0.1:5194' && url.pathname==='/api/pdf-learning/answer'){
        print('Browser',res.request().method(),url.pathname,res.status(),await res.headerValue('x-pdf-generation'),await res.headerValue('x-pdf-request-id'));
      }
    });
    await page.goto('http://127.0.0.1:5194/modules/pdf-learning',{waitUntil:'domcontentloaded'});
    print('StudyMate browser ready');
    await new Promise(resolve=>browser.once('disconnected',resolve));
  }finally{await browser?.close();await vite.close()}
})().catch(e=>{process.stderr.write('Browser check failed: '+e.name+' '+(e.code||'')+'\n');process.exitCode=1});
