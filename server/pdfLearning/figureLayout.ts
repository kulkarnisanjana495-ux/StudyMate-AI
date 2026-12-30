import type {PDFDocumentProxy, PDFPageProxy} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type {Line} from './figureRegions';

// PDF.js already applies the CropBox offset, rotation, user unit and y inversion.
// Project the four corners once, rather than treating the text baseline as a top edge.
export async function projectedLines(page:PDFPageProxy, viewport:ReturnType<PDFPageProxy['getViewport']>):Promise<Line[]>{
  const items=(await page.getTextContent()).items;
  const lines:Line[]=[];
  for(const item of items){
    if(!('str' in item)||!item.str.trim())continue;
    const [a,b,c,d,x,y]=item.transform;
    const advance=item.width/Math.max(.0001,Math.hypot(a,b));
    const corners=[0,advance].flatMap(u=>[-.28,1].map(v=>
      viewport.convertToViewportPoint(x+a*u+c*v,y+b*u+d*v)));
    const xs=corners.map(([px])=>px),ys=corners.map(([,py])=>py);
    const l=Math.max(0,Math.min(...xs)-1),t=Math.max(0,Math.min(...ys)-1);
    const r=Math.min(viewport.width,Math.max(...xs)+1),bottom=Math.min(viewport.height,Math.max(...ys)+1);
    if(l<r && t<bottom)lines.push({text:item.str.trim(),l,t,r,b:bottom});
  }
  return lines;
}

// Compare outer text rows at the same displayed coordinates across distinct pages.
// A repeated word alone is not enough. Captions and diagram labels remain candidates.
export async function readLayouts(pdf:PDFDocumentProxy,numbers:number[]){
  const rows=new Map<number,Line[]>();
  const occurrences=new Map<string,Map<number,Line>>();
  for(const n of new Set(numbers)){
    const page=await pdf.getPage(n);
    const base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:analysisScale(base)});
    const lines=await projectedLines(page,viewport);
    rows.set(n,lines);
    const byY=[...lines].sort((a,b)=>a.t-b.t);
    for(const line of new Set([byY[0],byY.at(-1)])){
      if(!line || /^\s*(?:fig(?:ure)?\.?\s*\d|diagram\s*\d)/i.test(line.text))continue;
      const digits=/^(?:page\s*)?(\d{1,5})$/i.exec(line.text);
      const label=digits?'folio-'+(Number(digits[1])-n):line.text.toLowerCase().replace(/\s+/g,' ');
      if(!digits && (label.length<10 || !label.includes(' ')))continue;
      const key=[label,Math.round(100*line.l/viewport.width),Math.round(100*line.t/viewport.height)].join(':');
      const pages=occurrences.get(key)??new Map<number,Line>();
      pages.set(n,line);
      occurrences.set(key,pages);
    }
    page.cleanup();
  }
  for(const pages of occurrences.values())if(pages.size>=2)
    for(const line of pages.values())line.repeated=true;
  return rows;
}
export function analysisScale(viewport:{width:number;height:number}){
  return Math.min(3,1600/Math.max(viewport.width,viewport.height));
}
