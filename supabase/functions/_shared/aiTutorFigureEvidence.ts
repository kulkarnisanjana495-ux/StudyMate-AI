import { normalizeVisualQuestion, tokenizeVisualSearchTerms } from './aiTutorVisuals.ts';

export interface EvidenceFigure {
  document_id: string;
  page_number: number;
  printed_page?: string;
  chunk_index?: number;
  caption: string;
}

type Passage = {page_number:number; content:string; chunk_index?:number; printed_page?:string|null};

export function captionKey(text:string) {
  return normalizeVisualQuestion(text).replace(/\bfigure\b/g,'fig').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}

// A figure reference is a locator, never a signed URL or an invented storage object.
export function locateEvidenceFigure(documentId:string, question:string, passages:Passage[]):EvidenceFigure|undefined {
  if(!documentId)return;
  const terms=tokenizeVisualSearchTerms(normalizeVisualQuestion(question))
    .filter(t=>!/^(?:labelled|labeled|illustrate|suitable|neat|marks?|standardized|follow|up|fig|figure|image|please|visually|\d+)$/.test(t));
  const requested=question.match(/\bfig(?:ure)?\.?\s*(\d+(?:\.\d+)*)/i)?.[1];
  let best:EvidenceFigure|undefined;
  let high=0;
  for(const p of passages) {
    if(!Number.isInteger(p.page_number)||p.page_number<1)continue;
    const captions=p.content.matchAll(/(?:^|[\s*])((?:fig(?:ure)?|diagram)\s*\.?\s*(?:(\d+(?:\.\d+)*)\s*[:.)-]?|[:.\-])\s*[^*\n|]{2,130})/gim);
    for(const m of captions){
      if(requested && m[2]!==requested)continue;
      const caption=m[1].split(/\s+(?=fig(?:ure)?[\s.:])|;\s+/i)[0].replace(/([a-z]{2,})\.\s+[A-Z].*$/,'$1').trim();
      if(/\b(?:shown in|refer to|see)\s*$/i.test(p.content.slice(Math.max(0,m.index!-20),m.index)))continue;
      const words=new Set(captionKey(caption).split(' '));
      const hits=terms.filter(t=>words.has(t)).length;
      if(!requested && (!hits || hits<Math.min(2,terms.length)))continue;
      const score=hits*10+(p.chunk_index!==undefined?1:0);
      if(score<=high)continue;
      high=score;
      best={document_id:documentId,page_number:p.page_number,caption,
        printed_page:p.printed_page||undefined,chunk_index:p.chunk_index};
    }
  }
  return best;
}
