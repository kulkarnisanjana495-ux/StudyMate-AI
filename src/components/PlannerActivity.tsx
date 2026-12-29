import React, {useEffect,useState} from 'react';
import {normalizeExamSubjectKey, type Exam, type StudyTask, type StudyUnderstanding} from '../lib/examPreparation';
import {assessments, countdown, progressOf} from '../lib/plannerActivity';
import {Button} from './ui/Button';

const panel='mt-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200';
const title='text-lg font-bold text-slate-900 dark:text-white';

export function Assessment({task,busy,error,cancel,confirm}: {
  task: StudyTask; busy:boolean; error:string; cancel:()=>void; confirm:(value:StudyUnderstanding)=>void;
}) {
  const [answer,setAnswer]=useState<StudyUnderstanding>();
  const ref=React.useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=ref.current!; el.showModal(); return ()=>el.close();},[]);
  return <dialog ref={ref} aria-labelledby="assessment-title" onCancel={e=>{e.preventDefault();if(!busy)cancel();}}
    className="m-auto w-[94vw] max-w-lg rounded-2xl bg-white p-5 text-slate-800 backdrop:bg-slate-950/60 dark:bg-slate-900 dark:text-slate-200">
    <h2 id="assessment-title" className={title}>Study Completion Assessment</h2>
    <p className="my-2 font-semibold text-indigo-600 dark:text-indigo-300">{task.subject}</p>
    <fieldset disabled={busy}>
      <legend>How well have you understood the concepts after completing today's preparation?</legend>
      {(Object.keys(assessments) as StudyUnderstanding[]).map(key=><label key={key} className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-slate-300 p-3 text-sm dark:border-slate-700">
        <input className="mt-1" type="radio" name="assessment" required checked={answer===key} onChange={()=>setAnswer(key)}/>
        <span><strong className="block">{assessments[key][0]}</strong>{assessments[key][1]}</span>
      </label>)}
    </fieldset>
    {error && <p role="alert" className="mt-3 text-rose-600 dark:text-rose-300">{error}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-2">
      <Button variant="outline" disabled={busy} onClick={cancel}>Cancel</Button>
      <Button disabled={!answer} isLoading={busy} onClick={()=>answer && confirm(answer)}>Confirm Completion</Button>
    </div>
  </dialog>;
}

function Stats({tasks}:{tasks:StudyTask[]}) {
  const p=progressOf(tasks);
  return <div className="mt-1">
    <div className="flex flex-wrap justify-between gap-2 text-xs">
      <span>{p.total} total</span><span>{p.completed} completed</span><span>{p.pending} pending</span><span>{p.missed} missed</span><strong>{p.percent}%</strong>
    </div>
    <progress aria-label="Completion percentage" className="mt-2 h-2 w-full accent-indigo-600" max={100} value={p.percent}/>
  </div>;
}

export function DailyProgress({tasks,exams,today,actions}:{tasks:StudyTask[];exams:Exam[];today:string;actions:(t:StudyTask)=>React.ReactNode}) {
  const current=tasks.filter(t=>t.date===today);
  const done=progressOf(current).completed;
  return <>
    <section className={panel}>
      <h3 className={title}>Today's Study</h3>
      {current.length ? <p role="status">{done} of {current.length} subjects completed. {done===current.length && 'All done for today!'}</p> : <p>No subjects assigned today.</p>}
      {current.map(task=>{
        const exam=exams.find(e=>e.id===task.examId);
        return <div key={task.id} className="flex flex-wrap items-center gap-2">
          <strong>{task.subject}</strong>
          <span className="rounded-full bg-indigo-50 px-2 py-1 text-xs text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">{exam?.difficulty}</span>
          <span>{exam?.preparationLevel}</span><span className="capitalize">{task.status}</span>
          {actions(task)}
        </div>;
      })}
    </section>
    <section className={panel}>
      <h3 className={title}>Preparation Progress</h3>
      <div className="rounded-xl bg-indigo-50 p-3 dark:bg-indigo-950"><Stats tasks={tasks}/></div>
      <div className="grid gap-3 md:grid-cols-2">
        {exams.map(exam=><div key={exam.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <strong>{exam.subject}</strong> · {exam.preparationLevel}
          <Stats tasks={tasks.filter(t=>normalizeExamSubjectKey(t.subject)===normalizeExamSubjectKey(exam.subject))}/>
        </div>)}
      </div>
    </section>
  </>;
}

export function Countdown({exams,today}:{exams:Exam[];today:string}) {
  return <section className={panel}><h3 className={title}>Examination Countdown</h3>
    {[...exams].sort((a,b)=>a.date.localeCompare(b.date)).map(e=><div key={e.id} className="flex flex-wrap justify-between gap-2">
      <div><strong>{e.subject}</strong> · {e.date}<p className="text-xs">{e.difficulty} · {e.preparationLevel}</p></div>
      <span>{e.completed ? 'Exam completed' : countdown(e.date,today)}</span>
    </div>)}
  </section>;
}

