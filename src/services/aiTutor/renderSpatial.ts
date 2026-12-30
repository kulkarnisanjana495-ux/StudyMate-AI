import {checkPlot,sceneError,type Scene,type Plot,type ResistorNetwork} from '../../../supabase/functions/_shared/aiTutorSpatial';

const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function image(body:string,width:number,height:number){
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'" font-family="sans-serif" font-size="16" fill="#142e43"><rect width="100%" height="100%" fill="white"/>'+body+'</svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
}

export function renderScene(scene:Scene){
  if(sceneError(scene))throw Error('Invalid SVG');
  const body:string[]=[];
  const callouts:{x:number;y:number;label:string}[]=[];
  for(const s of scene.shapes){
    const {x,y,w,h}=s,cx=x+w/2,cy=y+h/2;
    const style=' fill="'+s.color+'" stroke="#25455a" stroke-width="2"/>';
    if(s.kind==='circle')body.push('<circle cx="'+cx+'" cy="'+cy+'" r="'+w/2+'"'+style);
    else if(s.kind==='ellipse')body.push('<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+w/2+'" ry="'+h/2+'"'+style);
    else if(s.kind==='path'){
      const path=s.points.map(p=>(x+w*p.x/100)+' '+(y+h*p.y/100)).join(' L ');
      body.push('<path d="M '+path+' Z"'+style);
    } else body.push('<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+(s.kind==='roundRect'?Math.min(30,w/4,h/4):0)+'"'+style);
    const parent=scene.shapes.some(t=>t.parent===s.id);
    callouts.push({x:s.kind==='path'?x+w*s.points[0].x/100:cx,y:s.kind==='path'?y+h*s.points[0].y/100:parent?y:cy,label:s.label});
  }
  callouts.sort((a,b)=>a.y-b.y).forEach((p,i)=>{
    const row=16+(i+.5)*568/callouts.length;
    body.push('<path d="M '+p.x+' '+p.y+' L 612 '+row+' H 632" fill="none" stroke="#364e63" stroke-width="1.4"/>',
      '<circle cx="'+p.x+'" cy="'+p.y+'" r="3" fill="#183047"/>',
      '<text x="640" y="'+(row+5)+'">'+escape(p.label)+'</text>');
  });
  return image('<g transform="translate(12 12)">'+body.join('')+'</g>',1040,624);
}

export function renderPlot(p:Plot){
  if(!checkPlot(p))throw Error('Invalid SVG');
  const x=(v:number)=>110+600*(v-p.xMin)/(p.xMax-p.xMin);
  const y=(v:number)=>410-360*(v-p.yMin)/(p.yMax-p.yMin);
  const ticks:string[]=[];
  for(let i=0;i<=5;i++){
    const a=p.xMin+i*(p.xMax-p.xMin)/5,b=p.yMin+i*(p.yMax-p.yMin)/5;
    ticks.push('<path d="M '+x(a)+' 50 V 410 M 110 '+y(b)+' H 710" stroke="#ccd6df"/>',
      '<text x="'+x(a)+'" y="434" text-anchor="middle">'+Number(a.toPrecision(5))+'</text>',
      '<text x="100" y="'+(y(b)+5)+'" text-anchor="end">'+Number(b.toPrecision(5))+'</text>');
  }
  const horizontal=y(Math.max(p.yMin,Math.min(0,p.yMax)));
  const vertical=x(Math.max(p.xMin,Math.min(0,p.xMax)));
  return image(ticks.join('')+'<path d="M 110 '+horizontal+' H 710 M '+vertical+' 50 V 410" stroke="#142e43" stroke-width="2"/>'+
    '<text x="110" y="25">'+escape(p.yLabel)+'</text><text x="410" y="465" text-anchor="middle">'+escape(p.xLabel)+'</text>'+
    '<polyline fill="none" stroke="#1656be" stroke-width="3" points="'+p.points.map(t=>x(t.x)+','+y(t.y)).join(' ')+'"/>',780,490);
}

export function renderCircuit(c:ResistorNetwork){
  const r=c.resistance;
  if(typeof c.parallel!=='boolean'||!Array.isArray(r)||r.length<2||r.length>6||
    ![...r,c.volts].every(v=>Number.isFinite(v)&&v>0&&v<=1e9))throw Error('Invalid circuit');
  const width=200+r.length*190;
  const wire=(d:string)=>'<path d="'+d+'" stroke="#142e43" stroke-width="2.4" fill="none"/>';
  const text=(x:number,y:number,t:string)=>'<text x="'+x+'" y="'+y+'" text-anchor="middle">'+escape(t)+'</text>';
  const resistor='l 6 -10 12 20 12 -20 12 20 12 -20 12 20 6 -10';
  const end=180+(r.length-1)*190;
  let body=wire('M 70 155 V 70 H '+(c.parallel?end:144)+' M 70 175 V 260 H '+(c.parallel?end:end+70)+
    ' M 46 155 H 94 M 57 175 H 83')+text(70,135,'+')+text(70,205,'-')+text(70,36,c.volts+' V');
  r.forEach((v,i)=>{
    const x=180+i*190;
    if(c.parallel){
      body+=wire('M '+x+' 70 V 129 M '+x+' 201 V 260')+
        '<g transform="translate('+x+' 129) rotate(90)">'+wire('M 0 0 '+resistor)+'</g>';
      for(const y of [70,260])body+='<circle r="4" cx="'+x+'" cy="'+y+'"/>';
    }else body+=wire('M '+(x-36)+' 70 '+resistor+' H '+(i===r.length-1?end+70:x+154)+(i===r.length-1?' V 260':''));
    body+=text(x,38,'R'+(i+1)+' = '+v+' \u03a9');
  });
  return image(body,width,306);
}
