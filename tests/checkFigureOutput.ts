// Reproduce the former fixed-padding result and the new full-page component crop.
import {createCanvas,loadImage} from '@napi-rs/canvas';
import {mkdirSync,writeFileSync} from 'node:fs';
import {makeDiagramFixturePdf} from './fixtures/pdfFixtures';
import {renderPdfPages,verifiedCrop} from '../server/pdfLearning/pdfProcessing';
import {pixelBox,type FigurePage} from '../server/pdfLearning/figureRegions';

const pdf=makeDiagramFixturePdf({custom:[{width:400,height:280,stream:[
 'BT /F1 11 Tf 35 248 Td 15 TL (An earlier section describes the timing of the input signal.) Tj T* (The next example follows the data from input to output.) Tj T* (Two modules exchange information through a shared bus.) Tj ET',
 '1.3 w 58 46 90 54 re S 244 46 90 54 re S 148 73 m 244 73 l S 236 67 m 244 73 l 236 79 l S',
 '289 100 m 289 141 l 102 141 l 102 100 l S 96 110 m 102 100 l 108 110 l S',
 'BT /F1 11 Tf 82 69 Td (Input) Tj ET BT /F1 11 Tf 270 69 Td (Output) Tj ET',
 'BT /F1 10 Tf 178 150 Td (Feedback) Tj ET BT /F1 10 Tf 126 19 Td (Fig. 4.2 Feedback system) Tj ET'
].join('\n')}]});
const map=new Map<number,FigurePage>();
const [page]=await renderPdfPages(pdf,[1],1,undefined,map);
const original=await loadImage(Buffer.from(page.image_data,'base64'));
const detected=map.get(1)!.regions[0];
const path='docs/pdf-figures';
mkdirSync(path,{recursive:true});
for(const [name,box] of [['source','0,0,1000,1000'],['before',verifiedCrop('142,450,840,790',undefined,false)!],['after',detected.box]]){
  const {l,t,r,b}=pixelBox(box,original.width,original.height);
  const canvas=createCanvas(r-l,b-t);
  canvas.getContext('2d').drawImage(original,-l,-t);
  writeFileSync(path+'/'+name+'.png',canvas.toBuffer('image/png'));
  console.log(name,box);
}
