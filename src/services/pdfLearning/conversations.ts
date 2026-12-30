import type {PdfQuestionHistory as Turn} from './questionService';

export const chatId=(t:Turn)=>t.conversation_id || t.id;
export function branch(history:Turn[],tip:Turn) {
  const rows=new Map(history.filter(row=>chatId(row)===chatId(tip) && row.user_id===tip.user_id &&
    row.subject_id===tip.subject_id && row.document_id===tip.document_id).map(row=>[row.id,row]));
  const path:Turn[]=[];
  for(let row:Turn|undefined=tip;row;row=row.parent_id?rows.get(row.parent_id):undefined){
    path.push(row);
    rows.delete(row.id);
  }
  return path.reverse();
}
export function chats(history:Turn[]) {
  const grouped=new Map<string,Turn[]>();
  for(const row of [...history].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at) || b.created_at.localeCompare(a.created_at))) {
    const id=chatId(row);
    const tips=grouped.get(id) || [];
    tips.push(row);
    grouped.set(id,tips);
  }
  return Array.from(grouped.values(),rows=>{
    const tip=rows[0], path=branch(rows,tip);
    const parents=new Set(rows.map(r=>r.parent_id));
    return {tip,versions:rows.filter(r=>!parents.has(r.id)),count:path.length,
      title:path[0].question.replace(/\s+/g,' ').replace(/\s+for \d+ marks?\.?$/i,'').slice(0,92)};
  });
}
export function autoMarks(question:string){
  const explicit=question.match(/\b(\d{1,3})\s*marks?\b/i);
  if(explicit && Number(explicit[1])) return Number(explicit[1]);
  return /derive|compare|program|architecture|in detail|diagram/i.test(question)?10:/^(define|what is)\b/i.test(question)?2:5;
}
