// Calendar keys are already in the student's timezone. UTC is used only for day arithmetic.
const dayMs=86400000;
function validDay(key:string){
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(Date.parse(key))
    && new Date(key).toISOString().slice(0,10)===key;
}
export function examPeriod(exams:readonly {date:string}[],today:string){
  if(!validDay(today) || !exams.length || exams.some(e=>!validDay(e.date)))return null;
  const dates=exams.map(e=>e.date).sort();
  const firstExam=dates[0],lastExam=dates[dates.length-1];
  const end=new Date(Date.parse(firstExam)-dayMs).toISOString().slice(0,10);
  const remaining=Math.max(0,(Date.parse(firstExam)-Date.parse(today))/dayMs);
  const status=today<firstExam?'open':today===firstExam?'today':today>lastExam?'expired':'started';
  return {firstExam,lastExam,end,remaining,status};
}
