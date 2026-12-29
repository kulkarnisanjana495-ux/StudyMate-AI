import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {renderPdfPages} from '../server/pdfLearning/pdfProcessing';
import {chooseFigures,pixelBox,type FigurePage} from '../server/pdfLearning/figureRegions';
import {figure,headerPdf,line,positionPdf,caption,prose} from './fixtures/positionFigures';
import {makeDiagramFixturePdf} from './fixtures/pdfFixtures';
import {mkdirSync,writeFileSync} from 'node:fs';

async function scan(pdf:Uint8Array,count:number){
  const pages=new Map<number,FigurePage>();
  await renderPdfPages(pdf,Array.from({length:count},(_,i)=>i+1),12,undefined,pages);
  return pages;
}
async function crop(data:Uint8Array,page:number,box:string,name:string){
  const task=getDocument({data:data.slice(),useSystemFonts:true,disableFontFace:true});
  try{
    const pdf=await task.promise;
    const source=await pdf.getPage(page);
    const viewport=source.getViewport({scale:2});
    const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
    const ctx=canvas.getContext('2d');
    await source.render({canvas,canvasContext:ctx,viewport} as unknown as Parameters<typeof source.render>[0]).promise;
    const {l,t,r,b}=pixelBox(box,canvas.width,canvas.height);
    const out=createCanvas(r-l,b-t);
    const image=ctx.getImageData(l,t,r-l,b-t);
    out.getContext('2d').putImageData(image,0,0);
    if(process.env.WRITE_POSITION_EXAMPLES){
      mkdirSync('docs/pdf-figures',{recursive:true});
      writeFileSync('docs/pdf-figures/'+process.env.WRITE_POSITION_EXAMPLES+'-'+name+'.png',out.toBuffer('image/png'));
    }
    // Compare all nonwhite pixels in drawing-local coordinates, including antialiasing.
    const ink:number[]=[];
    const origin=[0,480,960][page-1];
    for(let y=t;y<b;y++)for(let x=l;x<r;x++){
      const value=image.data[4*((y-t)*(r-l)+x-l)];
      if(value<245)ink.push(((y-origin)*canvas.width+x)*256+value);
    }
    return ink;
  }finally{await task.destroy()}
}
test('same image content at exact top, middle and bottom, including numeric external label',async()=>{
  const pages=await scan(positionPdf,3);
  const images=await Promise.all(['top','middle','bottom'].map((name,i)=>crop(positionPdf,i+1,pages.get(i+1)!.regions[0].box,name)));
  assert.equal(pages.get(1)!.regions[0].box.split(',')[1],'0');
  assert.equal(pages.get(3)!.regions[0].box.split(',')[3],'1000');
  for(const pixels of images){
    assert.ok(pixels.some(v=>Math.floor(v/256)%800>699),'numeric label missing');
    assert.ok(pixels.some(v=>Math.floor(v/256/800)===0),'top stroke missing');
    assert.ok(pixels.some(v=>Math.floor(v/256/800)===239),'bottom stroke missing');
    assert.equal(pixels.length,images[1].length);
    assert.ok(pixels.every((v,i)=>v===images[1][i]));
  }
});
test('repeated running header cannot steal the caption below the first diagram',async()=>{
  const pages=await scan(headerPdf,3);
  const r=pages.get(2)!.regions[0];
  await crop(headerPdf,2,r.box,'header');
  assert.equal(r.caption,caption);
  const box=pixelBox(r.box,400,600);
  assert.ok(box.t>17&&box.t<=29&&box.b>=175&&box.b<193);
  assert.equal(chooseFigures(pages,'Draw Figure 4.2',new Map()).get(2)?.figure,'4.2');
});
test('captionless first diagram on the page following the topic',async()=>{
  const pages=await scan(positionPdf,1);
  const result=chooseFigures(new Map([[16,pages.get(1)!]]),'Draw the three schema architecture',new Map([[15,'Three schema architecture'],[16,'']]));
  assert.equal(result.get(16)?.box,pages.get(1)!.regions[0].box);
});

test('two columns at opposite upper corners before prose',async()=>{
  const stream=figure(0,480)+figure(400,480).replace('310 100 Td','280 100 Td')+
    line(45,455,'Figure 2 Input')+line(450,455,'Figure 3 Output')+line(2,410,prose);
  const pages=await scan(makeDiagramFixturePdf({custom:[{width:700,height:600,stream}]}),1);
  for(const n of [2,3]){
    const box=pixelBox(chooseFigures(pages,'Draw Figure '+n,new Map()).get(1)!.box!,700,600);
    assert.equal(box.t,0);
    assert.ok(n===2?box.l===0&&box.r<350:box.r===700&&box.l>350);
    assert.ok(box.b<180);
  }
});
test('embedded raster at the top and faint vector on the retry',async()=>{
  const c=createCanvas(400,600),ctx=c.getContext('2d');
  ctx.fillStyle='navy';ctx.fillRect(0,0,400,600);
  const pages=await scan(makeDiagramFixturePdf({custom:[
    {width:400,height:600,jpeg:c.toBuffer('image/jpeg',90),stream:'q 200 0 0 110 80 490 cm /Im1 Do Q'},
    {width:400,height:600,stream:'0.9 G 2 w 81 491 198 108 re S'}
  ]}),2);
  for(const page of pages.values()){
    const box=pixelBox(page.regions[0].box,400,600);
    assert.ok(box.t===0&&box.l<=80&&box.r>=280&&box.b>=110);
  }
});

test('unverified boundaries retain a labelled page preview only for a matching figure',()=>{
  const pages=new Map([[5,{regions:[]}]]);
  const context=new Map([[5,caption]]);
  assert.equal(chooseFigures(pages,'Draw Figure 4.2',context).get(5)?.box,null);
  assert.equal(chooseFigures(pages,'Draw Figure 4.3',context).size,0);
});
