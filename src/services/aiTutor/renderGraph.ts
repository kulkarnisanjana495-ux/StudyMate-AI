import {renderScene,renderPlot,renderCircuit} from './renderSpatial';
import type {SpatialFigure} from '../../../supabase/functions/_shared/aiTutorSpatial';
import {searchTreeLayout,computeDiagramGeometry} from '../../../supabase/functions/_shared/aiTutorDiagram';
export type Figure=SpatialFigure & {mermaid?:string;tree?:boolean};
// Use native SVG when all links can be routed between adjacent grid cells.
function gridSvg(graph:Figure) {
  const layout=computeDiagramGeometry(graph);
  const positions=new Map(layout.nodes.map(n=>[n.id,n]));
  if (new Set(layout.nodes.map(n=>[n.x,n.y].join())).size!==layout.nodes.length) return null;
  // Only fixed drawing primitives and attributes are emitted. Model text is XML text only.
  const escapeXml=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;')
    .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
  const shapes:string[]=[];
  function add(tag:'line'|'path'|'text'|'rect',attrs:Record<string,string|number>,text='') {
    const attrsXml=Object.entries(attrs).map(([k,v])=>k+'="'+escapeXml(String(v))+'"').join(' ');
    shapes.push('<'+tag+' '+attrsXml+'>'+escapeXml(text)+'</'+tag+'>');
  }
  const font={'text-anchor':'middle','font-family':'sans-serif',fill:'#172554'};
  const routes=new Set<string>();
  for(const edge of graph.edges) {
    const a=positions.get(edge.from), b=positions.get(edge.to);
    const key=[edge.from,edge.to].sort().join();
    if(!a || !b || routes.has(key) || edge.label.length>15 ||
      Math.abs(a.gridRow-b.gridRow)+Math.abs(a.gridCol-b.gridCol)!==1)return null;
    routes.add(key);
    const dx=Math.sign(b.x-a.x),dy=Math.sign(b.y-a.y);
    const x1=a.x+a.width*(1+dx)/2,y1=a.y+a.height*(1+dy)/2;
    const x2=b.x+b.width*(1-dx)/2,y2=b.y+b.height*(1-dy)/2;
    add('line',{x1,y1,x2,y2,stroke:'#334155','stroke-width':2});
    add('path',{d:'M '+x2+' '+y2+' l '+(-12*dx+5*dy)+' '+(-12*dy+5*dx)+' l '+(-10*dy)+' '+(-10*dx)+' Z',fill:'#334155'});
    add('text',{...font,x:(x1+x2)/2+(dy?68:0),y:(y1+y2)/2-7,'font-size':13},edge.label);
  }
  for(const n of layout.nodes) {
    if(n.label.length>22)return null;
    add('rect',{x:n.x,y:n.y,width:n.width,height:n.height,rx:10,fill:'#eff6ff',stroke:'#2563eb'});
    add('text',{...font,x:n.x+n.width/2,y:n.y+n.height/2+5,'font-size':15},n.label);
  }
  const {width,height}=layout;
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" viewBox="0 0 '+width+' '+height+'">'+shapes.join('')+'</svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
}

