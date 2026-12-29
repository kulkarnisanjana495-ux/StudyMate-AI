import {allocateTriageDays} from '../components/EmergencyModePanel';
﻿import {it,expect,vi,afterEach} from 'vitest';
import {createStudyPlanPdfBlob,studyPlanFilename,summarizeAssignments} from './studyPlanPdf';
import {getPlannerWindow} from './studyPlanGenerationPolicy';
import {buildConstraintDrivenStudyPlan} from './studyScheduler';
import type {Exam} from './examPreparation';

afterEach(()=>{vi.restoreAllMocks()});
it('exports the assigned subjects and statuses as selectable text with repeating headers and page numbers',async()=>{
  const exams:Exam[]=Array.from({length:28},(_,i)=>({
    id:String(i),subject:'Course '+i+' '+('Long subject title '.repeat(7))+'END'+i, venue:'',
    date:'2030-03-01',difficulty:'Medium',preparationLevel:'Beginner',
  }));
  const window=getPlannerWindow('2030-01-01',exams,'2030-01-01')!;
  const {tasks}=buildConstraintDrivenStudyPlan(exams,[],window.start);
  tasks[0].status='completed';
  const rows=[...new Set(tasks.map(t=>t.date))].map(date=>({date,tasks:tasks.filter(t=>t.date===date)}));
  const summary=summarizeAssignments(exams,rows);
  const network=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('offline'));
  const blob=await createStudyPlanPdfBlob({window,student:'Test Student',rows,summary});
  expect(network).not.toHaveBeenCalled();
  expect(studyPlanFilename(window.start)).toBe('StudyMate-AI-Study-Planner-2030-01-01.pdf');
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loader=getDocument({data:new Uint8Array(await blob.arrayBuffer()),useSystemFonts:true});
  const pdf=await loader.promise;
  expect(pdf.numPages).toBeGreaterThan(3);
  let text='';
  for(let n=1;n<=pdf.numPages;n++){
    const page=await pdf.getPage(n);
    const viewport=page.getViewport({scale:1});
    expect(viewport.width).toBeCloseTo(595,0);
    const items=(await page.getTextContent()).items.filter(i=>'str' in i && i.str.trim());
    const strings:string[]=[];
    const boxes: {x:number;y:number;right:number;height:number}[] = [];
    for(const item of items){
      if(!('str' in item)) continue;
      if (!item.str.trim()) continue;
      strings.push(item.str);
      const box = {x:item.transform[4], y:item.transform[5], right:item.transform[4]+item.width, height:item.height};
      const overlaps = boxes.some(b => Math.abs(box.y-b.y) < Math.min(b.height,box.height)*0.75 &&
        Math.min(b.right,box.right) - Math.max(b.x,box.x) > 1);
      expect(overlaps).toBe(false);
      boxes.push(box);
      expect(item.transform[4]+item.width).toBeLessThan(viewport.width-30);
      expect(item.transform[5]).toBeGreaterThan(20);
    }
    const content=strings.join(' ');
    expect(content).toContain('Page '+n+' of '+pdf.numPages);
    expect(content).toMatch(/Subjects to study|Allocations/);
    text+=content+' ';
  }
  await loader.destroy();
  for(const label of ['Study progress','Progress','Test Student','Personalized Study Planner',window.end,window.firstExam,'Completed','Pending','END27','Subject-wise allocation summary','Total subject allocations '+tasks.length]) expect(text).toContain(label);
  expect(text).not.toMatch(/\d\d:\d\d|priority|minutes/i);
},20000);

it('prints regenerated emergency groups and shared dates without requesting inference',async()=>{
  const items = ['Difficult','Medium','Easy','Difficult'].map((difficulty,i)=>({
    subject:['Physics','English','Chemistry','Software Engineering'][i],
    difficulty,preparationLevel:'Intermediate',examDate:'2035-01-02'
  }));
  const window=getPlannerWindow('2035-01-01',[{date:'2035-01-02'}],'2035-01-01')!;
  items[3].difficulty='Easy';
  items[3].preparationLevel='Beginner';
  const network=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('offline'));
  const blob=await createStudyPlanPdfBlob({window,rows:[],summary:[],triage:allocateTriageDays(items,window.remaining)});
  expect(network).not.toHaveBeenCalled();
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loader=getDocument({data:new Uint8Array(await blob.arrayBuffer()),useSystemFonts:true});
  const page=await (await loader.promise).getPage(1);
  const text=(await page.getTextContent()).items.map(t=>'str' in t?t.str:'').join(' ');
  await loader.destroy();
  expect(text).toMatch(/Study Difficult Subjects - Day 1.*Physics.*Easy Subjects - Share Day 1.*Software Engineering.*Beginner.*Chemistry/);
  expect(text).not.toMatch(/\d+\.\d+ days|minutes|priority|\d+:\d+/i);
});
