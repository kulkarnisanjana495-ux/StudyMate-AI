// All rectangles use the displayed PDF.js viewport, top-left origin, exclusive right/bottom.
type Rect={l:number;t:number;r:number;b:number};
export type Line=Rect & {text:string;repeated?:boolean};
export const extractionVersion=3;
export type Region={box:string;caption:string;figure:string;labels:string;method:'page-components'|'scan-components'};
export type FigurePage={regions:Region[];printed?:string};
export type Diagram={version:number;box:string|null;figure:string;caption?:string;method:string;relevance:string};
const caption=/^(?:fig(?:ure)?\.?\s*\d|diagram\b|(?:block\s+)?architecture\b|block\s*diagram\b|flow\s*chart\b|graph\b)/i;
const number=/\bfig(?:ure)?\.?\s*(\d+(?:[.-]\d+)*(?:[a-z]|\([a-z]\))?)/i;
const union=(a:Rect,b:Rect)=>({l:Math.min(a.l,b.l),t:Math.min(a.t,b.t),r:Math.max(a.r,b.r),b:Math.max(a.b,b.b)});
const dx=(a:Rect,b:Rect)=>Math.max(a.l-b.r,b.l-a.r,0);
const dy=(a:Rect,b:Rect)=>Math.max(a.t-b.b,b.t-a.b,0);
const area=(a:Rect)=>(a.r-a.l)*(a.b-a.t);
function intersection(a:Rect,b:Rect){
  return Math.max(0,Math.min(a.r,b.r)-Math.max(a.l,b.l))*Math.max(0,Math.min(a.b,b.b)-Math.max(a.t,b.t));
}
export function pixelBox(box:string,w:number,h:number){
  const [l,t,r,b]=box.split(',').map(Number);
  return {l:Math.floor(l*w/1000),t:Math.floor(t*h/1000),r:Math.ceil(r*w/1000),b:Math.ceil(b*h/1000)};
}
export function analyzeFigurePage(pixels:Uint8ClampedArray,w:number,h:number,lines:Line[],retry=false):FigurePage{
  const unit=Math.min(w,h);
  const mask=new Uint8Array(w*h);
  for(let i=0;i<mask.length;i++){
    const k=i*4;
    mask[i]=Number(pixels[k+3]>50 && Math.min(pixels[k],pixels[k+1],pixels[k+2])<(retry?245:211));
  }
  // Mask selectable glyphs only while locating graphic components. The output uses the untouched page.
  for(const a of lines){
    for(let y=Math.max(0,Math.floor(a.t));y<Math.min(h,a.b);y++)
      mask.fill(0,y*w+Math.max(0,Math.min(w,Math.floor(a.l))),y*w+Math.max(0,Math.min(w,Math.ceil(a.r))));
  }
  const stack=new Int32Array(w*h);
  const parts:Rect[]=[];
  for(let start=0;start<mask.length;start++){
    if(!mask[start])continue;
    let l=w,t=h,r=0,b=0,len=1,count=0;
    mask[start]=0;stack[0]=start;
    while(len){
      const i=stack[--len],x=i%w,y=Math.floor(i/w);
      l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x+1);b=Math.max(b,y+1);count++;
      for(let yy=Math.max(0,y-1);yy<=Math.min(h-1,y+1);yy++)
        for(let xx=Math.max(0,x-1);xx<=Math.min(w-1,x+1);xx++){
          const j=yy*w+xx;
          if(mask[j]){mask[j]=0;stack[len++]=j}
        }
    }
    if(count>=3)parts.push({l,t,r,b});
  }
  const distance=(a:Rect,b:Rect)=>Math.hypot(dx(a,b),dy(a,b));
  const main=parts.filter(a=>Math.max(a.r-a.l,a.b-a.t)>=unit*(retry ? .045 : .065)
    && !(a.b-a.t<unit*.004 && a.r-a.l>unit*.65 && lines.some(c=>c.repeated&&distance(c,a)<unit*.025)));
  const caps=lines.filter(a=>!a.repeated&&caption.test(a.text)&&a.text.length<=150);
  const printed=lines.find(a=>/^(?:page\s*)?(?:\d{1,5}|[ivxlcdm]{1,8})$/i.test(a.text)
    && !main.some(p=>intersection(p,a)>0)
    && (a.repeated || /^page\s+/i.test(a.text) || (!main.some(p=>distance(p,a)<unit*.05)
      && (lines.every(b=>b.t>=a.t)||lines.every(b=>b.b<=a.b)))));
  const result:FigurePage={regions:[],printed:printed?.text.replace(/^page\s*/i,'')};
  // Pathological halftones or dense tables need visual inspection instead.
  if(main.length>250 || parts.length>18000)return result;
  const groups:Rect[]=[];
  for(const part of main){
    let a={...part};
    for(let i=0;i<groups.length;){
      const g=groups[i];
      const separate=caps.some(c=>c.t>=Math.min(a.b,g.b) && c.b<=Math.max(a.t,g.t) && dx(c,union(a,g))===0);
      if(!separate && dx(a,g)<=unit*.042 && dy(a,g)<=unit*.042){
        a=union(a,g);groups.splice(i,1);i=0;
      }else i++;
    }
    groups.push(a);
  }
  // A connector may be a separate path with whitespace at both ends.
  // Keep the original connector geometry through the entire grouping pass so
  // joining one endpoint cannot hide the other inside a larger rectangle.
  const connectors=main.filter(p=>Math.max(p.r-p.l,p.b-p.t)>unit*.12);
  for(const path of connectors){
    const horizontal=path.r-path.l>3*(path.b-path.t);
    const vertical=path.b-path.t>3*(path.r-path.l);
    const branched=!horizontal&&!vertical && path.b-path.t>unit*.25 && path.r-path.l>unit*.25;
    if(!horizontal&&!vertical&&!branched)continue;
    const gap=Math.min(unit*.12,Math.max(path.r-path.l,path.b-path.t)*.25);
    const root=groups.find(g=>intersection(path,g)===area(path));
    if(!root)continue;
    const aligned=groups.filter(g=>g!==root && (
      (horizontal && dy(path,g)===0 && dx(path,g)<=gap) ||
      ((vertical||branched) && dx(path,g)===0 && dy(path,g)<=gap)
    ) && !lines.some(c=>(caps.includes(c)||c.text.length>50) &&
      (c.t>=Math.min(path.b,g.b) && c.b<=Math.max(path.t,g.t) && dx(c,union(path,g))===0 ||
       c.l>=Math.min(path.r,g.r) && c.r<=Math.max(path.l,g.l) && dy(c,union(path,g))===0)));
    if(branched && aligned.length<2)continue;
    for(const node of aligned){
      Object.assign(root,union(root,node));
      groups.splice(groups.indexOf(node),1);
    }
  }
  // One centered caption can bind aligned panels even without a vector path.
  for(const c of caps.filter(c=>number.test(c.text))){
    const panels=groups.filter(g=>g.b<=c.t && c.t-g.b<unit*.17 && g.r-g.l>unit*.09 && g.b-g.t>unit*.048)
      .sort((a,b)=>a.l-b.l);
    if(panels.length<2 || panels.length>6)continue;
    const row=panels.reduce(union);
    const center=(c.l+c.r)/2;
    if(Math.abs(center-(row.l+row.r)/2)>(row.r-row.l)*.16 ||
       panels.some((g,i)=>Math.abs(g.t-row.t)>unit*.025 || Math.abs(g.b-row.b)>unit*.025 ||
        i>0 && dx(panels[i-1],g)>unit*.18) ||
       caps.some(other=>other!==c && dx(other,row)===0 && dy(other,row)<unit*.17))continue;
    for(const g of panels)groups.splice(groups.indexOf(g),1);
    groups.push(row);
  }
  const figures=groups.filter(a=>a.r-a.l>unit*.09 && a.b-a.t>unit*.048);
  for(const core of figures){
    const nearest=(p:Rect)=>!figures.some(other=>other!==core && distance(other,p)<distance(core,p));
    let bounds=core;
    const labels:string[]=[];
    const title=caps.filter(c=>nearest(c)&&distance(c,core)<unit*.19)
      .sort((a,b)=>Number(number.test(b.text))-Number(number.test(a.text))||distance(core,a)-distance(core,b))[0];
    if(title)bounds=union(bounds,title);
    for(const line of lines){
      if(line===printed || !nearest(line) || caps.includes(line))continue;
      const inside=intersection(core,line)>0;
      if(!inside && (line.repeated || (title && (line.b<=title.t && title.b<=core.t || line.t>=title.b && title.t>=core.b)) || line.text.length>40 || line.text.split(/\s+/).length>5 || /[.!?]$/.test(line.text)))continue;
      if(inside || distance(line,core)<unit*.055 || (/^(legend|key)\b/i.test(line.text) && distance(line,core)<unit*.13)){
        bounds=union(bounds,line);
        labels.push(line.text);
      }
    }
    // Recover disconnected arrow tips and scanned label glyphs. Avoid swallowing long rows of prose.
    const nearby=parts.filter(p=>!main.includes(p)&&nearest(p)&&distance(core,p)<unit*.035);
    if(nearby.length>800)continue;
    for(const p of nearby){
      if(!lines.length && dy(p,core)>0 && p.r-p.l<unit*.025){
        const peers=nearby.filter(q=>q.t<p.b&&q.b>p.t);
        if(peers.length>45)continue;
      }
      bounds=union(bounds,p);
    }
    if(figures.some(other=>other!==core && intersection(bounds,other)>area(other)*.1))continue;
    if(lines.some(a=>a.text.length>65 && !caps.includes(a) && intersection(a,bounds)>area(a)*.35))continue;
    const pad=Math.max(2,Math.min(unit*.012,Math.sqrt(area(core))*.035));
    // Check the tentative crop against the full page, including disconnected ink.
    const padded=()=>({l:bounds.l-pad,t:bounds.t-pad,r:bounds.r+pad,b:bounds.b+pad});
    const first=padded();
    for(const p of parts)if(intersection(first,p)>0 && nearest(p) && !main.includes(p)
      && distance(bounds,p)<=pad)bounds=union(bounds,p);
    const final=padded();
    if(figures.some(other=>other!==core && intersection(final,other)>0))continue;
    if(lines.some(p=>intersection(final,p)>0 && intersection(final,p)<area(p) && !p.repeated && p!==printed))continue;
    if(parts.some(p=>intersection(final,p)>0 && intersection(final,p)<area(p)))continue;
    const box=[Math.floor((bounds.l-pad)*1000/w),Math.floor((bounds.t-pad)*1000/h),
      Math.ceil((bounds.r+pad)*1000/w),Math.ceil((bounds.b+pad)*1000/h)]
      .map(v=>Math.max(0,Math.min(1000,v))).join(',');
    result.regions.push({box,caption:title?.text||'',figure:title?.text.match(number)?.[1]||'',
      labels:labels.join(' '),method:lines.length?'page-components':'scan-components'});
  }
  if(!result.regions.length && !retry)return analyzeFigurePage(pixels,w,h,lines,true);
  return result;
}

