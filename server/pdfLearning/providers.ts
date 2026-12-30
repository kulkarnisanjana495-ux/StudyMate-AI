type Environment = Record<string,string|undefined>;
const cooldown = new Map<string,number>();
const offsets = new Map<string,number>();
const local = () => (globalThis as {process?:{env:Environment}}).process?.env ?? {};
// Only registered adapters can receive credentials. Never derive hosts from secrets.
export const adapters:Record<string,{endpoint:string;model:string;defaultVision?:boolean;wire:'gemini'|'groq'|'chat'}>={
  GEMINI:{defaultVision:true,wire:'gemini',endpoint:'https://generativelanguage.googleapis.com/v1beta/models/',model:'gemini-3.1-flash-lite'},
  GROQ:{defaultVision:true,wire:'groq',endpoint:'https://api.groq.com/openai/v1/chat/completions',model:'qwen/qwen3.8-27b'},
  NVIDIA:{wire:'chat',endpoint:'https://integrate.api.nvidia.com/v1/chat/completions',model:'nvidia/nemotron-3.5-lightning-30b-a3b'}
};
const priority=()=>Object.keys(adapters);
export function registeredProvider(value:unknown):value is string {
  return typeof value==='string' && Object.hasOwn(adapters,value);
}
export function providerSetting(name:string){
  return priority().some(p=>new RegExp('^'+p+'_(API_KEY_?\\d*|MODEL|RAG_MODEL|VISION_MODEL|ENABLED)$').test(name)) || /^NVIDIA_API(?:_?\d+)?$/.test(name);
}
export function modelFor(provider:string,visual:boolean,env:Environment=local()){
  return (visual && env[provider+'_VISION_MODEL']?.trim()) || env[provider+'_MODEL']?.trim() ||
    env[provider+'_RAG_MODEL']?.trim() || adapters[provider].model;
}
export function containsCredential(text:string,env:Environment=local()){
  return Object.entries(env).some(([name,value])=>value?.trim() &&
    (providerSetting(name) && /_API/.test(name) || /^SUPABASE_(SERVICE_ROLE_KEY|SECRET_KEY)$/.test(name)) &&
    text.includes(value.trim()));
}
export function safeModel(model:string,env:Environment=local()){
  return /^[a-z0-9_.:/-]{1,120}$/i.test(model) && !containsCredential(model,env)?model:'custom';
}

function configured(provider:string, visual:boolean, env:Environment) {
  if (/^(false|0|off)$/i.test(env[provider+'_ENABLED'] || '')) return [];
  const adapter=adapters[provider];
  const defaultVision=adapter.defaultVision && modelFor(provider,false,env)===adapter.model;
  if(visual && !defaultVision && !env[provider+'_VISION_MODEL']?.trim())return [];
  const pattern = new RegExp('^'+provider+'_API_KEY_?\\d*$');
  return Object.entries(env).flatMap(([name,value])=>{
    const key = value?.trim();
    const alias = provider==='NVIDIA' && /^NVIDIA_API(?:_?\d+)?$/.test(name);
    if (!key || !(alias || pattern.test(name))) return [];
    return [{provider,key,name,model:modelFor(provider,visual,env)}];
  });
}

export function configuredProviders(visual:boolean,env:Environment=local()) {
  return priority().filter(provider=>configured(provider,visual,env).length>0);
}

export function providers(visual:boolean,env:Environment=local()) {
  const seen = new Set<string>();
  return priority().flatMap(provider=>{
    const keys = configured(provider,visual,env).filter(({key})=>{
      if (seen.has(key) || (cooldown.get(key) || 0)>Date.now()) return false;
      seen.add(key);
      return true;
    });
    if (!keys.length) return [];
    const group=provider+(visual?':visual':':text');
    const offset = (offsets.get(group)||0)%keys.length;
    offsets.set(group,offset+1);
    return keys.slice(offset).concat(keys.slice(0,offset));
  });
}

export function penalize(key:string,status:number|null,retryAfter?:string|null,temporary=false) {
  const wait=retryAfter ? (/^\d+$/.test(retryAfter)?Number(retryAfter)*1000:Date.parse(retryAfter)-Date.now()) : 0;
  const until=Date.now()+([401,403].includes(status||0)?Infinity:status===429?Math.min(3600000,Math.max(1000,wait||60000)):10000);
  const temporaryUntil=Date.now()+Math.max(wait||0,Number.isFinite(until)?until-Date.now():900000);
  cooldown.set(key,Math.max(temporary?temporaryUntil:until,cooldown.get(key)||0));
}

export function coolingCount(env:Environment=local()){
  return new Set(priority().flatMap(p=>configured(p,false,env)).filter(({key})=>(cooldown.get(key)||0)>Date.now()).map(c=>c.key)).size;
}

export function resetProviderHealth() { cooldown.clear(); offsets.clear(); }

export function configuredKeyCount(env:Environment=local()){return new Set(priority().flatMap(p=>configured(p,false,env).map(c=>c.key))).size}