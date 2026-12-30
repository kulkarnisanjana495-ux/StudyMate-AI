import {makeDiagramFixturePdf} from './pdfFixtures';
export const line=(x:number,y:number,s:string)=>' BT /F1 10 Tf '+x+' '+y+' Td ('+s+') Tj ET ';
export const header=line(24,584,'Architecture course notes');
export const caption='Figure 4.2 Three schema architecture';
export const prose='The next section describes a different topic and should stay outside the figure.';
export function figure(x:number,y:number){
  // A single 300 x 120 drawing with independent paths and an external numeric label.
  return ' q 1 0 0 1 '+x+' '+y+' cm 2 w 1 1 90 54 re S 209 1 90 54 re S '+
    '91 28 m 209 28 l S 199 21 m 209 28 l 199 35 l S '+
    '255 55 m 255 119 l 45 119 l 45 55 l S 38 65 m 45 55 l 52 65 l S '+
    line(25,24,'Input')+line(235,24,'Output')+line(120,92,'Feedback')+line(310,100,'7')+' Q ';
}
export const positionPdf=makeDiagramFixturePdf({custom:[480,240,0].map(y=>({width:400,height:600,stream:figure(40,y)}))});
export const headerPdf=makeDiagramFixturePdf({custom:[
  {stream:header+line(20,220,'Three schema architecture')},
  {stream:header+figure(40,451)+line(70,425,caption)+line(15,395,prose)},
  {stream:header+line(20,380,'Further examples')}
].map(p=>({...p,width:400,height:600}))});
