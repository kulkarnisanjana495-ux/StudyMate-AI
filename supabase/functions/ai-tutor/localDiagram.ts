import {checkPlot,type SpatialFigure} from '../_shared/aiTutorSpatial.ts';
import {searchTreeLayout,validateStrictDiagramJson} from '../_shared/aiTutorDiagram.ts';
import {validateDiagramIndependently} from '../_shared/aiTutorDiagramPlanning.ts';
import {renderingMethod} from '../_shared/aiTutorIllustrationPolicy.ts';

function base(title:string):SpatialFigure{
  return {id:crypto.randomUUID(),title,source:'ai_generated',layout:'vertical',diagram_type:'concept',nodes:[],edges:[]};
}

// A bounded arithmetic grammar. Never run student text as JS or interpolate it into SVG.
function expression(source:string){
  const tokens=source.toLowerCase().replace(/\s+/g,'').match(/\d+(?:\.\d+)?|[a-z]+|./g)||[];
  if(!tokens.length||tokens.length>64)throw Error('invalid_expression');
  const functions=new Map<string,(x:number)=>number>([
    ['sin',Math.sin],['cos',Math.cos],['sqrt',Math.sqrt],['abs',Math.abs],['exp',Math.exp],['ln',Math.log],['log',Math.log10]
  ]);
  return (x:number)=>{
    let i=0;
    function term(min=0):number{
      const token=tokens[i++];
      let v:number;
      if(token==='+'||token==='-')v=(token==='-'?-1:1)*term(3);
      else if(token==='x')v=x;
      else if(token==='pi')v=Math.PI;
      else if(token==='('||functions.has(token)){
        if(token!=='('&&tokens[i++]!=='(')throw Error('parentheses');
        v=term();
        if(tokens[i++]!==')')throw Error('parentheses');
        if(token!=='(')v=functions.get(token)!(v);
      }else if(/^\d/.test(token))v=Number(token);
      else throw Error('unsupported_expression');
      while(i<tokens.length){
        const op=tokens[i];
        const implicit=op==='x'||op==='('||op==='pi'||functions.has(op);
        const precedence=op==='+'||op==='-'?1:op==='*'||op==='/'||implicit?2:op==='^'?3:0;
        if(!precedence||precedence<min)break;
        if(!implicit)i++;
        const rhs=term(precedence+(op==='^'?0:1));
        v=op==='+'?v+rhs:op==='-'?v-rhs:op==='/'?v/rhs:op==='^'?v**rhs:v*rhs;
      }
      return v;
    }
    const result=term();
    if(i!==tokens.length||!Number.isFinite(result))throw Error('undefined_point');
    return result;
  };
}

