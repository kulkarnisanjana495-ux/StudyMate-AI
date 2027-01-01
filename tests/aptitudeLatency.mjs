// Real production React component in Chromium with repeatable synthetic transport.
// Run unchanged on both revisions. No project credentials or external requests.
import {execFileSync} from 'node:child_process';
import {relative} from 'node:path';
import { build } from 'esbuild';
import { chromium } from '../node_modules/.cache/apt-browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
const baseline=process.argv.includes('--baseline');
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {MemoryRouter} from 'react-router-dom';
  import {AptitudePracticePage} from './src/pages/AptitudePracticePage';
  window.mount=()=>{
    const root=createRoot(document.querySelector('main'));
    root.render(<MemoryRouter><AptitudePracticePage/></MemoryRouter>);
    return ()=>root.unmount();
  };`},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  minify:true,loader:{'.css':'empty'},plugins:[{name:'local',setup(api){
    if(baseline)api.onLoad({filter:/(AptitudePracticePageV2|AptitudeFormulaSheet|aptitudeService)\.tsx?$/},({path})=>({
      loader:path.endsWith('.tsx')?'tsx':'ts',contents:execFileSync('git',['-c','safe.directory='+process.cwd().replaceAll('\\','/'),'show',
        '1035db3:'+relative(process.cwd(),path).replaceAll('\\','/')],{encoding:'utf8'})
    }));
    api.onResolve({filter:/\/lib\/supabase$/},()=>({path:'supabase',namespace:'local'}));
    api.onLoad({filter:/.*/,namespace:'local'},()=>({contents:`
      export const supabase={auth:{
        async getUser(){await window.delay('auth',35);return {data:{user:{id:'demo'}}}},
        async getSession(){window.count('session');return {data:{session:{user:{id:'demo'},access_token:'fixture'}}}}
      },from(){return this},select(){return this},eq(){return this},order(){return this},
      async limit(){await window.delay('db',35);return {data:[]}}};
    `}));
  }}]});
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
const page=await browser.newPage();
await page.route('**/*',r=>r.fulfill({body:'<main></main>',contentType:'text/html'}));
await page.goto('http://localhost:35176');
page.on('pageerror',e=>console.error(e.message));
await page.addScriptTag({content:bundle.outputFiles[0].text});
const result=await page.evaluate(async()=>{
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  const stats={},now=()=>performance.now();
  let counts={},attempt;
  const sample=(k,v)=>(stats[k]??=[]).push(v);
  window.count=k=>counts[k]=(counts[k]||0)+1;
  window.delay=async(k,ms)=>{count(k);const start=now();await wait(ms);sample(k,now()-start)};
  window.fetch=async(path,opts)=>{
    const op=path.split('/').pop(),body=JSON.parse(opts.body);
    await delay(op,op==='generate'?120:op==='daily'?160:op==='mistakes'?100:50);
    if(op==='generate')attempt={...body,id:'attempt',createdAt:new Date().toISOString(),status:'in_progress',
      questions:Array.from({length:5},(_,i)=>({id:'id'+i,question:'Example '+i,options:['Alpha','Beta','Gamma','Delta'],topicId:'number-system',difficulty:'easy'})),responses:[]};
    return Response.json(op==='generate'?attempt:op==='submit'?{...attempt,status:'submitted',correctCount:1}:
      op==='reveal'?{correctOption:0,isCorrect:true,explanation:'Explanation ready'}:[]);
  };
  const text=()=>document.querySelector('main').textContent;
  const until=async check=>{const t=now();while(!check()){if(now()-t>2000)throw Error(text().slice(0,350));await wait(1)}};
  const click=pattern=>{const b=[...document.querySelectorAll('button')].find(el=>pattern.test(el.textContent.trim()));
    if(!b)throw Error(pattern+' '+text().slice(0,350));b.click()};
  async function measure(key,pattern,check){
    const start=now();click(pattern);await until(check);sample(key,now()-start);
  }
  for(let n=0;n<21;n++){
    sessionStorage.clear();counts={};
    const start=now(),unmount=window.mount();
    await until(()=>text().includes('Overview'));
    sample('overview',now()-start);
    await until(()=>/No completed attempts yet/.test(text()));
    sample('history',now()-start);
    const initial={...counts};
    await measure('formula',/^Learn$/,()=>document.querySelector('[aria-label="Formula Sheet"]'));
    const topics=()=>[...document.querySelectorAll('button[aria-current]')];
    const first=topics()[0].textContent;
    const select=topics()[0].parentElement.nextElementSibling.querySelector('button');
    const topicStart=now();
    select.click();
    await until(()=>select.getAttribute('aria-current')==='true');
    sample('topic',now()-topicStart);
    await measure('category',/^Logical Reasoning/,()=>!document.querySelector('[aria-label="Formula Sheet"]'));
    await measure('backToSheet',/^Quantitative Aptitude/,()=>topics()[0]?.textContent===first&&document.querySelector('[aria-label="Formula Sheet"]'));
    await measure('practice',/^Practice$/,()=>text().includes('Start 5-question'));
    click(/^Learning/);await wait(10);
    await measure('firstQuestion',/Start 5-question/,()=>text().includes('Example 0'));
    for(let i=0;i<5;i++){
      click(/Alpha/);await wait(10);
      if(!i){
        await wait(80);
        await measure('evaluate',/^Check answer$/,()=>text().includes('Explanation ready'));
      }
      if(i<4)await measure('next',/^Next$/,()=>text().includes('Example '+(i+1)));
    }
    await measure('finish',/^Finish practice$/,()=>text().includes('Practice result'));
    await wait(215);
    unmount();
    if(!n)for(const key of Object.keys(stats)) stats[key]=[];
    if(n===20)return {stats,initial,counts};
  }
});
assert.equal(result.stats.next.length,80);
for(const [key,values] of Object.entries(result.stats)){
  values.sort((a,b)=>a-b);
  result.stats[key]=[values.length,...[.5,.95].map(q=>+values[Math.ceil(values.length*q)-1].toFixed(1))];
}
if(!baseline){
  assert.equal(result.initial.mistakes,undefined);
  assert.equal(result.initial.daily,undefined);
  assert.equal(result.counts.response,5);
  assert.equal(result.counts.generate,1);
}
console.log(JSON.stringify({baseline,bytes:bundle.outputFiles[0].contents.length,...result}));
}finally{await browser.close()}
