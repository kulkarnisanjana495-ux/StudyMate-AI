import { AsyncLocalStorage } from 'node:async_hooks';

const context = new AsyncLocalStorage<{ end: number; times: Map<string,number> }>();
export async function timedStart(run: () => Promise<Response>, budget=32_000) {
  const times = new Map<string,number>();
  return context.run({end: performance.now()+Math.min(32_000,Math.max(0,budget)), times}, async () => {
    const response = await run();
    response.headers.set('Server-Timing', Array.from(times, ([name,ms]) => name+';dur='+ms.toFixed(2)).join(', '));
    return response;
  });
}

export function record(name:string, start:number) {
  const times = context.getStore()?.times;
  times?.set(name,(times.get(name)??0)+performance.now()-start);
}

export async function measure<T>(name:string, work:Promise<T>) {
  const start = performance.now();
  try { return await work; } finally { record(name,start); }
}

export function remainingBudget(){
  return Math.floor((context.getStore()?.end ?? Infinity)-performance.now());
}

export function edgeMetrics(response:Response){
  for(const metric of (response.headers.get('Server-Timing')||'').split(',')){
    const parts=/^\s*(auth|bank|history|filter|credentials|provider|validation|verification|persistence);dur=(\d{1,6}\.\d\d)$/.exec(metric);
    if(parts) context.getStore()?.times.set('edge_'+parts[1],Number(parts[2]));
  }
}

export function requestBudget() {
  const remaining = (context.getStore()?.end ?? Infinity)-performance.now();
  if (remaining < 200) throw new DOMException('Generation deadline reached','TimeoutError');
  return Math.min(12_000,Math.floor(remaining));
}
export function interactive() { return !!context.getStore(); }
