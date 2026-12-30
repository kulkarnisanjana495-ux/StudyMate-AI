const delays = [5000, 30000, 120000];
export function cleanupRetry(owner:string, documentId:string) {
  const key = 'studymate:cleanup:'+owner+':'+documentId;
  const schedule = (attempt=0) => {
    try {
      if (attempt >= delays.length) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify({attempt,due:Date.now()+delays[attempt]}));
    } catch { /* Private browsing may only permit manual retries. */ }
  };
  const read = () => {
    try {
      const item = JSON.parse(localStorage.getItem(key) || 'null');
      if (Number.isInteger(item?.attempt) && item.attempt>=0 && item.attempt<delays.length && Number.isFinite(item.due))
        return item as {attempt:number;due:number};
    } catch { /* Invalid or unavailable state cannot authorize a retry. */ }
    return null;
  };
  const run = async (action:()=>Promise<void>) => {
    const claim = async () => {
      const item = read();
      if (!item || item.due>Date.now()) return;
      schedule(item.attempt+1);
      await action();
    };
    if (navigator.locks) await navigator.locks.request(key,claim);
    else await claim();
  };
  return {schedule,read,run,clear:()=>schedule(delays.length)};
}