function plotFigure(question:string){
  const q=question.toLowerCase().replace(/\u00b2/g,'^2').replace(/\u00b3/g,'^3').replace(/\u2212/g,'-')
    .replace(/\u03c0/g,'pi').replace(/\b(?:for )?\d+ marks?\b/g,'').trim().replace(/[.!?]$/,'');
  const range=q.match(/(?:from|on|for|over)\s*(?:x\s*=\s*)?\[?\s*(-?\d+(?:\.\d+)?)\s*(?:to|,)\s*(-?\d+(?:\.\d+)?)\s*\]?$/);
  const stem=range?q.slice(0,range.index).trim().replace(/,$/,''):q;
  const formula=stem.match(/(?:\by|\bf\s*\(x\))\s*=\s*(.+)$/)?.[1]||
    stem.match(/(?:plot|graph of)\s+((?:sin|cos|abs|sqrt|ln|log|exp)\s*\(.+\)|x\^.+)$/)?.[1]||
    (/\b(?:sine wave|sinusoidal wave|cosine wave|parabola|quadratic(?: equation| function)?)$/.test(stem)&&!/\d|amplitude|period|vertex|frequency|shift/.test(stem)?
      /parabola|quadratic/.test(stem)?'x^2':stem.endsWith('cosine wave')?'cos(x)':'sin(x)':'');
  if(!formula||formula.length>26||/\/\s*(?!\d)|\^\s*-/.test(formula))return null;
  const evaluate=expression(formula);
  const periodic=/sin|cos/.test(formula);
  const xMin=range?Number(range[1]):/^(?:ln|log)\s*\(x\)$/.test(formula)?0.05:/^sqrt\s*\(x\)$/.test(formula)?0:periodic?-2*Math.PI:-5;
  const xMax=range?Number(range[2]):periodic?2*Math.PI:5;
  if(!(xMin<xMax))return null;
  const points=Array.from({length:161},(_,i)=>{
    const x=i===160?xMax:xMin+(xMax-xMin)*i/160;
    return {x,y:evaluate(x)};
  });
  const values=points.map(p=>p.y);
  const low=Math.min(...values),high=Math.max(...values),margin=(high-low)*0.08||1;
  const title='y = '+formula.replace(/\blog\(/g,'log10(');
  const plot={title,xMin,xMax,yMin:low-margin,yMax:high+margin,xLabel:periodic?'x (radians)':'x',yLabel:title,points};
  return checkPlot(plot)?{...base(title),plot}:null;
}

function treeFigure(question:string){
  const values=question.replace(/\b(?:for )?\d+ marks?\b/ig,'').match(/-?\d+(?:\.\d+)?/g)?.map(Number)||[];
  if(values.length<2||values.length>64||new Set(values).size!==values.length||
    /\b(?:delete|remove|rotate|balance|traversal|avl|red.black)\b/i.test(question))return null;
  const g=base('Binary search tree');
  const children=new Map<string,number>();
  values.forEach((key,i)=>{
    g.nodes.push({id:'n'+i,label:String(key),group:'tree'});
    if(i===0)return;
    let parent=0;
    while(parent<i){
      const side=key<values[parent]?'left':'right',slot=parent+side;
      if(children.has(slot)){parent=children.get(slot)!;continue}
      children.set(slot,i);
      g.edges.push({from:'n'+parent,to:'n'+i,label:side});
      break;
    }
  });
  return searchTreeLayout(g)?{...g,tree:true}:null;
}

function resistorNetwork(question:string){
  const q=question.replace(/\b(?:for )?\d+ marks?\b/ig,'');
  const topology=q.match(/\b(series|parallel)\b/gi);
  const values=[...q.matchAll(/\b(\d+(?:\.\d+)?)\s*([kM]?)(?:ohms?\b|\u03a9)/gi)];
  const voltage=[...q.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:v|volts?)\b/gi)];
  if(topology?.length!==1||voltage.length!==1||values.length<2||values.length>6||
     /capacitor|inductor|diode|transistor|switch|alternating|\bac\b|led|ammeter|voltmeter|-\d/i.test(q)||
     q.match(/\d+(?:\.\d+)?/g)?.length!==values.length+1)return null;
  const resistance=values.map(m=>Number(m[1])*(m[2]==='M'?1e6:m[2].toLowerCase()==='k'?1000:m[2]?NaN:1));
  const volts=Number(voltage[0][1]);
  if(![...resistance,volts].every(n=>n>0&&n<=1e9))return null;
  const circuit={parallel:topology[0].toLowerCase()==='parallel',volts,resistance};
  return {...base('DC resistor circuit'),diagram_type:'circuit' as const,circuit};
}

