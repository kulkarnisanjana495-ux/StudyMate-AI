import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {writeFileSync} from 'node:fs';
import {makeDiagramFixturePdf} from './fixtures/pdfFixtures';
import {line,prose} from './fixtures/positionFigures';
import {renderShareFigures} from '../server/pdfLearning/shareFigures';
import {renderPdfPages} from '../server/pdfLearning/pdfProcessing';
import {pixelBox,type FigurePage} from '../server/pdfLearning/figureRegions';

const tile=createCanvas(600,800);
const paint=tile.getContext('2d');
paint.fillStyle='navy';paint.fillRect(0,0,600,800);
const jpeg=tile.toBuffer('image/jpeg',95);
const arrow=' 2 w 170 550 m 430 550 l S 415 560 m 430 550 l 415 540 l S ';
const caption=line(180,450,'Figure 9.1 Network architecture');
const stream=line(5,650,prose)+'q 110 0 0 80 20 510 cm /Im1 Do Q '+arrow+
  'q 110 0 0 80 470 510 cm /Im1 Do Q '+line(270,570,'Protocol')+line(480,473,'Legend: receiver')+caption+line(5,405,prose);
const pdf=makeDiagramFixturePdf({custom:[{width:600,height:800,jpeg,stream}]});
test('wide architecture with two separate raster objects, detached arrow and legend',async()=>{
 const pages=new Map<number,FigurePage>();
 await renderPdfPages(pdf,[1],1,undefined,pages);
 const box=pages.get(1)!.regions[0].box;
 const images=await renderShareFigures(pdf,[{id:'turn',document_id:'doc',parent_id:null,source_pages:[{page:1,diagram:{box}}]}]);
 const png=Buffer.from(images['turn:1'],'base64');
 if(process.env.COMPOSITE)writeFileSync('docs/pdf-figures/'+process.env.COMPOSITE+'-composite.png',png);
 const image=await loadImage(png);
 const canvas=createCanvas(image.width,image.height),ctx=canvas.getContext('2d');
 ctx.drawImage(image,0,0);
 const crop=pixelBox(box,1200,1600);
 assert.ok(crop.l<=40&&crop.r>=1160&&crop.t>310&&crop.t<=420&&crop.b>=700&&crop.b<760,box);
 const task=getDocument({data:pdf.slice(),useSystemFonts:true,disableFontFace:true});
 try{
   const source=await (await task.promise).getPage(1);
   const original=createCanvas(1200,1600);
   const canvasContext=original.getContext('2d');
   await source.render({canvas:original,canvasContext,viewport:source.getViewport({scale:2})} as unknown as Parameters<typeof source.render>[0]).promise;
   // Compare the entire known figure, independent of the detector's proposed edges.
   const expected=canvasContext.getImageData(38,418,1124,286).data;
   const actual=ctx.getImageData(38-crop.l,418-crop.t,1124,286).data;
   assert.ok(expected.every((v,i)=>v===actual[i]));
 }finally{await task.destroy()}
 for(const [x,y] of [[30,530],[555,580],[170,550],[429,550],[415,540],[415,560],[270,572],[485,475],[185,452]]){
   const pixels=ctx.getImageData(x*2-crop.l-6,(800-y)*2-crop.t-6,16,16);
   assert.ok(pixels.data.some((v,i)=>i%4===0&&v<180&&pixels.data[i+3]>0),'missing '+[x,y]);
 }
});
test('a single centered caption joins two aligned image panels without a connector',async()=>{
 const bytes=makeDiagramFixturePdf({custom:[{width:600,height:800,jpeg,
   stream:'q 150 0 0 100 100 620 cm /Im1 Do Q q 150 0 0 100 340 620 cm /Im1 Do Q '+line(220,590,'Figure 2 Paired observations')} ]});
 const pages=new Map<number,FigurePage>();
 await renderPdfPages(bytes,[1],1,undefined,pages);
 const regions=pages.get(1)!.regions;
 assert.equal(regions.length,1);
 const box=pixelBox(regions[0].box,600,800);
 assert.ok(box.l<=100&&box.r>=490&&box.t<=80&&box.b>=210);
});
for(const [kind,paths] of [
 ['flowchart','250 690 100 70 re S 300 655 m 300 155 l S 250 50 100 70 re S'],
 ['tree','250 690 100 70 re S 300 655 m 300 405 l 90 405 l 90 155 l S 300 405 m 510 405 l 510 155 l S 40 50 100 70 re S 460 50 100 70 re S']
]){
 test('tall '+kind+' retains detached nodes and long branches',async()=>{
   const pages=new Map<number,FigurePage>();
   const bytes=makeDiagramFixturePdf({custom:[{width:600,height:800,stream:'2 w '+paths}]});
   await renderPdfPages(bytes,[1],1,undefined,pages);
   const regions=pages.get(1)!.regions;
   assert.equal(regions.length,1);
   const box=pixelBox(regions[0].box,600,800);
   assert.ok(box.t<=39&&box.b>=751);
   if(kind==='tree')assert.ok(box.l<40&&box.r>560);
 });
}
