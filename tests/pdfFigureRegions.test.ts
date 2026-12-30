import test from 'node:test';
import assert from 'node:assert/strict';
import {createCanvas} from '@napi-rs/canvas';
import {renderPdfPages} from '../server/pdfLearning/pdfProcessing';
import {captionBoost,chooseFigures,pixelBox,type FigurePage} from '../server/pdfLearning/figureRegions';
import {makeDiagramFixturePdf} from './fixtures/pdfFixtures';
import {resolveTurn} from '../server/pdfLearning/intent';

const text=(x:number,y:number,s:string)=>' BT /F1 10 Tf '+x+' '+y+' Td ('+s+') Tj ET ';
function drawing(y:number){
  return 'q 1 0 0 1 60 '+y+' cm 1.5 w 0 0 80 60 re S 180 0 80 60 re S 80 30 m 180 30 l S 170 24 m 180 30 l 170 36 l S 220 60 m 220 110 l 40 110 l 40 60 l S 34 70 m 40 60 l 46 70 l S Q ';
}
const cap='Fig. 2.3 Queue architecture';
const body='The preceding textbook paragraph should stay outside this figure entirely.';
async function layout(custom:NonNullable<NonNullable<Parameters<typeof makeDiagramFixturePdf>[0]>['custom']>){
  const layouts=new Map<number,FigurePage>();
  const pdf=makeDiagramFixturePdf({custom:custom.map(p=>({width:400,height:600,...p}))});
  await renderPdfPages(pdf,custom.map((_,i)=>i+1),12,undefined,layouts);
  return layouts;
}
for(const [title,y] of [['top',488],['middle',235],['bottom',18],['above footer',42],['below long paragraph',75],['touching lower edge',0]] as const){
  test('full raster bounds including lowest vector stroke: '+title,async()=>{
    const layouts=await layout([{stream:drawing(y)+(y<400?text(16,y+149,body):'')+(title==='above footer'?text(190,8,'42'):'')}]);
    const region=layouts.get(1)!.regions[0];
    assert.ok(region);
    const crop=pixelBox(region.box,400,600);
    assert.ok(crop.l<=60 && crop.r>=320 && crop.t<=600-y-110 && crop.b>=600-y,JSON.stringify(crop));
    assert.ok(crop.t>=600-y-124 && crop.b<=600-y+10);
    if(title==='above footer')assert.equal(layouts.get(1)!.printed,'42');
  });
}
for(const [title,location] of [['above',235],['below',80],['absent',0]] as const){
  test('multiple vector paths, external labels, two arrows, caption '+title,async()=>{
    const map=await layout([{stream:drawing(100)+text(329,125,'Output')+(location?text(70,location,cap):'')+text(25,279,body)}]);
    const region=map.get(1)!.regions[0];
    const box=pixelBox(region.box,400,600);
    assert.ok(box.r>=358 && box.l<=60 && box.b>=500 && box.t<=390 && box.t>332,JSON.stringify(box));
    if(location){
      assert.equal(region.figure,'2.3');assert.ok(box.b>=600-location && box.t<=590-location);
    }
  });
}
test('rotated CropBox origin and nonstandard page dimensions',async()=>{
  const map=await layout([{width:650,height:740,rotation:90,crop:'20 50 500 700',stream:drawing(110)}]);
  const crop=pixelBox(map.get(1)!.regions[0].box,650,480);
  assert.ok(crop.l<=60&&crop.r>=170&&crop.t<=40&&crop.b>=300&&crop.l>45,JSON.stringify(crop));
});
test('embedded JPEG without selectable labels',async()=>{
  const map=await layout([{stream:'q 200 0 0 110 80 3 cm /Im1 Do Q',jpeg:tile()}]);
  const box=pixelBox(map.get(1)!.regions[0].box,400,600);
  assert.ok(box.l<=80&&box.r>=280&&box.t<=487&&box.b>=597);
});
function tile(){
 const c=createCanvas(400,600),ctx=c.getContext('2d');
 ctx.fillStyle='navy';ctx.fillRect(0,0,400,600);return c.toBuffer('image/jpeg',88);
}
test('scanned page discards paragraph above the bottom figure',async()=>{
  const canvas=createCanvas(400,600),ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,400,600);
  ctx.fillStyle='black';ctx.font='12px sans-serif';ctx.fillText(body,5,420);
  ctx.lineWidth=2;ctx.strokeRect(20,460,310,137);
  ctx.beginPath();ctx.moveTo(20,490);ctx.lineTo(330,510);ctx.stroke();
  const map=await layout([{jpeg:canvas.toBuffer('image/jpeg',90),stream:'q 400 0 0 600 0 0 cm /Im1 Do Q'}]);
  const crop=pixelBox(map.get(1)!.regions[0].box,400,600);
  assert.ok(crop.l<=20&&crop.r>=330&&crop.t>430&&crop.t<=460&&crop.b>=597,JSON.stringify(crop));
});
test('topic changes, follow-up, edit and history use the correct one of two figures',async()=>{
  const map=await layout([{stream:drawing(400)+text(80,380,'Figure 1 Stack')+drawing(40)+text(80,20,cap)}]);
  const prior=resolveTurn('Draw its diagram',[{question:'Explain queues'},{question:'Explain Stack'}]);
  const get=(q:string)=>chooseFigures(map,q,new Map()).get(1);
  assert.equal(get(prior!.question)?.figure,'1');
  const edited=get('Show Queue architecture')!;
  assert.equal(edited.figure,'2.3');
  const restored=JSON.parse(JSON.stringify(edited));
  assert.ok(pixelBox(restored.box,400,600).t>420);
  assert.ok(pixelBox(get('Draw Stack')!.box!,400,600).b<250);
  assert.equal(get('Explain thermodynamics'),undefined);
  assert.equal(get('Figure 9.7'),undefined);
});
test('neighbouring page and continued caption retain physical order and both regions',async()=>{
  const map=await layout([{stream:text(20,400,'Queue description')},{stream:drawing(60)+text(60,40,cap)},{stream:drawing(300)+text(60,280,cap+' continued')}]);
  assert.ok(captionBoost('Show figure 2.3',cap)>captionBoost('Show figure 2.3','Figure 1'));
  const result=chooseFigures(map,'Draw queue architecture',new Map());
  assert.deepEqual([...result.keys()],[2,3]);
  assert.ok(pixelBox(result.get(2)!.box!,400,600).b>=560);
  assert.ok(pixelBox(result.get(3)!.box!,400,600).t<=190);
});

