import postgres from 'npm:postgres@3.4.7';

let pool: ReturnType<typeof postgres> | undefined;
function database(){
  const url = Deno.env.get('SUPABASE_DB_URL');
  if (!url) throw Error('Missing server database connection');
  return pool ??= postgres(url, {prepare:false,max:1,idle_timeout:10,connect_timeout:3,
     onnotice:()=>{}});
}

// Never pass SQL exceptions or credential values into provider traces.
export async function imageCredentials(){
  const values=new Map<string,string>();
  for(const name of ['SERPAPI_API_KEY',...Array.from({length:16},(_,i)=>'SERPAPI_API_KEY_'+(i+1))]){
    const key=Deno.env.get(name)?.trim();
    if(key)values.set(name,key);
  }
  try {
    const sql=database();
    const [schema]=await sql`select to_regclass('tutor_private.serpapi_status') is not null as status,
      to_regclass('tutor_private.image_usage') is not null as usage`;
    if(!schema.usage)retryUsageAt=Date.now()+60000;
    if(!schema.status && !schema.usage)return values;
    const rows=schema.status?await sql`
      select s.slot, s.enabled and coalesce(s.cooldown_until<=now(),true) as available,
        case when s.enabled and coalesce(s.cooldown_until<=now(),true) then d.decrypted_secret end as value
      from tutor_private.serpapi_status s
      left join vault.decrypted_secrets d on d.name=s.slot
      where s.slot <> 'cache' order by length(s.slot),s.slot`
      :await sql`select slot, enabled and coalesce(cooldown_until<=now(),true) as available,
        null::text as value from tutor_private.image_usage where slot <> 'cache'`;
    if(rows.some(r=>r.slot==='provider'&&!r.available))return new Map<string,string>();
    for(const row of rows){
      if(!/^SERPAPI_API_KEY(?:_[1-9][0-9]*)?$/.test(row.slot))continue;
      if(!row.available)values.delete(row.slot);
      else if(row.value!==null)values.set(row.slot,row.value.trim());
    }
    return values;
  }catch{
    console.warn('SerpApi configuration unavailable');
    return new Map<string,string>();
  }
}

let retryUsageAt=0;
export async function recordImageUsage(slot:string,category:string,delay=0){
  if(Date.now()<retryUsageAt)return;
  try {
    const sql=database();
    const hit=category==='cache_hit';
    const count=slot==='cache'||slot==='provider'?0:1;
    await sql`insert into tutor_private.image_usage as u
      (slot,requests,last_success,last_failure,cooldown_until,cache_hits,avoided)
      values (${slot},${count},${category==='success'?new Date():null},${category==='success'||slot==='cache'?null:category},
        ${delay>0?new Date(Date.now()+Math.min(delay,2592000000)):null},${hit?1:0},${slot==='cache'?1:0})
      on conflict(slot) do update set requests=u.requests+excluded.requests,
      last_success=coalesce(excluded.last_success,u.last_success),
      last_failure=coalesce(excluded.last_failure,u.last_failure),
      cooldown_until=greatest(u.cooldown_until,excluded.cooldown_until),
      cache_hits=u.cache_hits+excluded.cache_hits,avoided=u.avoided+excluded.avoided`;
  }catch{retryUsageAt=Date.now()+60000;console.warn('Image usage recording unavailable')}
}
