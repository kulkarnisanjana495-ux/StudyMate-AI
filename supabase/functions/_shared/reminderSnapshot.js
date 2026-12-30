export function savedExamTime(row,reviewed){
  if(row.exam_time || !Array.isArray(reviewed))return row.exam_time || undefined;
    const matches=reviewed.filter(r=>r?.exam_date===row.exam_date && normalize(r.subject)===normalize(row.subject)
      && (!row.subject_code || !r.subject_code || normalize(r.subject_code)===normalize(row.subject_code)));
  return matches.length===1?matches[0].exam_time:undefined;
}

const normalize = value => String(value || '').trim().toLowerCase();

export function savedAssignments(exams){
  return exams.flatMap(row=>Array.isArray(row.tasks)
    ?row.tasks.filter(Boolean).map(task=>({...task,examId:row.id})):[]);
}

export async function reminderSnapshot(db,user,timetable){
  const {data,error}=await db.from('exam_timetable_exams')
    .select('id,subject,subject_code,exam_date,exam_time,difficulty,preparation_level,study_plan')
    .eq('user_id',user).eq('timetable_id',timetable);
  if(error)throw Error(error.message);
  const rows=data || [];
  let reviewed=[];
  if(rows.some(row=>!row.exam_time)){
    const doc=await db.from('exam_timetable_documents').select('extracted_rows')
      .eq('user_id',user).eq('id',timetable).maybeSingle();
    if(Array.isArray(doc.data?.extracted_rows))reviewed=doc.data.extracted_rows;
  }
  const exams=rows.map(row=>{
    return {id:row.id,subject:row.subject,date:row.exam_date,difficulty:row.difficulty,
      preparationLevel:row.preparation_level,examTime:savedExamTime(row,reviewed)};
  });
  return {exams,tasks:savedAssignments(rows.map(row=>({id:row.id,tasks:row.study_plan})))};
}
