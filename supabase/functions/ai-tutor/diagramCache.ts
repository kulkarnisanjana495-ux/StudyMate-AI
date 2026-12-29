import {visualVersion} from '../_shared/aiTutorIllustrationPolicy.ts';
import {imageQuery} from './imageSubject.ts';
import type {OnlineDiagram} from './educationalImages.ts';
import {publicSource} from '../_shared/aiTutorImageSources.ts';
// @deno-types="npm:@supabase/supabase-js@2"
import type {SupabaseClient} from '@supabase/supabase-js';

type Mime='image/png'|'image/jpeg'|'image/webp';
export type DiagramFile={bytes:Uint8Array;mime:Mime;meta:OnlineDiagram|null;verified:boolean};
export type Asset={
  imagePath:string;online:OnlineDiagram|null;fingerprint:string;createdAt:string;
  diagramType:'online'|'generated';topic:string;language:string;verification:string;
  expiresAt:number;version:number;
};
type Log=(event:string,fields:Record<string,string|number|boolean>)=>void;
export interface DiagramStore<T=Asset> {
  claim(key:string,lease:string):Promise<T[]|null>;
  finish(key:string,lease:string,assets:T[]):Promise<void>;
  read(path:string):Promise<Uint8Array|null>;
  put(path:string,file:DiagramFile):Promise<boolean>;
}