// Render only validated numeric dimensions and a closed set of symbols.
function schematic(symbol:NonNullable<Figure['symbol']>){
  const text=(x:number,y:number,label:string)=>'<text x="'+x+'" y="'+y+'" stroke="none" fill="#172554">'+label+'</text>';
  const path=(d:string)=>'<path d="'+d+'" fill="none"/>';
  let content='';
  switch(symbol.kind){
    case 'circle':{
      const {radius,unit}=symbol;
      if(!Number.isFinite(radius)||radius<=0||radius>1e7||typeof unit!=='string'||!/^[a-z]{0,8}$/i.test(unit))throw Error('Invalid radius');
      content='<circle cx="300" cy="170" r="138" fill="#eff6ff"/><circle cx="300" cy="170" r="4"/>'+
        path('M300 170H438')+text(300,145,'r = '+radius+' '+unit);
      break;
    }
    case 'diode':{
      if(!Number.isFinite(symbol.volts)||symbol.volts<=0||symbol.volts>1e6)throw Error('Invalid voltage');
      content=path('M150 152V92H450V255H150V187 M104 152H196 M125 187H175 M280 65V119 M320 65L280 92L320 119Z')+
        text(95,137,'+')+text(95,205,'-')+text(78,176,symbol.volts+' V')+
        text(250,53,'Cathode')+text(360,53,'Anode')+text(300,305,'Ideal diode in reverse bias');
      break;
    }
    case 'mux':{
      const count=symbol.inputs;
      if(![2,4,8].includes(count))throw Error('Invalid selector');
      const width=Math.log2(count);
      content='<path d="M220 25L380 75V215L220 265Z" fill="#eff6ff"/>'+
        text(300,150,count+' to 1')+text(300,177,'MUX')+path('M380 145H480')+text(500,152,'Y');
      for(let i=0;i<count;i++){
        const y=25+240*(i+1)/(count+1);
        content+=path('M120 '+y+'H220')+text(95,y+6,'D'+i);
      }
      for(let i=0;i<width;i++){
        const x=300+42*((width-1)/2-i);
        content+=path('M'+x+' '+(265-(x-220)*50/160)+'V294')+text(x,317,'S'+i);
      }
      break;
    }
    case 'gate':{
      const {gate,inputs}=symbol;
      if(typeof gate!=='string'||!/^(?:N?AND|X?N?OR|NOT)$/.test(gate)||!Number.isInteger(inputs)||
          inputs>4||inputs<(gate==='NOT'?1:2)||gate==='NOT'&&inputs!==1||gate.startsWith('X')&&inputs!==2)throw Error('Invalid gate');
      const inverted=gate.includes('N');
      const token=gate==='NOT'?'1':gate.includes('AND')?'&amp;':gate.startsWith('X')?'=1':'&#8805;1';
      content='<rect x="210" y="64" width="180" height="210" fill="#eff6ff"/>'+
        text(300,176,token)+text(300,36,gate)+path('M'+(inverted?410:390)+' 169H510')+text(535,176,'Y')+
        (inverted?'<circle cx="400" cy="169" r="10" fill="white"/>':'');
      for(let i=0;i<inputs;i++){
        const y=64+210*(i+1)/(inputs+1);
        content+=path('M90 '+y+'H210')+text(65,y+7,'ABCD'[i]);
      }
      break;
    }
    default:throw Error('Unknown symbol');
  }
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="340" viewBox="0 0 600 340"><rect width="600" height="340" fill="white"/><g stroke="#1e40af" stroke-width="3" text-anchor="middle" font-family="sans-serif" font-size="19">'+content+'</g></svg>');
}

export async function renderGraph(graph: Figure):Promise<string> {
  if(graph.symbol)return schematic(graph.symbol);
  if(graph.triangle){
    const {sides,unit}=graph.triangle;
    if(!Array.isArray(sides)||sides.length!==3||!sides.every(v=>Number.isFinite(v)&&v>0&&v<=1e7)||!/^[a-z]{0,8}$/i.test(unit))throw Error('Invalid triangle');
    const [a,b,c]=sides;
    if(a+b<=c||a+c<=b||b+c<=a)throw Error('Invalid triangle');
    const scale=460/c,x=(a*a+c*c-b*b)/(2*c),height=Math.sqrt(a*a-x*x)*scale;
    if(!Number.isFinite(height)||height<36||height>480||x<0||x>c)throw Error('Invalid triangle layout');
    const y=height+45;
    const title=(x:number,y:number,n:number)=>'<text x="'+x+'" y="'+y+'" text-anchor="middle">'+n+' '+unit+'</text>';
    const shape='<path d="M 90 '+y+' L '+(90+x*scale)+' 45 L 550 '+y+' Z" stroke="#13499a" fill="#eff6ff" stroke-width="2"/>';
    return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="'+(y+52)+'" font-size="16" font-family="sans-serif">'+shape+
      title(320,y+28,c)+title(34+x*scale/2,y-height/2-10,a)+title(376+x*scale/2,y-height/2-10,b)+'</svg>');
  }
  if(graph.stackedLevels){
    if(graph.nodes.length<2||graph.nodes.length>12)throw Error('Invalid hierarchy');
    const rows=graph.nodes.map(({label},i)=>{
      if(!/^[-\p{L}\d][\p{L}\d &/()-]{0,44}$/u.test(label))throw Error('Invalid label');
      const y=i*82+8;
      return (i?'<path d="M 310 '+(y-14)+' v 14" stroke="#2563eb" stroke-width="2"/>':'')+'<rect x="12" y="'+y+'" width="596" height="68" rx="8" fill="#eff6ff" stroke="#2563eb"/>'+
        '<text x="310" y="'+(y+40)+'" font-size="'+Math.min(19,Math.floor(568/label.length))+'" text-anchor="middle">'+label.replaceAll('&','&amp;')+'</text>';
    });
    const h=graph.nodes.length*82+4;
    return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="620" height="'+h+'" viewBox="0 0 620 '+h+'" font-family="sans-serif" font-size="19" fill="#172554">'+rows.join('')+'</svg>');
  }
  if(graph.circuit)return renderCircuit(graph.circuit);
  if(graph.scene)return renderScene(graph.scene);
  if(graph.plot)return renderPlot(graph.plot);
  if(!Array.isArray(graph.nodes)||!Array.isArray(graph.edges)||graph.nodes.length<2||!graph.edges.length||
    graph.edges.some(e=>![e.from,e.to].every(id=>graph.nodes.some(n=>n.id===id))))throw Error('Invalid graph');
  if(graph.tree){
    const points=searchTreeLayout(graph);
    if(!points)throw Error('Invalid graph');
    const values=[...points.values()];
    const lines=graph.edges.map(edge=>{
      const a=points.get(edge.from)!, b=points.get(edge.to)!;
      return '<line x1="'+a.x+'" y1="'+a.y+'" x2="'+b.x+'" y2="'+b.y+'" stroke="#334155" stroke-width="2"/>';
    });
    const keys=values.map(({x,y,key})=>'<ellipse cx="'+x+'" cy="'+y+'" rx="50" ry="26" fill="#eff6ff" stroke="#2563eb"/><text text-anchor="middle" x="'+x+'" y="'+(y+5)+'">'+key+'</text>');
    return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="'+values.length*120+'" height="'+(Math.max(...values.map(p=>p.y))+48)+'">'+lines.join('')+keys.join('')+'</svg>');
  }
  if (!graph.mermaid && !graph.renderer_metadata?.bidirectional_edge_keys?.length && !['architecture','flowchart','process','uml','er_diagram'].includes(graph.diagram_type)) {
    const svg=gridSvg(graph);
    if(svg)return svg;
  }
  try {
    return await renderMermaid(graph);
  }catch(error){
    if(graph.mermaid)return renderGraph({...graph,mermaid:undefined});
    const alternate=gridSvg(graph);
    if(alternate&&!graph.renderer_metadata?.bidirectional_edge_keys?.length)return alternate;
    throw error;
  }
}