function terms(query:string){
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)||[])]
    .filter(s=>! /^(?:the|and|for|draw|diagram|figure|fig|with|neat|suitable|explain|show|give|its|this|that|from|textbook|pdf|how|what|given|marks|please|original|describe|using|provide)$/.test(s));
}
function score(query:string,text:string){
  return terms(query).filter(t=>text.toLowerCase().includes(t)).length;
}
export function captionBoost(query:string,text:string){
  const requested=query.match(number)?.[1];
  return Math.max(0,...text.split('\n').filter(l=>caption.test(l.trim())).map(l=>
    requested && l.match(number)?.[1]===requested?1000:score(query,l)*20));
}
export function chooseFigures(pages:Map<number,FigurePage>,query:string,context:Map<number,string>,
  hints:Array<{page:number;box?:string;figure?:string}>=[]){
  const found=new Map<number,Diagram>();
  const requested=query.match(number)?.[1];
  const specified=Number(query.match(/\b(?:pdf\s+)?page\s+(\d+)\b/i)?.[1]);
  const ranked=[...pages].flatMap(([page,layout])=>layout.regions.map(region=>{
    const hint=hints.find(h=>h.page===page);
    const exact=!!requested && region.figure===requested;
    const labelScore=score(query,region.caption+' '+region.labels);
    const pageScore=score(query,context.get(page)||'');
    const mismatch=(requested && region.figure && !exact) || (specified && pages.has(specified) && specified!==page);
    const prediction=hint?.box && pixelBox(hint.box,1000,1000);
    const rect=pixelBox(region.box,1000,1000);
    const overlap=prediction?intersection(prediction,rect)/Math.max(1,Math.min(area(prediction),area(rect))):0;
    const confirmed=hint && (hint.figure && region.figure===hint.figure || overlap>.2 || layout.regions.length===1 && !hint.box);
    const topical=labelScore>0 && (terms(query).length<=2 || labelScore>=2 || pageScore>=2);
    const unique=layout.regions.length===1 && (specified===page && !requested && terms(query).every(t=>['page','from','uploaded'].includes(t))
      || !region.caption && !requested && pageScore>=Math.max(1,Math.ceil(terms(query).length*.6)));
    const adjacent=!requested && !specified && !region.caption && layout.regions.length===1 &&
      terms(query).length>=2 && (context.get(page)||'').trim().length<250 &&
      Math.max(score(query,(context.get(page-1)||'').slice(-1000)),score(query,(context.get(page+1)||'').slice(0,1000)))>=Math.ceil(terms(query).length*.75);
    const value=mismatch?0:(exact?1000:0)+(confirmed?100:0)+(topical?labelScore*10:0)+(unique?1:adjacent ? .5 : 0)+overlap;
    return {page,region,value:exact||confirmed||topical||unique||adjacent?value:0,reason:exact?'figure-number':confirmed?'visual-match':topical?'caption-or-label':unique?'page-topic':'adjacent-topic'};
  })).filter(r=>r.value>0).sort((a,b)=>b.value-a.value);
  const best=ranked[0];
  for(const r of ranked){
    if(r.reason==='adjacent-topic' && ranked.filter(x=>x.reason===r.reason).length>1)continue;
    if(found.has(r.page))continue;
    const continued=best && Math.abs(best.page-r.page)===1 && best.region.figure && best.region.figure===r.region.figure && /continu/i.test(best.region.caption+r.region.caption);
    if(r!==best && !continued && !hints.some(h=>h.page===r.page && r.reason==='visual-match'))continue;
    const {box,caption,figure,method}=r.region;
    found.set(r.page,{version:extractionVersion,box,caption,figure,method,relevance:r.reason});
  }
  for(const hint of hints)if(!found.has(hint.page) && pages.has(hint.page) && (!specified || specified===hint.page) && (!requested||requested===hint.figure))
    found.set(hint.page,{version:extractionVersion,box:null,figure:hint.figure||'',method:'page-preview',relevance:'visual-match'});
  // A unique matching numbered caption can establish a page even when its
  // boundaries cannot be verified. Never promote the entire page to a crop.
  if(!found.size){
    const candidates=[...pages.keys()].filter(page=>!specified||page===specified).flatMap(page=>
      (context.get(page)||'').split('\n').map(line=>line.trim()).flatMap(line=>{
        const figure=line.match(/^fig(?:ure)?\.?\s*(\d+(?:[.-]\d+)*(?:[a-z]|\([a-z]\))?)/i)?.[1];
        if(!figure || (requested?figure!==requested:score(query,line)<Math.max(2,terms(query).length)))return [];
        return [{page,figure}];
      }));
    if(candidates.length===1){
      const {page,figure}=candidates[0];
      found.set(page,{version:extractionVersion,box:null,figure,method:'page-preview',relevance:'caption'});
    }
  }
  return new Map([...found].sort(([a],[b])=>a-b));
}