export function localDiagram(question:string,answer=''):SpatialFigure|null{
  const method=renderingMethod(question,answer);
  if(method==='plot'){
    try{return plotFigure(question)}catch{return null}
  }
  if(method==='geometry'){
    const text=question.replace(/\b(?:for )?\d+ marks?\b/ig,'');
    const circle=text.match(/\bcircle\b.*?\b(radius|diameter)\s*(?:of|=)?\s*(\d+(?:\.\d+)?)\s*(cm|mm|m|km|inches|units?)?[.!? ]*$/i);
    if(circle&&text.match(/\d+(?:\.\d+)?/g)?.length===1&&Number(circle[2])>0&&Number(circle[2])<=1e7)
      return {...base('Circle'),symbol:{kind:'circle',radius:Number(circle[2])/(/^diam/i.test(circle[1])?2:1),unit:circle[3]||''}};
    if(!/\btriangle\b/i.test(text)||!/\bsides?\b/i.test(text)||/angle\s+of|degrees?|radius|height|area|perimeter|[-\u00b0]\d|\d\s*\u00b0/i.test(text))return null;
    const matches=[...text.matchAll(/(\d+(?:\.\d+)?)\s*(cm|mm|m|km|inches|units?)?\b/gi)];
    const units=new Set(matches.map(m=>m[2]?.toLowerCase()).filter(Boolean));
    const sides=matches.map(m=>Number(m[1]));
    const equilateral=/\bequilateral\b/i.test(text);
    if(equilateral&&sides.length===1)sides.push(sides[0],sides[0]);
    if(units.size>1||sides.length!==3||sides.some(a=>a<=0||a>1e7))return null;
    sides.sort((a,b)=>a-b);
    const [a,b,c]=sides;
    if(a+b<=c||equilateral&&a!==c||/\bisosceles\b/i.test(text)&&a!==b&&b!==c||
      /\bright\b/i.test(text)&&Math.abs(a*a+b*b-c*c)>1e-8*c*c)return null;
    return {...base('Triangle by side lengths'),triangle:{sides,unit:matches.find(m=>m[2])?.[2]||''}};
  }
  if(method==='circuit'){
    const q=question.replace(/\b(?:for )?\d+ marks?\b/ig,'').trim();
    const mux=q.match(/^(?:draw|show|sketch|illustrate)(?: and explain)? (?:a |an |the )?(2|4|8)\s*(?:-?to-?|:)\s*1\s+(?:multiplexer|mux)(?: diagram)?[.!?]*$/i);
    if(mux)return {...base('Data selector'),caption:'The binary select value chooses which input is passed to Y.',symbol:{kind:'mux',inputs:Number(mux[1])}};
    const gate=q.match(/^(?:draw|show|sketch|illustrate)(?: and explain)? (?:a |an |the )?(?:([2-4])[- ]input )?(and|or|nand|nor|xor|xnor|not) (?:logic )?gate(?: diagram)?[.!?]*$/i);
    if(gate&&!(Number(gate[1])>2&&/^x/i.test(gate[2]))&&!(gate[1]&&/^not$/i.test(gate[2])))return {...base('Logic gate'),symbol:{
      kind:'gate',gate:gate[2].toUpperCase(),inputs:gate[1]?Number(gate[1]):/^not$/i.test(gate[2])?1:2}};
    const diode=q.match(/\bcircuit (?:with|using|containing) (?:a |an )?(?:ideal )?diode and (?:a |an )?(\d+(?:\.\d+)?)\s*(?:v|volts?) (?:dc )?source[.!?]*$/i);
    if(diode&&Number(diode[1])>0&&Number(diode[1])<=1e6&&!/forward|conduct|resistor|\bac\b/i.test(q))
      return {...base('Ideal diode example'),caption:'Reverse bias with an ideal diode. The cathode faces the positive terminal.',symbol:{kind:'diode',volts:Number(diode[1])}};
    return resistorNetwork(question);
  }
  if(method!=='structured')return null;
  if(/\b(binary search tree|bst)\b/i.test(question)&&!/flow[ -]?chart/i.test(question))return treeFigure(question);
  // Preserve explicit connections. Unordered component lists require a semantic planner.
  const input=question.replace(/^(?:please )?(?:draw|show|illustrate|sketch|create)(?: and explain)?\s+/i,'').replace(/[.!]$/,'');
  const colon=input.indexOf(':');
  const title=colon>0?input.slice(0,colon).trim():'Directed connections';
  const connections=(colon>0?input.slice(colon+1):input).trim();
  if(!/(?:->|\u2192|\u2194)/.test(connections)||connections.length>1500||title.length>90)return null;
  const figure=base(title);
  const type=/\bflow[ -]?chart\b/i.test(question)?'flowchart':/\b(?:er diagram|entity.relationship)\b/i.test(question)?'er_diagram':'architecture';
  figure.diagram_type=type;
  const ids=new Map<string,string>();
  const both:string[]=[];
  function node(label:string){
    if(!/^[-\p{L}\p{N} _()./?]{1,48}$/u.test(label))return '';
    if(!ids.has(label)){
      const id='n'+ids.size;
      ids.set(label,id);
      figure.nodes.push({id,label,group:'main'});
    }
    return ids.get(label)!;
  }
  for(const line of connections.split(/[;\n]+/)){
    const parts=line.trim().split(/\s*(<->|->|\u2192|\u2194|-\[[^\]]{1,40}\]->)\s*/);
    if(parts.length<3)return null;
    let from=node(parts[0]);
    for(let i=1;i<parts.length;i+=2){
      const to=node(parts[i+1]),link=parts[i];
      const label=link.startsWith('-[')?link.slice(2,-3).trim():'';
      if(!from||!to||from===to||/[<>{}]/.test(label)||type==='er_diagram'&&!label)return null;
      figure.edges.push({from,to,label});
      if(link==='<->'||link==='\u2194')both.push(from+'->'+to);
      from=to;
    }
  }
  if(both.length)figure.renderer_metadata={bidirectional_edge_keys:both};
  const {nodes,edges}=figure;
  if(!validateStrictDiagramJson({nodes,edges},{diagramType:type}).ok)return null;
  if(!validateDiagramIndependently({spec:figure,question,answerText:answer}).passed)return null;
  return figure;
}
