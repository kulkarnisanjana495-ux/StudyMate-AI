import {resolve4} from 'node:dns/promises';
import {request} from 'node:https';
import {publicSource} from '../_shared/aiTutorImageSources.ts';

export function publicAddress(ip:string){
  const parts=ip.split('.');
  if(parts.length!==4||parts.some(p=>!/^\d{1,3}$/.test(p)||String(Number(p))!==p||Number(p)>255))return false;
  const [a,b,c]=parts.map(Number);
  return !(a===0||a===10||a===127||a>=224||
    a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||
    a===192&&(b===168||b===0||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113||
    ip==='168.63.129.16');
}

// Pin the numeric address so DNS cannot change between validation and
// connection. TLS SNI and certificate verification use the original name.
// Never forward credentials, cookies, custom headers or follow redirects.
export async function publicImageRequest(input:string,signal:AbortSignal,max:number){
  const url=new URL(publicSource(input));
  const addresses=await Promise.race([resolve4(url.hostname),new Promise<never>((_,reject)=>{
    signal.throwIfAborted();
    signal.addEventListener('abort',()=>reject(Error('dns_timeout')),{once:true});
  })]);
  if(!addresses.length||!addresses.every(publicAddress))throw Error('unsafe_destination');
  signal.throwIfAborted();
  return new Promise<Response>((resolve,reject)=>{
    const req=request({hostname:addresses[0],servername:url.hostname,port:443,agent:false,signal,
      path:url.pathname+url.search,method:'GET',rejectUnauthorized:true,
      headers:{Host:url.hostname,'User-Agent':'StudyMateAI/1.0 (educational diagrams)','Accept-Encoding':'identity'}},res=>{
      const status=res.statusCode||502;
      if(status!==200||Number(res.headers['content-length'])>max||
        (res.headers['content-encoding']||'identity')!=='identity'){
        res.destroy();
        resolve(new Response(null,{status:status===200?413:status}));
        return;
      }
      const chunks:Uint8Array[]=[];
      let length=0;
      res.on('error',reject);
      res.on('aborted',()=>reject(Error('aborted')));
      res.on('data',(chunk:Uint8Array)=>{
        length+=chunk.length;
        if(length>max){reject(Error('size_limit'));res.destroy();return}
        chunks.push(chunk);
      });
      res.on('end',()=>{
        const body=new Uint8Array(length);
        let offset=0;
        for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length}
        resolve(new Response(body,{headers:{'content-type':res.headers['content-type']||'',link:String(res.headers.link||'')}}));
      });
    });
    req.on('error',reject);
    req.end();
  });
}
