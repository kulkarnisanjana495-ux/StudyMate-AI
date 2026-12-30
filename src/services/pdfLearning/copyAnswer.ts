import type {PdfQuestionHistory} from './questionService';

export function copyText(row:Pick<PdfQuestionHistory,'answer'|'source_pages'>,pages:boolean){
  const raw=row.answer || '';
  // Do not alter algorithm indices, textbook page sizes, numbered lists or code.
  const body=raw.split(/(\x60{3}[\s\S]*?\x60{3}|~~~[\s\S]*?~~~|\x60[^\n\x60]+\x60)/g)
    .map((part,i)=>i%2 || pages?part:part
      .replace(/Refer to the diagram on page \d+ of the uploaded PDF\./gi,'Original PDF diagram.')
      .replace(/ on page \d+ of the uploaded PDF/gi,' of the uploaded PDF')
      .replace(/[ \t]*[\[(](?:PDF\s+)?(?:pages?|pp?\.)\s*\d+(?:\s*[-,\u2013]\s*\d+)*[\])]/gi,'')
      .replace(/\bPDF\s+(?:pages?|pp?\.)\s*\d+(?:\s*[-,\u2013]\s*\d+)*/gi,'PDF')).join('');
  const refs=Array.from(new Set(row.source_pages.map(p=>p.page)));
  const suffix=pages && refs.length?'\n\nPDF pages: '+refs.join(', '):'';
  return (body+suffix).replace(/https?:\/\/[^\s)]*(?:\/storage\/v1\/|[?&](?:token|access_token|apikey)=)[^\s)]*/gi,'[private link]')
    .replace(/Bearer\s+\S+|(?:gsk_|nvapi-|AIza|eyJ)[\w.-]{15,}/gi,'[redacted]');
}
