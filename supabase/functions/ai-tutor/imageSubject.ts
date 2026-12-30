import {storedDiagramRequested,visualFollowUp} from '../_shared/aiTutorVisuals.ts';

// Extract the noun phrase. Never append answer text, excerpts or a transcript.
function subject(turn:string){
  const input=turn.normalize('NFKC').toLowerCase()
    .replace(/\b(?:represent graphically|graphically represent|daigram|diagarm|diagam)\b/g,' ')
    .replace(/\b(?:for\s+)?\d+\s*marks?\b/g,'')
    .replace(/\b(?:from|using|based on|in)\s+(?:my |the |this )?(?:uploaded |attached )?(?:pdf|document|notes)\b.*$/s,'')
    .replace(/\b(diagram|image|sketch|illustration|schematic) for\b/g,'$1 of')
    .split(/\b(?:for|by|submitted by|prepared by|according to|named|called|student|roll no|my name|my email|my id|at school)\b(?=\s)/)[0]
    .split(/[\n;!?]|\.\s/)[0].trim();
  if(!input||/[@=<>\\{}]|https?:|www\.|\d{6,}|\b(?:my|your|custom|given|these|following|phone|email|address|password|username|name|school|university|college|classmate|social|private|birthday|born|gmail|called|i am|i live|i study|we are|our|their|person|portrait|photo of|contact|secret|token|api key|student|personal|registration|account|contact|classmate|unlabelled|unlabeled|without labels|algorithm|flow\s*chart|pseudocode|plot|binary tree|binary search tree|linked list|uml|sequence diagram|er diagram)\b/.test(input))return '';
  if(/\b(?:id|uid|phone|whatsapp|tel|number|mobile|login|profile|roll|enrolment|enrollment|pin|location)\s*[:=#-]/.test(input))return '';
  const phrase=input
    .replace(/\b(?:in|from|for the subject of)\s+(?:the subject of\s+)?(?:biology|physics|chemistry|science|engineering|computer science|mathematics|anatomy)\b/g,' ')
    .replace(/\b(?:can|could|would) you\b|\b(?:kindly|please|also|now|draw|explain|describe|illustrate|sketch|show|display|give|generate|provide|create|make|visualize|visualise|include|me|it|its|this|that|the|a|an|and|with|using|via|neat|clear|well|labelled|labeled|detailed|suitable|better|diagram[s]?|images?|figures?|illustrations?|pictures?|visual representation|working principle|working of|structure of|schematic|in detail|what is|what are)\b/g,' ')
    .replace(/\b(?:please|in detail|of it|of this)\b/g,' ')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ')
    .replace(/^of | of$/g,'').replace(/^architecture of (.+)$/,'$1 architecture');
  if(!phrase||phrase.length>85||phrase.split(' ').length>9||!/\p{L}{2}/u.test(phrase)||/\b\d+\s+\d+\b/.test(phrase))return '';
  return phrase;
}

export function imageQuery(question:string,answer=''){
  if(!storedDiagramRequested(question))return null;
  const turns=question.split('\nFollow-up: ');
  const current=turns.at(-1)!;
  const contextual=turns.length>1&&visualFollowUp(current);
  const view=current.match(/\b(?:internal|external)\b/i)?.[0].toLowerCase();
  const previous=contextual?subject(turns.at(-2)!):'';
  const phrase=contextual?(previous&&view?previous.replace(/\b(?:internal|external)\b/g,'').trim()+' '+view+' structure':previous):subject(current);
  const entity=phrase||(/^(?:(?:can|could) you |please )?(?:draw|show|give|generate|sketch|illustrate|explain)\b[^.!?]{0,36}\b(?:it|its|this|that|diagram|figure|sketch|image)[.!?]*$/i.test(current.trim())&&turns.length>1?subject(turns.at(-2)!):'');
  if(!entity)return null;
  const topic=!entity.startsWith('human ')&&/\b(?:biology|anatomy|physiology)\b/i.test(question)&&
    answer.toLowerCase().includes('human '+entity)?'human '+entity:entity;
  const terms=topic.split(' ').filter(t=>!['of','in','on','to','from','with'].includes(t));
  if(!terms.length)return null;
  const anatomy=/\b(?:anatomy|human|anatomical|physiology)\b/i.test(question)||topic.startsWith('human ');
  const detail=anatomy?'labelled anatomy diagram':/architecture|block diagram/i.test(question)?'labelled block diagram':
    /cross.section|anatomy/i.test(question)?'labelled cross section diagram':
    /schematic|circuit|working principle|rectifier|flip[ -]flop|multiplexer/i.test(question)?'labelled schematic':'labelled educational diagram';
  // Inflection and circuit notation variants never introduce answer text.
  const alternate=topic.replace(/\b(\d+) to (\d+)\b/g,'$1:$2').replace(/\b[\p{L}]+\b/gu,word=>variants.get(word)||word);
  return {topic,terms,query:topic+' '+detail,alternative:alternate+' '+(anatomy?'structure educational illustration':detail.includes('schematic')?'working principle diagram':'schematic cross section')};
}

export function tokens(s:string){
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().split(/\s+/).filter(Boolean);
}
function stem(t:string){
  if(t.length<5)return t;
  return t.replace(/ic$/,'').replace(/ies$/,'y').replace(/([^su])s$/,'$1').replace(/(?:ing|ation|ator|ion|ic|al|ed|e)$/,'');
}
const variants=new Map([['mitochondria','mitochondrion'],['bacteria','bacterium'],['nuclei','nucleus'],['alveoli','alveolus'],['vertebrae','vertebra'],['multiplexer','mux'],['demultiplexer','demux']]);
export function matches(term:string,words:string[]){
  if(words.some(w=>variants.get(term)===w||variants.get(w)===term))return true;
  const root=stem(term);
  return words.some(w=>w===term||(root.length>=4&&root===stem(w)));
}
