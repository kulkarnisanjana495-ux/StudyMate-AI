import {publicSource,trustedSource} from '../_shared/aiTutorImageSources.ts';

export const googleEndpoint='https://serpapi.com/search';
const media=['upload.wikimedia.org','thumb.wikimedia.org'];
type Hit={original:string;thumbnail:string;title:string;source:string;link:string;license:string;file:string;width:number;height:number};
function text(value:unknown){
  return typeof value==='string'?value.trim().slice(0,350):'';
}

// Discovery only. Never use the search index's license or preview as permission to embed.
export function googleHits(results:unknown):Hit[]{
  const hits:Hit[]=[];
  if(!Array.isArray(results))return hits;
  for(const item of results){
    if(!item||typeof item!=='object')continue;
    const original=publicSource(item.original);
    const link=publicSource(item.link);
    if(!original||!link)continue;
    const url=new URL(original);
    const title=text(item.title),source=text(item.source)||new URL(link).hostname;
    const thumbnail=publicSource(item.thumbnail);
    const license=text(item.license||item.license_info?.license||item.license_details?.name);
    if(!title||/stock photo|watermark|clipart|unlabelled|unlabeled/i.test(title))continue;
    let file='';
    if(media.includes(url.hostname)){
      const match=url.pathname.match(/^\/wikipedia\/commons\/(?:thumb\/)?[a-f0-9]\/[a-f0-9]{2}\/([^/]+)/i);
      if(!match)continue;
      try{file=decodeURIComponent(match[1])}catch{continue}
      if(!/^[^|\/\\?#\x00-\x1f]{1,250}\.(?:png|svg|webp|jpe?g)$/i.test(file))continue;
    }
    hits.push({original,thumbnail,title,source,link,license,file,width:Number(item.original_width)||0,height:Number(item.original_height)||0});
  }
  return hits;
}

function fields(value:unknown):Record<string,unknown>{
  return value && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:{};
}

// Only a file-specific ImageObject published by the original educational site
// can authorize a non-Commons image. A page-wide Creative Commons footer cannot.
export function openTextbookCredit(html:string,hit:Hit){
  for(const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    let data;
    try{data=JSON.parse(match[1])}catch{continue}
    const list=Array.isArray(data)?data:Array.isArray(data?.['@graph'])?data['@graph']:[data];
    for(const value of list.flatMap((entry:unknown)=>[entry,...[fields(entry).image].flat()])){
      const node=fields(value);
      if(node?.['@type']!=='ImageObject')continue;
      const asset=node.contentUrl||node.url;
      if(typeof asset!=='string')continue;
      try{if(publicSource(new URL(asset,hit.link).href)!==hit.original)continue}catch{continue}
      // An unrelated site cannot license another publisher's asset.
      const publisher=new URL(hit.link).hostname.replace(/^www\./,'');
      const host=new URL(hit.original).hostname;
      const requireAssetLicense=host!==publisher&&!host.endsWith('.'+publisher);
      const licenseUrl=trustedSource(node.license,['creativecommons.org']);
      const terms=licenseUrl.match(/^https:\/\/creativecommons\.org\/(?:licenses\/(by|by-sa)\/(1\.0|2\.0|2\.5|3\.0|4\.0)|publicdomain\/(zero|mark)\/1\.0)\/?$/);
      const author=text(fields(node.creator).name||fields(node.author).name||node.creator||node.creditText);
      const width=Number(fields(node.width).value??node.width)||hit.width,height=Number(fields(node.height).value??node.height)||hit.height;
      if(!terms||!author||!Number.isFinite(width)||!Number.isFinite(height))continue;
      const license=terms[1]?'CC '+terms[1].toUpperCase()+' '+terms[2]:terms[3]==='zero'?'CC0':'Public domain';
      return {title:text(node.name||node.caption)||hit.title,description:text(node.description||node.caption),
        sourceUrl:hit.link,originalUrl:hit.original,thumbnailUrl:hit.original,author,attribution:text(node.creditText)||author,
        width,height,license,licenseUrl,requireAssetLicense,mime:'unknown'};
    }
  }
  return null;
}
