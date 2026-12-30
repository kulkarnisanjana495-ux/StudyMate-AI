type Turn = {question:string; answer?:string|null};

export function referenceIntent(question:string) {
  const reference = /\b(first|second|third|previous|last|earlier|original|1st|2nd|3rd)\s+(answer|question|response|point|step)\b/i.exec(question);
  const remainder = question.toLowerCase()
    .replace(/\b(?:time|space|computational) complexity\b/g,'')
    .replace(reference?.[0] || '', '')
    .replace(/\b(please|can|you|could|give|me|the|a|an|of|for|to|in|with|and|more|much|detail|details|detailed|simple|simpler|terms|words|language|explain|show|write|provide|draw|make|simplify|expand|elaborate|shorten|rewrite|again|briefly|longer|shorter|neat|suitable|textbook|given|block|flowchart|architecture|figure|answer|diagram|algorithm|code|program|example|examples|steps|marks?|points?|advantages|disadvantages|it|its|this|that|these|those|above|previous|same|topic|how|does|work|is|what|are|\d+)\b/g,'');
  if ( /[\p{L}\p{N}]/u.test(remainder)) return undefined;
  const target = reference && !/point|step/i.test(reference[2]) ? reference[1].toLowerCase() : '';
  return {target};
}

export function resolveTurn(question:string, history:Turn[]): Turn | undefined {
  const intent = referenceIntent(question);
  if(!intent || !history.length) return;
  const {target} = intent;
  let index = /first|1st|original/.test(target) ? 0 : /second|2nd/.test(target) ? 1 : /third|3rd/.test(target) ? 2 : history.length-1;
  const answer = history[index]?.answer;
  while(history[index] && index>0 && referenceIntent(history[index].question)) index--;
  return history[index] && {question:history[index].question, answer:answer || ''};
}
