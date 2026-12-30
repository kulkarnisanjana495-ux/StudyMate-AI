import { progressOf } from './plannerActivity';
import { normalizeExamSubjectKey, type Exam, type StudyTask } from './examPreparation';
import type { getPlannerWindow } from './studyPlanGenerationPolicy';

type Day = {date: string; tasks: StudyTask[]};

export function summarizeAssignments(exams: Exam[], rows: Day[]) {
  const counts = new Map<string, number>();
  const byId = new Map(exams.map(e => [e.id, normalizeExamSubjectKey(e.subject)]));
  const representatives = new Map<string, Exam>();
  for (const exam of exams) {
    const key = byId.get(exam.id)!;
    const previous = representatives.get(key);
    if (!previous || exam.date < previous.date) representatives.set(key, exam);
  }
  for (const row of rows) {
    const subjects = new Set(row.tasks.map(t => byId.get(t.examId)));
    for (const key of subjects) if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...representatives.entries()].map(([key,e]) => ({
    id: e.id, subject: e.subject, difficulty: e.difficulty || 'Not selected',
    preparation: e.preparationLevel === 'Advanced' ? 'Well Prepared' : e.preparationLevel || 'Not selected',
    count: counts.get(key) || 0,
  })).sort((a,b) => b.count - a.count || a.subject.localeCompare(b.subject));
}

export type StudyPlanPdfData = {
  window: NonNullable<ReturnType<typeof getPlannerWindow>>;
  student?: string;
  triage?: ReturnType<typeof import('../components/EmergencyModePanel').allocateTriageDays>;
  rows: Day[];
  summary: ReturnType<typeof summarizeAssignments>;
};

export const studyPlanFilename = (date: string) => 'StudyMate-AI-Study-Planner-' + date + '.pdf';

export async function createStudyPlanPdfBlob(data: StudyPlanPdfData): Promise<Blob> {
  const {window: period, rows, summary, student} = data;
  if (period.emergency ? !data.triage?.length : !rows.length) throw new Error('No day-wise assignments are available for download.');
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({unit:'pt', format:'a4', compress:true});
  doc.setProperties({title:'StudyMate AI - Personalized Study Planner'});
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const margin = 40;
  const usable = width - margin * 2;
  const heading = (label:string, y:number, size = 14) => {
    doc.setFont('helvetica','bold').setFontSize(size).setTextColor('#312e81').text(label, margin, y);
  };
  heading('StudyMate AI', 48, 13);
  heading('Personalized Study Planner', 76, 21);
  let y = 100;
  doc.setFont('helvetica','normal').setFontSize(11).setTextColor('#334155');
  if (student?.trim()) {
    for (const line of doc.splitTextToSize('Student: ' + student.trim(), usable)) {
      if (y > height - 145) { doc.addPage(); y = 48; }
      doc.text(line, margin, y);
      y += 15;
    }
  }
  doc.text('Preparation start: ' + period.start + '     Preparation end: ' + period.end, margin, y);
  doc.text('Total preparation days: ' + period.days + '     First examination: ' + period.firstExam, margin, y+17);
  const table = (label:string, top:number, headers:string[], body:string[][], widths:number[]) => {
    if (top > height - 145) { doc.addPage(); top = 48; }
    heading(label, top);
    autoTable(doc, {
      startY:top+12, margin:{left:margin,right:margin,top:48,bottom:55},
      head:[headers], body, showHead:'everyPage', rowPageBreak:'avoid', theme:'grid',
      styles:{font:'helvetica',fontSize:10,cellPadding:7,overflow:'linebreak',valign:'middle',textColor:'#1e293b',lineColor:'#cbd5e1'},
      headStyles:{fillColor:'#e0e7ff',textColor:'#1e1b4b',fontStyle:'bold'},
      columnStyles:Object.fromEntries(widths.map((cellWidth,i)=>[i,{cellWidth}])),
    });
    return (doc as typeof doc & {lastAutoTable:{finalY:number}}).lastAutoTable.finalY;
  };
  if (period.emergency && data.triage) {
    heading('Emergency Triage Mode - ' + period.remaining + (period.remaining === 1 ? ' day remaining' : ' days remaining'), y + 48);
    y += 50;
    for (const tier of data.triage) {
      y = table(tier.title + ' - ' + tier.label, y + 30, ['Subject','Exam date','Preparation'],
        tier.subjects.map(e => [e.subject,e.examDate || '',e.preparationLevel || e.prepLevel || '']),
        [usable-220,100,120]);
    }
  } else {
    const stats = progressOf(rows.flatMap(row => row.tasks));
    y = table('Study progress', y+49, ['Total','Completed','Pending','Missed','Progress'],
      [[stats.total,stats.completed,stats.pending,stats.missed,stats.percent+'%'].map(String)], Array(5).fill(usable/5));
    y = table('Day-wise study timetable', y+32, ['Date','Subjects to study','Status'],
      rows.flatMap(row => row.tasks.map(t => [row.date,t.subject,t.status[0].toUpperCase()+t.status.slice(1)])),
      [95,usable-190,95]);
    const total = summary.reduce((sum,row)=>sum+row.count,0);
    table('Subject-wise allocation summary', y+32, ['Subject','Difficulty','Preparation','Allocations'],
      [...summary.map(s=>[s.subject,s.difficulty,s.preparation,String(s.count)]),
        ['Total subject allocations','','',String(total)]], [usable-276,85,109,82]);
  }
  const pages = doc.getNumberOfPages();
  for (let i=1;i<=pages;i++) {
    doc.setPage(i);
    doc.setFont('helvetica','normal').setTextColor('#475569').setFontSize(9);
    doc.text('StudyMate AI',margin,height-26);
    doc.text('Page '+i+' of '+pages,width-margin,height-26,{align:'right'});
  }
  return doc.output('blob');
}