test('an inaccurate vision rectangle is expanded to the actual boundary without the paragraph',async()=>{
  const map=await layout([{stream:drawing(0)+text(15,160,body)}]);
  const diagram=chooseFigures(map,'Explain the queue',new Map(),[{page:1,box:'180,830,690,900'}]).get(1);
  const crop=pixelBox(diagram!.box!,400,600);
  assert.ok(crop.t>455 && crop.b===600 && crop.r>=320 && crop.l<=60);
});
test('an unverified region uses a page preview, never a clipped model rectangle',async()=>{
  const map=await layout([{stream:text(30,380,body)}]);
  const result=chooseFigures(map,'Draw queue',new Map(),[{page:1,box:'100,100,300,320'}]);
  assert.equal(result.get(1)?.box,null);
  assert.equal(result.get(1)?.method,'page-preview');
  assert.equal(chooseFigures(map,'Draw queue',new Map()).size,0);
});
test('numbered caption with external labels near the left page boundary',async()=>{
  const map=await layout([{stream:'q 1 0 0 1 -55 0 cm '+drawing(14)+' Q '+text(15,145,'Diagram 2 Queue model')}]);
  const crop=pixelBox(chooseFigures(map,'Draw queue model',new Map()).get(1)!.box!,400,600);
  assert.ok(crop.l===0 && crop.r>=265 && crop.b>=586 && crop.t<=445);
});
test('page hint and neighbouring diagram on a later page',async()=>{
  const map=await layout([{stream:text(20,350,'Queues')},{stream:drawing(19)}]);
  const chosen=chooseFigures(map,'Show diagram on PDF page 2',new Map());
  assert.deepEqual([...chosen.keys()],[2]);
  assert.ok(pixelBox(chosen.get(2)!.box!,400,600).b>=581);
});

test('explicit figure references and architectural follow-ups request original pages',async()=>{
  const {isDiagramRelatedQuestion}=await import('../server/pdfLearning/answerFormat');
  for(const question of ['Show Fig. 2.3','Show its architecture','Give the block diagram','Draw its diagram','Explain with a suitable figure']){
    assert.equal(isDiagramRelatedQuestion(question),true);
  }
  assert.equal(isDiagramRelatedQuestion('Explain the text only'),false);
});
test('preparing an image-only PDF enables visual questions without invented chunks',async()=>{
  const {POST}=await import('../api/pdf-learning/process');
  const id=crypto.randomUUID(),original=globalThis.fetch;
  const pdf=makeDiagramFixturePdf({custom:[{width:400,height:600,jpeg:tile(),stream:'q 400 0 0 600 0 0 cm /Im1 Do Q'}]});
  const env={...process.env};
  process.env.VITE_SUPABASE_URL='https://fixture.invalid';
  process.env.VITE_SUPABASE_ANON_KEY='fixture';
  const actions:string[]=[];
  globalThis.fetch=async(input,init)=>{
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/user'))return Response.json({id});
    if(path.endsWith('claim_pdf_document_processing'))return Response.json([{id}]);
    if(path.includes('/storage/'))return new Response(Buffer.from(pdf));
    if(path.endsWith('pdf_documents')){
      if(init?.method==='PATCH')actions.push(JSON.parse(String(init.body)).processing_status);
      return Response.json({id,file_size:pdf.length,storage_path:'fixture.pdf',content_type:'application/pdf',processing_status:'uploaded'});
    }
    throw Error('Unexpected database operation');
  };
  try{
    const res=await POST(new Request('https://fixture.invalid/process',{method:'POST',headers:{authorization:'Bearer test'},body:JSON.stringify({documentId:id})}));
    const data=await res.json();
    assert.equal(res.status,200);
    assert.equal(data.chunks,0);
    assert.deepEqual(actions,['ready']);
  }finally{
    globalThis.fetch=original;
    for(const key of ['VITE_SUPABASE_URL','VITE_SUPABASE_ANON_KEY']){
      if(env[key])process.env[key]=env[key];else delete process.env[key];
    }
  }
});
