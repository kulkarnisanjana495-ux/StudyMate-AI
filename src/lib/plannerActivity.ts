import {examPeriod} from './studyPlanGenerationPolicy';
﻿import { getDateKey, normalizeExamSubjectKey, type StudyTask, type Exam, type StudyUnderstanding } from './examPreparation';
import { supabase } from './supabase';

export const assessments = {
  need_more_practice: ['Need more preparation','I have studied the concepts, but I still have doubts and need additional practice.','Beginner'],
  some_difficulty: ['Partially confident','I understand most concepts but require some additional revision.','Intermediate'],
  easy: ['Well prepared','I have thoroughly studied the concepts and can confidently answer questions.','Well Prepared'],
} as const;

export function applicableTasks(tasks: StudyTask[], today = getDateKey()) {
  const byDay = new Map<string,StudyTask>();
  for (const t of tasks) {
    if (t.unscheduledReason === 'superseded_by_regeneration' ||
      (t.scheduled === false && t.status === 'pending' && !['historical_assignment','outside_current_subject_study_window'].includes(t.unscheduledReason || ''))) continue;
    const key = t.date + ':' + normalizeExamSubjectKey(t.subject);
    const previous = byDay.get(key);
    if (!previous || t.status === 'completed' || (previous.status !== 'completed' && t.scheduled !== false)) byDay.set(key,t);
  }
  return [...byDay.values()].map(t => t.status === 'pending' && t.date < today ? {...t,status:'missed' as const} : t);
}

export function progressOf(tasks: StudyTask[]) {
  const total = tasks.length;
  const completed = tasks.filter(t => t.status === 'completed').length;
  const missed = tasks.filter(t => t.status === 'missed').length;
  return { total,completed,missed,pending:total-completed-missed,percent:total ? Math.round(100*completed/total) : 0 };
}

export const dayDistance = (date:string,today:string) => (Date.parse(date)-Date.parse(today))/86400000;
export function countdown(date:string,today:string) {
  const days = dayDistance(date,today);
  return days < 0 ? 'Exam date passed' : days === 0 ? 'Exam today' : days === 1 ? 'Exam tomorrow' : days+' days remaining';
}

type ManualRow = {subject:string;subjectCode?:string;date:string;difficulty?:string;preparationLevel?:string};
export function manualError(rows:ManualRow[],today:string) {
  if (!rows.length || rows.some(r=>!r.subject.trim())) return 'Enter a subject name in every row.';
  if (new Set(rows.map(r=>normalizeExamSubjectKey(r.subject))).size!==rows.length) return 'Each subject must appear only once.';
  if (rows.some(r=>!/^\d{4}-\d\d-\d\d$/.test(r.date) || !Number.isFinite(Date.parse(r.date)) ||
    new Date(r.date).toISOString().slice(0,10)!==r.date)) return 'Choose a valid examination date for every upcoming subject.';
  const status=examPeriod(rows,today)?.status;
  if(status!=='open')return status==='expired'?'Examination Dates Have Passed':status==='today'?'Your Examinations Start Today':'Examination Period Has Already Started';
  if (rows.some(r=>(!r.difficulty || !r.preparationLevel))) return 'Select difficulty and preparation for every subject.';
  return '';
}

// The existing confirmation RPC requires a private original. Build a downloadable
// Word table locally and pass the reviewed rows directly to confirmation.
export async function manualDocument(rows:ManualRow[],id:string) {
  const {zipSync,strToU8}=await import('fflate');
  const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const table=[['Subject','Subject code','Exam date'],...rows.map(r=>[r.subject,r.subjectCode||'',r.date])]
    .map(row=>'<w:tr>'+row.map(cell=>'<w:tc><w:p><w:r><w:t>'+escape(cell)+'</w:t></w:r></w:p></w:tc>').join('')+'</w:tr>').join('');
  const bytes=zipSync({
    '[Content_Types].xml':strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><!--'+id+'--><w:tbl>'+table+'</w:tbl></w:body></w:document>'),
  },{mtime:new Date(2000,0,1)});
  return new File([new Uint8Array(bytes)],'Manual timetable '+id.slice(0,8)+'.docx',{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}

const saving = new Set<string>();
export async function recordOutcome(user:string,timetable:string,task:StudyTask,feedback?:StudyUnderstanding) {
  const key = JSON.stringify([user,timetable,task.id]);
  if (saving.has(key) || !user || !timetable || task.date>getDateKey() || task.status==='completed') throw Error('Assignment unavailable.');
  saving.add(key);
  try {
    const level = feedback && assessments[feedback][2];
    const status = feedback ? 'completed' : 'missed';
    const completedAt = feedback ? new Date().toISOString() : undefined;
    const owned = () => supabase.from('exam_timetable_exams');
    const {data,error} = await owned().select('study_plan').eq('user_id',user).eq('timetable_id',timetable).eq('id',task.examId).single();
    if (error || !Array.isArray(data?.study_plan)) throw Error('Cannot verify the assignment.');
    const previous:StudyTask[] = data.study_plan;
    const index = previous.findIndex(t=>t.id===task.id && t.examId===task.examId && t.date===task.date);
    if (index<0 || previous[index].status==='completed' || previous[index].status===status) throw Error('This assignment has changed. Reload the timetable.');
    const changed:StudyTask = {...previous[index],status,completedAt,understandingFeedback:feedback};
    const plan = previous.slice();
    plan[index]=changed;
    // One conditional row update commits feedback, status, timestamp and level together.
    let query = owned().update({study_plan:plan,...(level ? {preparation_level:level} : {})})
      .eq('user_id',user).eq('timetable_id',timetable).eq('id',task.examId);
    for (const [i,t] of previous.entries()) {
      query=query.eq('study_plan->'+i+'->>id',t.id).eq('study_plan->'+i+'->>status',t.status);
    }
    const result = await query.is('study_plan->'+previous.length,null).select('study_plan, preparation_level').single();
    const saved = result.data?.study_plan?.[index];
    if (result.error || saved?.id!==task.id || saved.status!==status || (level && (result.data?.preparation_level!==level ||
      saved.understandingFeedback!==feedback || !saved.completedAt))) throw Error('Study progress could not be verified. Refresh and retry.');
    return {task:saved as StudyTask,level,plan};
  } finally { saving.delete(key); }
}