export function diagramStore<T=Asset>(admin:SupabaseClient):DiagramStore<T>{
  const table='ai_tutor_diagram_cache';
  const bucket=admin.storage.from('ai-tutor-pdfs');
  return {
    async claim(key,lease){
      const {data,error}=await admin.rpc('claim_tutor_diagram',{p_key:key,p_lease:lease});
      if(error)throw error;
      return data;
    },
    async finish(key,lease,assets){
      const row=admin.from(table);
      const op=assets.length?row.update({assets,lease_id:null,lease_until:null,updated_at:new Date().toISOString()}):row.delete();
      const {error}=await op.eq('cache_key',key).eq('lease_id',lease);
      if(error)throw error;
    },
    async read(path){
      const {data,error}=await bucket.download(path);
      if(error||!data||data.size>13000000)return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async put(path,file){
      const {error}=await bucket.upload(path,file.bytes,{contentType:file.mime,upsert:false});
      if(!error)return true;
      // An immutable object with this digest may already exist under another key.
      const bytes=await this.read(path);
      if(!bytes)throw error;
      if(await digest(bytes)!==await digest(file.bytes)){
        // Only repair an object whose content no longer matches its own path.
        if(!path.includes('/'+await digest(file.bytes)+'.'))throw error;
        const repair=await bucket.update(path,file.bytes,{contentType:file.mime});
        if(repair.error)throw repair.error;
        return true;
      }
      return false;
    }
  };
}

export async function digest(input:string|Uint8Array){
  const bytes=typeof input==='string'?new TextEncoder().encode(input):input;
  const hash=await crypto.subtle.digest('SHA-256',bytes as BufferSource);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}

export function diagramIdentity(question:string,answer=''){
  const q=imageQuery(question,answer);
  if(!q)return null;
  // Keep the view, model, requested language and units. Only fold instruction
  // words that cannot change the illustration. Never key on the answer text.
  const raw=question.normalize('NFKC').toLowerCase();
  const details=raw.match(/\b(?:schematic|architecture|cross[ -]section|internal|external|anatomy|sagittal|front|rear|side|top|bottom|longitudinal|transverse|sectional|circuit|block|unlabelled|unlabeled)\b|\d+(?:\.\d+)?\s*(?:kv|v|hz|khz|mhz|ghz|mm|cm|nm|kg|kw)\b|[+%°Ω]/gi)||[];
  return {topic:q.topic,key:JSON.stringify(['diagram-v1',visualVersion,q.query,details.sort()])};
}

function reusable(a:Asset,owner:string){
  if(a.verification!=='vision'||a.version!==visualVersion||!(a.expiresAt>Date.now()))return false;
  const m=a.online;
  if(!m)return a.diagramType==='generated'&&a.imagePath===owner+'/visuals/generated/'+a.fingerprint+'.png';
  return m.validation==='vision'&&m.version===visualVersion&&!!publicSource(m.sourceUrl)&&
    /^https:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/(?:[1-4]\.0|2\.5)|publicdomain\/(?:zero|mark)\/1\.0)\/?$/.test(m.licenseUrl)&&
    (!/\/licenses\//.test(m.licenseUrl)||!!m.author)&&
    a.imagePath.startsWith('shared-diagrams/'+a.fingerprint+'.')&&/^shared-diagrams\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(a.imagePath);
}

type Options={
  question:string;answer:string;owner:string;store:DiagramStore;log:Log;
  previous?:{imagePath?:string;online?:OnlineDiagram|null;fingerprint?:string};
  produce:(refresh:boolean,scope:string)=>Promise<DiagramFile|null>;
  waitMs?:number;
};

export async function persistentDiagram(options:Options):Promise<Asset|null>{
  const {store,owner,log,previous}=options;
  const identity=diagramIdentity(options.question,options.answer);
  if(!identity)return null;
  const key=await digest(identity.key);
  const privateKey=await digest(owner+'|'+identity.key);
  const lease=crypto.randomUUID();
  const end=Date.now()+(options.waitMs??35000);
  let waited=false,invalid=false;
  let publishedKey:string|undefined;
  const held=new Map<string,Asset[]>();
  async function acquire(k:string){
    for(let delay=180;;delay=Math.min(delay*2,1600)){
      const items=await store.claim(k,lease);
      if(items!==null){held.set(k,items);return items}
      if(!waited)log('duplicate_request_prevented',{waiting:true});
      waited=true;
      if(Date.now()>=end)throw Error('diagram_wait_timeout');
      await new Promise(resolve=>setTimeout(resolve,Math.min(delay,Math.max(1,end-Date.now()))));
    }
  }
  async function restore(k:string){
    const items=await acquire(k);
    for(const a of [...items]){
      if(a.topic===identity?.topic&&reusable(a,owner)&&Boolean(a.online)===(k===key)){
        const bytes=await store.read(a.imagePath);
        if(bytes&&await digest(bytes)===a.fingerprint){
          if(a.imagePath===previous?.imagePath||a.fingerprint===previous?.fingerprint||
             (a.online&&a.online.sourceUrl===previous?.online?.sourceUrl))continue;
          log('diagram_cache_hit',{type:a.diagramType});
          log('diagram_storage_reused',{stored:true});
          log('external_api_calls_avoided',{requests:1});
          return a;
        }
      }
      invalid=true;
      items.splice(items.indexOf(a),1);
      log('diagram_cache_invalidated',{reason:'expired_ineligible_or_missing'});
    }
    return null;
  }
  let available=true;
  try{
    try{
      const cached=await restore(key)??await restore(privateKey);
      if(cached)return cached;
    }catch(e){
      if(e instanceof Error&&e.message==='diagram_wait_timeout')throw e;
      // During rollout a missing migration must not break private persistence.
      available=false;
    }
    log('diagram_cache_miss',{available});
    const file=await options.produce(invalid,privateKey);
    if(!file)return null;
    const fingerprint=await digest(file.bytes);
    if(previous?.fingerprint===fingerprint||previous?.imagePath?.endsWith('/'+fingerprint+'.png')||
       (file.meta&&file.meta.sourceUrl===previous?.online?.sourceUrl))return null;
    const extension=file.mime==='image/jpeg'?'jpg':file.mime.split('/')[1];
    const isPublic=available&&file.verified&&file.meta?.validation==='vision';
    const prefix=isPublic?'shared-diagrams/':owner+'/visuals/'+(file.meta?'educational/':'generated/');
    const path=prefix+fingerprint+'.'+extension;
    const now=Date.now();
    const asset:Asset={imagePath:path,fingerprint,online:file.meta,topic:identity.topic,
      diagramType:file.meta?'online':'generated',verification:file.verified?'vision':'metadata',
      language:'en',createdAt:new Date(now).toISOString(),version:visualVersion,expiresAt:now+30*86400000};
    if(isPublic&&!reusable(asset,owner))throw Error('ineligible_shared_image');
    const created=await store.put(path,file);
    if(!created)log('diagram_storage_reused',{stored:true});
    const list=held.get(isPublic?key:privateKey);
    if(available&&list&&reusable(asset,owner)){
      publishedKey=isPublic?key:privateKey;
      list.unshift(asset);
      list.splice(4);
    }
    return asset;
  }finally{
    for(const [k,items] of [...held].reverse()){
      try{
        await store.finish(k,lease,items);
        if(k===publishedKey)
          log('diagram_cache_saved',{type:items[0].diagramType});
      }catch{log('diagram_cache_write_failed',{saved:false})}
    }
  }
}