async function renderMermaid(graph:Figure){
  const {default: mermaid} = await import('mermaid');
  mermaid.initialize({startOnLoad:false, securityLevel:'strict', htmlLabels:false, theme:'neutral', suppressErrorRendering:true});
  const label = (text:string) => text.replaceAll("<"," less than ").replaceAll(">"," greater than ").replace(/[^\p{L}\p{N} .,+()/_=?-]/gu,' ');
  const id = (key:string) => 'v'+graph.nodes.findIndex(n=>n.id===key);
  const source = graph.mermaid || [
    graph.layout==='horizontal'?'flowchart LR':'flowchart TD',
    ...graph.nodes.map(n=>{
      const text='"'+label(n.label)+'"';
      const decision=graph.renderer_metadata?.decision_node_ids?.includes(n.id) || /\?$/.test(n.label);
      return id(n.id)+(decision?'{'+text+'}':/^(start|stop|end)$/i.test(n.label)?'(['+text+'])':'['+text+']');
    }),
    ...graph.edges.map(e=>id(e.from)+(graph.renderer_metadata?.bidirectional_edge_keys?.includes(e.from+'->'+e.to)?' <--> ':' --> ')+(e.label?'|"'+label(e.label)+'"| ':'')+id(e.to))
  ].join('\n');
  if (!/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram-v2|erDiagram)\b/.test(source) ||
      /%%|click|https?:|javascript:|<\w|style |@{/i.test(source) || source.length>8000) {
    if(graph.mermaid)return renderGraph({...graph,mermaid:undefined});
    throw Error('Unsafe graph');
  }
  if (!await mermaid.parse(source,{suppressErrors:true})) {
    if(graph.mermaid)return renderGraph({...graph,mermaid:undefined});
    throw Error('Graph syntax');
  }
  const output = await mermaid.render('figure'+crypto.randomUUID(),source).catch(()=>null);
  if(!output) {
    if(graph.mermaid)return renderGraph({...graph,mermaid:undefined});
    throw Error('Graph layout');
  }
  const {svg}=output;
  const root = new DOMParser().parseFromString(svg,'image/svg+xml').documentElement;
  if(root.localName!=='svg') throw Error('Invalid SVG');
  const box = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number);
  if(box) {
    if(box.length!==4||!box.every(Number.isFinite)||box[2]<=0||box[3]<=0)throw Error('Invalid SVG');
    root.setAttribute('width',String(box[2]));
    root.setAttribute('height',String(box[3]));
  }
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(root));
}

