// Request-local credential rotation. The shared provider still controls model
// selection, schema, token budgets and fallback between text providers.
type Trace=(stage:string,fields:Record<string,string|number|boolean>)=>void;
export function visualProviders(read:(name:string)=>string|undefined,trace:Trace,send:typeof fetch=fetch){
  function pool(name:string){
    return [...new Set(['',...Array.from({length:16},(_,i)=>['_'+(i+1),String(i+1),'_'+String(i+1).padStart(2,'0')]).flat()]
      .map(s=>read(name+s)?.trim()).filter((v):v is string=>!!v))];
  }
  const groq=pool('GROQ_API_KEY'),gemini=pool('GEMINI_API_KEY'),image=pool('TUTOR_IMAGE_API_KEY');
  const vision=pool('TUTOR_VISION_API_KEY');
  if(!vision.length)vision.push(...gemini);
  const model=read('TUTOR_IMAGE_MODEL')?.trim()||'gpt-image-2.5-flare';
  const models=[model,read('TUTOR_IMAGE_FALLBACK_MODEL')?.trim()].filter((v):v is string=>!!v&&/^gpt-image-[a-z0-9.-]{1,60}$/.test(v));
  let extra=4;
  const deadline=Date.now()+90000;
  function transport(capability:'text'|'vision'|'image'):typeof fetch{
    return async(input,init={})=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      const isGemini=url.origin==='https://generativelanguage.googleapis.com';
      const keys=capability==='image'&&url.origin==='https://api.openai.com'?image:
        capability==='vision'&&isGemini?vision:capability==='text'&&isGemini?gemini:
        capability==='text'&&url.origin==='https://api.groq.com'?groq:[];
      if(!keys.length)throw Error('unconfigured_provider');
      let current=0;
      for(let i=0;;i++){
        const headers=new Headers(init.headers);
        headers.set(isGemini?'x-goog-api-key':'Authorization',isGemini?keys[0]:'Bearer '+keys[0]);
        let body=init.body;
        if(capability==='image'){
          if(!models[current])throw Error('invalid_image_model');
          body=JSON.stringify({...JSON.parse(String(body)),model:models[current]});
        }
        const remaining=deadline-Date.now();
        if(remaining<=0)throw Error('provider_timeout');
        const limit=AbortSignal.timeout(remaining);
        const signal=init.signal?AbortSignal.any([limit,init.signal]):limit;
        let response:Response|undefined;
        try{response=await send(input,{...init,signal,body,headers,redirect:'error'})}
        catch{if(signal.aborted||capability==='image')throw Error('provider_network_error')}
        const status=response?.status||0;
        const switchModel=capability==='image'&&[400,404].includes(status)&&!!models[current+1];
        const rotate=keys.length>1&&([401,403,429].includes(status)||
          (capability!=='image'&&(!status||status===408||status>=500)));
        const retry=(rotate||switchModel)&&i<2&&extra>0&&!init.signal?.aborted;
        trace('provider_http',{capability,provider:url.hostname,http_status:status,model:capability==='image'?models[current]:url.pathname.match(/models\/([\w.-]+)/)?.[1]||'provider_default',retry});
        if(!retry){
          if(!response)throw Error('provider_network_error');
          return response;
        }
        extra--;
        await response?.body?.cancel().catch(()=>{});
        if(switchModel)current++;
        else keys.push(keys.shift()!);
      }
    };
  }
  return {groq:groq[0],gemini:gemini[0],vision:vision[0],image:image[0],model:models[0],
    textFetch:transport('text'),visionFetch:transport('vision'),imageFetch:transport('image')};
}
