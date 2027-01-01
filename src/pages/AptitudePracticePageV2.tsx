import { Link } from 'react-router-dom';
import { AptitudeFormulaSheet } from '../components/AptitudeFormulaSheet';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ArrowRight, Bookmark, BookOpen, Check, Clock3, ExternalLink, GraduationCap, Lightbulb, ListChecks, Star, Trophy } from 'lucide-react';
import { BackButton } from '../components/BackButton';
import { Button } from '../components/ui/Button';
import { APTITUDE_CATEGORIES, APTITUDE_TOPIC_BY_ID, APTITUDE_TOPICS, type AptitudeTopic } from '../data/aptitudeSyllabus';
import { APTITUDE_RESOURCE_BY_TOPIC } from '../data/aptitudeResources';
import { secondsRemaining } from '../services/aptitude/session';
import {
  getAptitudeAttempt, getDailyAptitudeChallenge, listAptitudeAttempts, listAptitudeBookmarks,
  listAptitudeMistakes, revealAptitudeAnswer, saveAptitudeResponse, startAptitudeAttempt, restoreAptitudeStart,
  submitAptitudeAttempt, submitDailyAptitudeChallenge, toggleAptitudeBookmark,
  type AptitudeAttempt, type AptitudeDifficulty, type AptitudePracticeMode, type AptitudeQuestion,
  type AptitudeResponse,
} from '../services/aptitude/aptitudeService';

type Section = 'overview'|'learn'|'practice'|'performance'|'mistakes'|'bookmarks'|'daily';
const sections: Array<[Section,string]> = [
  ['overview','Overview'],['learn','Learn'],['practice','Practice'],
  ['performance','Performance'],['mistakes','Mistake Notebook'],['bookmarks','Bookmarks'],
  ['daily','Daily Challenge'],
];
const inputClass='rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 dark:placeholder:text-slate-400 px-3 py-2.5 text-sm text-slate-800 dark:text-slate-200 focus:border-indigo-500 dark:focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-400';
const cardClass='rounded-2xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 p-5 shadow-sm';
const topicName=(id:string)=>APTITUDE_TOPIC_BY_ID.get(id)?.name||id;
const formatTime=(seconds:number)=>`${Math.floor(Math.max(0,seconds)/60)}:${String(Math.max(0,seconds)%60).padStart(2,'0')}`;
const statusFor=(accuracy:number)=>accuracy>=80?'Strong':accuracy>=60?'Good':'Needs practice';
const activeAttemptKey='studymate-aptitude-active-attempt';
const pendingStartKey='studymate-aptitude-pending-start';

export const AptitudePracticePage:React.FC=()=>{
  const [section,setSection]=useState<Section>('overview');
  const [categoryId,setCategoryId]=useState(APTITUDE_CATEGORIES[0].id);
  const [topicId,setTopicId]=useState(APTITUDE_CATEGORIES[0].topics[0].id);
  const [difficulty,setDifficulty]=useState<AptitudeDifficulty>('mixed');
  const [practiceMode,setPracticeMode]=useState<AptitudePracticeMode>('practice');
  const [durationMinutes,setDurationMinutes]=useState('30');
  const [attempt,setAttempt]=useState<AptitudeAttempt|null>(null);
  const [currentIndex,setCurrentIndex]=useState(0);
  const [reveals,setReveals]=useState<Record<string,{correctOption:number;explanation:string;isCorrect:boolean}>>({});
  const [attempts,setAttempts]=useState<AptitudeAttempt[]>([]);
  const [mistakes,setMistakes]=useState<Array<Record<string,unknown>>>([]);
  const [bookmarks,setBookmarks]=useState<AptitudeQuestion[]>([]);
  const [daily,setDaily]=useState<Record<string,unknown>|null>(null);
  const [dailyChoice,setDailyChoice]=useState<number|null>(null);
  const [dailyResult,setDailyResult]=useState<Record<string,unknown>|null>(null);
  const [loading,setLoading]=useState(false);
  const [startStatus,setStartStatus]=useState('');
  const renderStarted=useRef<number|null>(null);
  useEffect(()=>{
    if(!attempt||renderStarted.current===null)return;
    globalThis.performance.measure('aptitude-response-render',{start:renderStarted.current});
    renderStarted.current=null;
  },[attempt]);
  const [historyLoading,setHistoryLoading]=useState(true);
  const [error,setError]=useState('');
  const [saveError,setSaveError]=useState('');
  const [secondsLeft,setSecondsLeft]=useState(0);
  const questionStarted=useRef(Date.now());
  const timeSpentByQuestion=useRef<Record<string,number>>({});
  const submitLock=useRef(false);
  const beginLock=useRef(false);
  const autoSubmitStarted=useRef(false);
  const finishRef=useRef<(()=>Promise<void>)|null>(null);
  const failedWrites=useRef(new Map<string,AptitudeResponse>());
  const queued=useRef(new Map<string,AptitudeResponse>());
  const revealing=useRef(new Set<string>());
  // The RPC locks the attempt and updates only the specified answer.
  // Serialize revisions to one question without blocking unrelated questions.
  const pendingWrites=useRef(new Map<string,Promise<void>>());

  const historyRequest=useRef(0);
  const invalidateHistory=React.useCallback(()=>{historyRequest.current++},[]);
  const [panelLoading,setPanelLoading]=useState(false);
  const [bookmarksReady,setBookmarksReady]=useState(false);
  const refreshHistory=async()=>{
    const seq=++historyRequest.current;
    setHistoryLoading(true);setError('');
    try{
      const rows=await listAptitudeAttempts(100);
      if(seq===historyRequest.current)setAttempts(rows);
    }catch(e){
      if(seq===historyRequest.current)setError(e instanceof Error?e.message:'Could not load attempt history.');
    }finally{if(seq===historyRequest.current)setHistoryLoading(false)}
  };
  useEffect(()=>{
    let active=true;
    queueMicrotask(()=>{if(active)void refreshHistory()});
    return ()=>{active=false;invalidateHistory()};
  },[invalidateHistory]);

  // Load private panels on demand. Keep the bookmark list available during practice.
  const panel=attempt?.status==='in_progress'||(!attempt&&section==='practice')?'bookmarks':attempt?null:section;
  useEffect(()=>{
    if(panel!=='mistakes'&&panel!=='daily'&&panel!=='bookmarks'){setPanelLoading(false);return}
    let active=true;
    const controller=new AbortController();
    if(panel==='bookmarks')setBookmarksReady(false);
    if(panel==='daily'){setDailyResult(null);setDailyChoice(null)}
    setPanelLoading(true);
    queueMicrotask(async()=>{
      if(!active)return;
      try{
        if(panel==='mistakes'){
          const rows=await listAptitudeMistakes(controller.signal);
          if(active)setMistakes(rows);
        }else if(panel==='bookmarks'){
          const rows=await listAptitudeBookmarks(controller.signal);
          if(active){setBookmarks(rows);setBookmarksReady(true)}
        }else{
          const row=await getDailyAptitudeChallenge(controller.signal);
          if(active)setDaily(row);
        }
      }catch(e){if(active)setError(e instanceof Error?e.message:'Could not load this section.')}
      finally{if(active)setPanelLoading(false)}
    });
    return ()=>{active=false;controller.abort()};
  },[panel]);
  useEffect(()=>{
    let active=true;
    const resume=async()=>{
      if(!active)return;
      const activeId=sessionStorage.getItem(activeAttemptKey);
      const pending=sessionStorage.getItem(pendingStartKey);
      try{
        if(activeId){const restored=await getAptitudeAttempt(activeId);if(active)applyAttempt(restored);}
        else if(pending){const request=JSON.parse(pending) as Parameters<typeof startAptitudeAttempt>[0];const restored=await restoreAptitudeStart(request);if(!active)return;sessionStorage.removeItem(pendingStartKey);if(restored)applyAttempt(restored);}
      }catch(e){setError(e instanceof Error?e.message:'Could not restore your active attempt.');}
    };
    queueMicrotask(resume);
    return ()=>{active=false};
  // applyAttempt is intentionally stable for the first mount only.
  },[]);

  const applyAttempt=(restored:AptitudeAttempt)=>{
    setAttempt(restored);setCurrentIndex(0);setReveals({});setSaveError('');submitLock.current=false;
    questionStarted.current=Date.now();
    timeSpentByQuestion.current=Object.fromEntries(restored.responses.map((response)=>[response.questionId,response.timeSpentSeconds||0]));
    autoSubmitStarted.current=false;failedWrites.current.clear();queued.current.clear();pendingWrites.current.clear();
    if(restored.status==='in_progress'){
      sessionStorage.setItem(activeAttemptKey,restored.id);
      setSection('practice');
      setSecondsLeft(restored.expires_at?secondsRemaining(Date.parse(restored.expires_at),Date.now()):0);
    }else{
      sessionStorage.removeItem(activeAttemptKey);setSection('performance');
    }
  };

  const current=attempt?.questions[currentIndex];
  const responseById=useMemo(()=>new Map((attempt?.responses||[]).map((item)=>[item.questionId,item])),[attempt?.responses]);
  const answer=responseById.get(current?.id||'')?.selectedOption??null;
  const isRunning=attempt?.status==='in_progress';
  const deadline=attempt?.expires_at?Date.parse(attempt.expires_at):null;

  useEffect(()=>{
    if(!isRunning||!deadline)return;
    const tick=()=>{const left=secondsRemaining(deadline,Date.now());setSecondsLeft(left);if(left===0&&!autoSubmitStarted.current){autoSubmitStarted.current=true;void finishRef.current?.();}};
    tick();const timer=window.setInterval(tick,1000);return()=>window.clearInterval(timer);
  },[deadline,isRunning]);

  const enqueue=(attemptId:string,updated:AptitudeResponse)=>{
    const id=updated.questionId;
    const last=queued.current.get(id);
    if(last && last.selectedOption===updated.selectedOption && last.flagged===updated.flagged &&
      last.timeSpentSeconds===updated.timeSpentSeconds)return pendingWrites.current.get(id);
    queued.current.set(id,updated);
    const write=(pendingWrites.current.get(id)??Promise.resolve()).then(async()=>{
      if(queued.current.get(id)!==updated)return;
      try{
        await saveAptitudeResponse(attemptId,updated);
        failedWrites.current.delete(id);
        if(!failedWrites.current.size)setSaveError('');
      }catch(e){
        if(queued.current.get(id)!==updated)return;
        queued.current.delete(id);
        failedWrites.current.set(id,updated);
        setSaveError(e instanceof Error?e.message:'Your answer could not be saved.');
      }
    });
    pendingWrites.current.set(id,write);
    return write;
  };
  const retryWrites=()=>{
    if(attempt&&!submitLock.current)for(const response of failedWrites.current.values())void enqueue(attempt.id,response);
  };
  const saveAnswer=async(question:AptitudeQuestion,selectedOption:number|null,flagged:boolean)=>{
    if(!attempt||attempt.status!=='in_progress')return;
    const elapsed=Math.max(0,Math.floor((Date.now()-questionStarted.current)/1000));
    const total=Math.min(3600,(timeSpentByQuestion.current[question.id]||0)+elapsed);
    timeSpentByQuestion.current[question.id]=total;questionStarted.current=Date.now();
    const updated: AptitudeResponse={questionId:question.id,selectedOption,flagged,timeSpentSeconds:total};
    const existing=responseById.get(question.id);
    if(!existing || existing.selectedOption!==selectedOption || existing.flagged!==flagged || existing.timeSpentSeconds!==total)
      setAttempt((currentAttempt)=>currentAttempt?{...currentAttempt,responses:[...currentAttempt.responses.filter((r)=>r.questionId!==question.id),updated]}:currentAttempt);
    await enqueue(attempt.id,updated);
  };

  const begin=async(retryIds?:string[],retryTopics?:string[])=>{
    if(beginLock.current)return;
    beginLock.current=true;
    const count=retryIds?.length||5;
    const topics=retryIds?retryTopics||[topicId]:[topicId];
    const selectedDifficulty=retryIds?'mixed':difficulty;
    if(!Number.isInteger(count)||count<1||count>60){setError('Choose a whole-number question count from 1 to 60.');beginLock.current=false;return;}
    if(!topics.length){setError('Select at least one topic.');beginLock.current=false;return;}
    const request={requestId:crypto.randomUUID(),practiceMode,
      topicIds:topics,difficulty:selectedDifficulty,questionCount:count,
      durationSeconds:practiceMode==='timed'?Math.max(1,Number(durationMinutes)||1)*60:0,
      ...(retryIds?{questionIds:retryIds}:{})};
    setLoading(true);setError('');failedWrites.current.clear();queued.current.clear();pendingWrites.current.clear();timeSpentByQuestion.current={};
    try{
      sessionStorage.setItem(pendingStartKey,JSON.stringify(request));
      setStartStatus('Checking your session...');
      const created=await startAptitudeAttempt(request,setStartStatus);
      renderStarted.current=globalThis.performance.now();
      sessionStorage.removeItem(pendingStartKey);applyAttempt(created);
    }catch(e){setError(e instanceof Error?e.message:'Could not start the selected question set.');}
    finally{setStartStatus('');setLoading(false);beginLock.current=false;}
  };

  const finish=async()=>{
    if(!attempt||attempt.status!=='in_progress'||submitLock.current)return;
    submitLock.current=true;setLoading(true);setSaveError('');
    try{
      if(current&&(!deadline||Date.now()<deadline))await saveAnswer(current,answer,responseById.get(current.id)?.flagged||false);
      await Promise.all(pendingWrites.current.values());
      if(failedWrites.current.size && (!deadline||Date.now()<deadline))throw new Error('Retry saving unsaved answers before submitting.');
      const result=await submitAptitudeAttempt(attempt.id);applyAttempt(result);void refreshHistory();
    }catch(e){setSaveError(e instanceof Error?e.message:'The result could not be submitted. Retry submission.');submitLock.current=false;}
    finally{setLoading(false);}
  };
  finishRef.current=finish;

  const goTo=(index:number)=>{
    if(!attempt||submitLock.current)return;
    if(current&&attempt.status==='in_progress')void saveAnswer(current,answer,responseById.get(current.id)?.flagged||false);
    setCurrentIndex(Math.max(0,Math.min(attempt.questions.length-1,index)));questionStarted.current=Date.now();
  };
  const choose=async(index:number|null)=>{if(current&&!submitLock.current&&!revealing.current.has(current.id))await saveAnswer(current,index,responseById.get(current.id)?.flagged||false);};
  const reveal=async()=>{
    if(!attempt||!current||submitLock.current)return;
    if(revealing.current.has(current.id))return;
    revealing.current.add(current.id);
    try{
      await pendingWrites.current.get(current.id);
      if(failedWrites.current.has(current.id))return;
      const result=await revealAptitudeAnswer(attempt.id,current.id);setReveals((items)=>({...items,[current.id]:result}));}
    catch(e){setError(e instanceof Error?e.message:'Could not reveal the solution.');}
    finally{revealing.current.delete(current.id)}
  };
  const toggleBookmark=async(questionId:string)=>{
    const exists=bookmarks.some((item)=>item.id===questionId);
    try{await toggleAptitudeBookmark(questionId,exists);setBookmarks(await listAptitudeBookmarks());}
    catch(e){setError(e instanceof Error?e.message:'Could not update bookmarks.');}
  };

  const selectedResponses=(test:AptitudeAttempt)=>new Map(test.responses.map((item)=>[item.questionId,item.selectedOption]));
  const topicStats=useMemo(()=>{
    const stats=new Map<string,{total:number;correct:number}>();
    for(const test of attempts){const answers=selectedResponses(test);for(const question of test.questions){const group=stats.get(question.topicId)||{total:0,correct:0};group.total++;if(answers.get(question.id)===question.correctOption)group.correct++;stats.set(question.topicId,group);}}
    return Array.from(stats,([id,value])=>({id,...value,accuracy:value.total?Math.round(value.correct/value.total*100):0})).sort((a,b)=>a.accuracy-b.accuracy);
  },[attempts]);
  const totalAttempted=attempts.reduce((sum,item)=>sum+item.question_count,0);
  const totalCorrect=attempts.reduce((sum,item)=>sum+item.correct_count,0);
  const overallAccuracy=totalAttempted?Math.round(totalCorrect/totalAttempted*100):0;
  const practicedTopics=topicStats.length;
  const currentCategory=APTITUDE_CATEGORIES.find((item)=>item.id===categoryId)||APTITUDE_CATEGORIES[0];
  const currentTopic=APTITUDE_TOPIC_BY_ID.get(topicId) as AptitudeTopic|undefined;
  const attemptsList=attempts.slice(0,10);

  const showAttempt=(selected:AptitudeAttempt)=>{applyAttempt(selected);};
  const retryIncorrect=async(selected:AptitudeAttempt)=>{
    const choices=selectedResponses(selected);
    const ids=selected.questions.filter((q)=>choices.get(q.id)!=null&&choices.get(q.id)!==q.correctOption).map((q)=>q.id);
    if(!ids.length){setError('There are no incorrect answered questions to retry in this attempt.');return;}
    const topics=Array.from(new Set(selected.questions.filter((q)=>ids.includes(q.id)).map((q)=>q.topicId)));
    setDifficulty('mixed');await begin(ids,topics);
  };

  const overview=()=>{
    const weakest=topicStats.filter((x)=>x.accuracy<70).slice(0,3);
    return <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{[
        ['Questions attempted',totalAttempted,<ListChecks className="h-5 w-5"/>],
        ['Overall accuracy',`${overallAccuracy}%`,<Activity className="h-5 w-5"/>],
        ['Topics practised',`${practicedTopics}/${APTITUDE_TOPICS.length}`,<BookOpen className="h-5 w-5"/>],
      ].map(([label,value,icon])=><article key={String(label)} className={cardClass}><div className="flex items-center justify-between text-indigo-700 dark:text-indigo-200">{icon}<span className="text-xs font-semibold text-slate-700 dark:text-slate-300">{label}</span></div><p className="mt-3 text-2xl font-extrabold text-slate-900 dark:text-slate-100">{value}</p></article>)}</div>
      <div className="grid gap-5 lg:grid-cols-2"><section className={cardClass}><h2 className="font-bold text-slate-900 dark:text-slate-100">Recent performance</h2><div className="mt-4 space-y-3">{attemptsList.length?attemptsList.slice(0,6).map((item)=><div key={item.id}><div className="mb-1 flex justify-between text-xs"><span>Practice · {new Date(item.created_at).toLocaleDateString()}</span><strong>{item.accuracy}%</strong></div><div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-2 rounded-full bg-indigo-600" style={{width:`${item.accuracy}%`}}/></div></div>):<p className="text-sm text-slate-700 dark:text-slate-300">Complete a practice set to start your progress chart.</p>}</div></section>
        <section className={cardClass}><h2 className="font-bold text-slate-900 dark:text-slate-100">Recommended next</h2>{weakest.length?<div className="mt-3 space-y-2">{weakest.map((item)=><button key={item.id} type="button" onClick={()=>{const topic=APTITUDE_TOPIC_BY_ID.get(item.id);if(topic){setCategoryId(topic.categoryId);setTopicId(topic.id);setSection('practice');}}} className="flex w-full items-center justify-between rounded-xl bg-amber-50 dark:bg-amber-950 px-3 py-3 text-left"><span><strong className="block text-sm">{topicName(item.id)}</strong><span className="text-xs text-slate-700 dark:text-slate-300">{item.accuracy}% from {item.total} questions</span></span><span className="text-xs font-bold text-amber-800 dark:text-amber-200">Practice</span></button>)}</div>:<p className="mt-3 text-sm text-slate-700 dark:text-slate-300">{topicStats.length?'Your practiced topics are at 70% or above. Keep building consistency.':'Recommendations will use your real attempt results after you practice.'}</p>}</section></div>
      {renderRecentAttempts()}
    </div>;
  };

  const renderRecentAttempts=()=> <section className={cardClass}><div className="flex items-center justify-between"><div><h2 className="font-bold text-slate-900 dark:text-slate-100">Recent attempts</h2><p className="text-xs text-slate-700 dark:text-slate-300">Private to your account</p></div><button type="button" onClick={()=>void refreshHistory()} className="text-xs font-semibold text-indigo-700 dark:text-indigo-200 underline">Refresh</button></div>{historyLoading?<p className="mt-3 text-sm text-slate-700 dark:text-slate-300">Loading attempts…</p>:attempts.length===0?<p className="mt-3 text-sm text-slate-700 dark:text-slate-300">No completed attempts yet.</p>:<div className="mt-3 divide-y divide-slate-100 dark:divide-slate-600">{attemptsList.map((item)=><button key={item.id} type="button" onClick={()=>showAttempt(item)} className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800"><span><strong className="block text-sm text-slate-800 dark:text-slate-200">Topic practice · {item.question_count} questions</strong><span className="text-xs text-slate-700 dark:text-slate-300">{item.topic_ids.slice(0,3).map(topicName).join(', ')} · {new Date(item.created_at).toLocaleString()}</span></span><strong className="shrink-0 text-sm text-indigo-700 dark:text-indigo-200">{item.correct_count}/{item.question_count} · {item.accuracy}%</strong></button>)}</div>}</section>;

  const learn=()=> <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(230px,.75fr)_minmax(0,1.6fr)]">
    <div className="min-w-0 space-y-3"><h2 className="text-sm font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300">Categories</h2>{APTITUDE_CATEGORIES.map((item)=><button key={item.id} type="button" onClick={()=>{setCategoryId(item.id);setTopicId(item.topics[0].id);}} className={'w-full rounded-xl border p-4 text-left '+(categoryId===item.id?'border-indigo-300 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-950':'border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-400')}><span className="flex justify-between gap-2"><strong className="min-w-0 break-words text-sm text-slate-900 dark:text-slate-100">{item.name}</strong><span className="shrink-0 text-xs text-slate-700 dark:text-slate-300">{item.topics.length} topics</span></span><span className="mt-1 block text-xs text-slate-700 dark:text-slate-300">{item.description}</span></button>)}<div className={cardClass+' min-w-0'}><h3 className="font-bold">Topics</h3><div className="mt-3 max-h-[420px] space-y-2 overflow-y-auto overflow-x-hidden pr-1">{currentCategory.topics.map((item)=>{const resources=APTITUDE_RESOURCE_BY_TOPIC.get(item.id)??[];return <div key={item.id} className={'grid min-w-0 gap-2 rounded-xl border border-slate-100 dark:border-slate-600 p-3 '+(topicId===item.id?'bg-indigo-50 dark:bg-indigo-950':'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800')}><button type="button" onClick={()=>setTopicId(item.id)} aria-current={topicId===item.id?'true':undefined} className={'block w-full min-w-0 break-words rounded-lg py-1 text-left text-sm '+(topicId===item.id?'font-semibold text-indigo-900 dark:text-indigo-100':'text-slate-700 dark:text-slate-200')}>{item.name}</button>{resources[0]&&<a href={resources[0].url} target="_blank" rel="noopener noreferrer" aria-label={'Learn '+item.name+' at '+resources[0].name} className="inline-flex w-fit max-w-full items-center rounded-md border border-indigo-200 dark:border-indigo-400 px-2.5 py-1.5 text-left text-xs font-semibold text-indigo-700 dark:text-indigo-200 [overflow-wrap:anywhere] hover:bg-indigo-50 dark:hover:bg-indigo-950">Learn at <span className="ml-1 text-slate-700 dark:text-slate-300">{resources[0].name}</span></a>}</div>})}</div></div></div>
    {currentTopic&&<article className={cardClass+' min-w-0 space-y-5 text-slate-900 dark:text-slate-100'}><div><p className="text-xs font-bold uppercase text-indigo-700 dark:text-indigo-300">{currentTopic.categoryName}</p><h2 className="text-2xl font-extrabold">{currentTopic.name}</h2></div>{currentTopic.categoryId==='quantitative'?<AptitudeFormulaSheet topicId={currentTopic.id}/>:<><div><p className="mt-2 text-sm leading-6 text-slate-700 dark:text-slate-300">{currentTopic.introduction}</p></div><section><h3 className="font-bold">Core concepts</h3><p className="mt-1 text-sm leading-6 text-slate-700 dark:text-slate-200">{currentTopic.concepts}</p></section><section><h3 className="font-bold">Important rules and formulas</h3><p className="mt-1 rounded-lg bg-indigo-50 dark:bg-indigo-950 px-3 py-2 font-mono text-sm">{currentTopic.formulas}</p></section><section><h3 className="font-bold">Problem-solving method</h3><p className="mt-1 text-sm leading-6">{currentTopic.methods}</p><p className="mt-2 text-sm"><strong>Shortcut:</strong> {currentTopic.shortcut}</p></section><section className="rounded-xl bg-slate-50 dark:bg-slate-800 p-4"><h3 className="font-bold">Worked example</h3><p className="mt-2 text-sm font-semibold">{currentTopic.examplePrompt}</p><ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">{currentTopic.exampleSteps.map((step,index)=><li key={index}>{step}</li>)}</ol>{currentTopic.exampleAnswer&&<p className="mt-2 text-sm font-bold text-indigo-800 dark:text-indigo-200">Answer: {currentTopic.exampleAnswer}</p>}</section><section className="grid gap-3 sm:grid-cols-2"><div><h3 className="font-bold">Common mistake</h3><p className="mt-1 text-sm">{currentTopic.commonMistakes}</p></div><div><h3 className="font-bold">Placement tip</h3><p className="mt-1 text-sm">{currentTopic.placementTip}</p></div></section></>}
      {(APTITUDE_RESOURCE_BY_TOPIC.get(currentTopic.id)??[]).length>0&&<section aria-label={'Learning resources for '+currentTopic.name} className="rounded-xl border border-indigo-100 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-950 p-4"><h3 className="font-bold text-indigo-950 dark:text-indigo-100">Learn this topic</h3><ul className="mt-3 space-y-2">{APTITUDE_RESOURCE_BY_TOPIC.get(currentTopic.id)!.map((resource)=><li key={resource.url} className="flex flex-wrap items-baseline justify-between gap-2"><a href={resource.url} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-indigo-800 dark:text-indigo-200 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-950 dark:hover:text-indigo-100">{resource.name}<ExternalLink className="ml-1 inline h-3.5 w-3.5" aria-hidden="true"/></a><span className="text-xs text-slate-700 dark:text-slate-300">{resource.description}</span></li>)}</ul></section>}
      <div className="flex justify-end border-t border-slate-100 dark:border-slate-600 pt-4"><Button variant="outline" onClick={()=>setSection('practice')}>Practice this topic</Button></div></article>}
  </div>;

  const setup=()=>{
    return <section className={cardClass+' space-y-5'}>
      <div><h2 className="text-xl font-bold">Topic practice</h2><p className="mt-1 text-sm text-slate-700 dark:text-slate-300">Fresh questions are selected from the reviewed Aptitude bank when available, with AI generation filling any missing questions.</p></div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1"><span className="block text-xs font-semibold">Category</span><select className={inputClass+' w-full'} value={categoryId} onChange={(e)=>{const next=APTITUDE_CATEGORIES.find((item)=>item.id===e.target.value)!;setCategoryId(next.id);setTopicId(next.topics[0].id);}}>{APTITUDE_CATEGORIES.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="space-y-1"><span className="block text-xs font-semibold">Topic</span><select className={inputClass+' w-full'} value={topicId} onChange={(e)=>setTopicId(e.target.value)}>{currentCategory.topics.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
      <fieldset><legend className="text-xs font-semibold">Practice mode</legend><div className="mt-2 grid gap-2 sm:grid-cols-3">{[['learning','Learning · hints and answer reveal'],['practice','Practice · review after submission'],['timed','Timed · countdown and auto-submit']].map(([value,label])=><button key={value} type="button" aria-pressed={practiceMode===value} onClick={()=>setPracticeMode(value as AptitudePracticeMode)} className={'rounded-xl border p-3 text-left text-sm '+(practiceMode===value?'border-indigo-500 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-900':'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800')}>{label}</button>)}</div></fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <div aria-label="Question count" className="self-center"><p className="text-xs font-semibold text-slate-700 dark:text-slate-200">Question count</p><p className="mt-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 py-3 text-sm font-semibold text-slate-800 dark:text-slate-200">5 Questions per Practice</p></div>
        <fieldset><legend className="text-xs font-semibold">Difficulty</legend><div className="mt-2 flex flex-wrap gap-2">{['easy','medium','hard','mixed'].map((level)=><button key={level} type="button" aria-pressed={difficulty===level} onClick={()=>setDifficulty(level as AptitudeDifficulty)} className={'rounded-lg border px-3 py-2 text-sm capitalize '+(difficulty===level?'border-indigo-500 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-900':'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800')}>{level}</button>)}</div></fieldset>
      </div>
      {practiceMode==='timed'&&<div className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 dark:bg-slate-800 p-4"><label className="space-y-1"><span className="block text-xs font-semibold">Practice duration</span><select className={inputClass} value={durationMinutes} onChange={(e)=>setDurationMinutes(e.target.value)}>{[10,15,20,30,45,60,90,120].map((value)=><option key={value} value={value}>{value} minutes</option>)}</select></label><span className="text-xs text-slate-700 dark:text-slate-300">The server checks the deadline when answers are saved and the practice is submitted.</span></div>}
      {error&&<p role="alert" className="text-sm text-rose-700 dark:text-rose-200">{error}</p>}
      {startStatus&&<p role="status" className="text-sm font-medium text-indigo-700 dark:text-indigo-200">{startStatus}</p>}
      <div className="flex flex-wrap justify-between gap-3"><Button variant="outline" onClick={()=>setSection('learn')} leftIcon={<BookOpen className="h-4 w-4"/>}>Browse guides</Button><Button isLoading={loading} disabled={loading} onClick={()=>void begin()} leftIcon={<ListChecks className="h-4 w-4"/>}>Start 5-question practice</Button></div>
      {currentTopic&&!loading&&<section className="border-t border-slate-200 dark:border-slate-600 pt-4">
        <h3 className="font-bold">Solve More Questions</h3>
        <p className="mb-3 text-sm text-slate-700 dark:text-slate-300">Choose the question count and difficulty for {currentTopic.name}. Contests use the timed mock test.</p>
        <div className="flex flex-wrap gap-3">
          {(['quiz','mock-test'] as const).map(mode=><Link key={mode}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
            to={'/modules/'+mode+'?aptitude='+encodeURIComponent(currentTopic.id)}>
            {mode==='quiz'?'Create Quiz':'Create Contest'}
          </Link>)}
        </div>
      </section>}
    </section>;
  };

  const run=()=>{
    if(!attempt||!current)return null;
    const revealed=reveals[current.id];
    const finalAnswer=current.correctOption;
    const answerAvailable=attempt.status==='submitted'&&finalAnswer!==undefined;
    const progress=Math.round((currentIndex+1)/attempt.question_count*100);
    const isLearning=attempt.practice_mode==='learning'&&attempt.status==='in_progress';
    const completed=attempt.status==='submitted';
    return <section className={cardClass+' space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase text-indigo-700 dark:text-indigo-200">{attempt.practice_mode||'practice'} mode · Question {currentIndex+1} of {attempt.question_count}</p><p className="text-xs text-slate-700 dark:text-slate-300">{topicName(current.topicId)} · {current.difficulty}</p></div>{deadline&&attempt.status==='in_progress'&&<span className={'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-bold '+(secondsLeft<=60?'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-200':'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200')}><Clock3 className="h-4 w-4"/>{formatTime(secondsLeft)}</span>}</div>
      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-2 rounded-full bg-indigo-600 transition-all" style={{width:`${progress}%`}}/></div>
      <div className="flex items-start justify-between gap-3"><h2 className="text-lg font-bold leading-7 text-slate-900 dark:text-slate-100">{current.question}</h2><button type="button" title="Bookmark question" disabled={!bookmarksReady} onClick={()=>void toggleBookmark(current.id)} className={'rounded-lg border p-2 '+(bookmarks.some((item)=>item.id===current.id)?'border-amber-300 dark:border-amber-400 bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-200':'border-slate-200 dark:border-slate-600 text-slate-700 dark:text-slate-300')}><Bookmark className="h-4 w-4"/></button></div>
      <div className="grid gap-2">{current.options.map((option,index)=>{const correct=(revealed?.correctOption??finalAnswer)===index&&(revealed!==undefined||answerAvailable);const wrong=(revealed?.isCorrect===false&&answer===index)||(answerAvailable&&answer===index&&!correct);return <button key={index} disabled={loading||completed||Boolean(revealed)} type="button" onClick={()=>void choose(index)} className={'rounded-xl border px-4 py-3 text-left text-sm '+(correct?'border-emerald-400 dark:border-emerald-400 bg-emerald-50 dark:bg-emerald-950 text-emerald-900 dark:text-emerald-100':wrong?'border-rose-400 dark:border-rose-400 bg-rose-50 dark:bg-rose-950 text-rose-900 dark:text-rose-100':answer===index?'border-indigo-500 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-900':'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800')}><strong className="mr-2">{String.fromCharCode(65+index)}.</strong>{option}</button>;})}</div>
      {isLearning&&current.hint&&<details className="rounded-xl bg-amber-50 dark:bg-amber-950 p-3 text-sm"><summary className="flex cursor-pointer items-center gap-2 font-semibold text-amber-900 dark:text-amber-100"><Lightbulb className="h-4 w-4"/>Show hint</summary><p className="mt-2 text-amber-900 dark:text-amber-100">{current.hint}</p></details>}
      {(revealed||answerAvailable)&&<div className="rounded-xl bg-emerald-50 dark:bg-emerald-950 p-4 text-sm text-emerald-950 dark:text-emerald-100"><strong>{(revealed?.isCorrect??(answer===finalAnswer))?'Correct':'Review the solution'}</strong><p className="mt-1 leading-6">{revealed?.explanation||current.explanation}</p></div>}
      {saveError&&<div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm text-rose-700 dark:text-rose-200"><span>{saveError}</span><Button size="sm" variant="outline" disabled={loading} onClick={retryWrites}>Retry saving answer</Button></div>}
      <div className="flex flex-wrap justify-between gap-3 border-t border-slate-100 dark:border-slate-600 pt-4"><Button variant="outline" disabled={currentIndex===0} onClick={()=>void goTo(currentIndex-1)} leftIcon={<ArrowLeft className="h-4 w-4"/>}>Previous</Button><div className="flex flex-wrap gap-2">{isLearning&&!revealed&&<Button variant="secondary" disabled={answer===null||loading} onClick={()=>void reveal()}>Check answer</Button>}{currentIndex<attempt.question_count-1?<Button onClick={()=>void goTo(currentIndex+1)} rightIcon={<ArrowRight className="h-4 w-4"/>}>Next</Button>:attempt.status==='in_progress'?<Button isLoading={loading} onClick={()=>void finish()}>Finish practice</Button>:<Button variant="outline" onClick={()=>{setAttempt(null);setSection('practice');}}>New practice</Button>}{secondsLeft===0&&attempt.expires_at&&<Button isLoading={loading} onClick={()=>void finish()}>Retry automatic submission</Button>}</div></div>
    </section>;
  };

  const renderResult=()=>{
    if(!attempt||attempt.status!=='submitted')return null;
    const incorrect=attempt.questions.filter((q)=>{const choice=responseById.get(q.id)?.selectedOption;return choice!=null&&choice!==q.correctOption;});
    return <div className="space-y-5"><section className={cardClass}><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase text-indigo-700 dark:text-indigo-200">Practice result</p><h2 className="text-2xl font-extrabold">{attempt.correct_count} / {attempt.question_count} correct</h2><p className="text-sm text-slate-700 dark:text-slate-300">{attempt.accuracy}% accuracy · {formatTime(attempt.time_taken_seconds)} elapsed · {attempt.question_count?formatTime(Math.round(attempt.time_taken_seconds/attempt.question_count))+' average per question':''}</p></div><div className="flex gap-2"><Button variant="outline" onClick={()=>void retryIncorrect(attempt)} disabled={!incorrect.length}>Retry incorrect ({incorrect.length})</Button><Button variant="outline" onClick={()=>{setAttempt(null);setSection('overview');}}>Done</Button></div></div><div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">{[['Total',attempt.question_count],['Answered',attempt.correct_count+attempt.incorrect_count],['Correct',attempt.correct_count],['Incorrect',attempt.incorrect_count],['Unanswered',attempt.unanswered_count]].map(([label,value])=><div key={String(label)} className="rounded-xl bg-slate-50 dark:bg-slate-800 p-3"><p className="text-xs text-slate-700 dark:text-slate-300">{label}</p><strong className="text-lg">{value}</strong></div>)}</div></section>
      <section className="grid gap-4 md:grid-cols-3">{(['categoryId','topicId','difficulty'] as const).map((key)=>{const groups=new Map<string,{total:number;correct:number}>();for(const q of attempt.questions){const group=groups.get(q[key])||{total:0,correct:0};group.total++;if(responseById.get(q.id)?.selectedOption===q.correctOption)group.correct++;groups.set(q[key],group);}return <article key={key} className={cardClass}><h3 className="font-bold">By {key==='categoryId'?'category':key==='topicId'?'topic':'difficulty'}</h3><div className="mt-3 space-y-3">{Array.from(groups,([id,value])=><div key={id}><div className="mb-1 flex justify-between gap-2 text-xs"><span>{key==='topicId'?topicName(id):key==='categoryId'?APTITUDE_CATEGORIES.find((item)=>item.id===id)?.name||id:id}</span><strong>{value.correct}/{value.total}</strong></div><div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-2 rounded-full bg-indigo-600" style={{width:`${value.total?value.correct/value.total*100:0}%`}}/></div></div>)}</div></article>;})}</section>
      <section className={cardClass}><h3 className="font-bold">Answer review</h3><div className="mt-3 space-y-3">{attempt.questions.map((q,index)=>{const selected=responseById.get(q.id)?.selectedOption;return <article key={q.id} className="rounded-xl border border-slate-200 dark:border-slate-600 p-4"><p className="text-xs font-bold text-indigo-700 dark:text-indigo-200">Question {index+1} · {topicName(q.topicId)} · {q.difficulty}</p><p className="mt-2 text-sm font-semibold">{q.question}</p><p className="mt-2 text-xs text-slate-700 dark:text-slate-300">Your answer: {selected==null?'Unattempted':q.options[selected]}</p><p className="mt-1 text-xs font-semibold text-emerald-800 dark:text-emerald-200">Correct answer: {q.options[q.correctOption!]}</p><p className="mt-2 text-sm leading-6 text-slate-700 dark:text-slate-200">{q.explanation}</p></article>;})}</div></section></div>;
  };

  const performance=()=> <div className="space-y-5">{renderRecentAttempts()}<section className={cardClass}><h2 className="font-bold">Topic performance</h2>{topicStats.length?<div className="mt-4 space-y-3">{topicStats.map((item)=><div key={item.id}><div className="mb-1 flex justify-between gap-2 text-xs"><span>{topicName(item.id)}</span><span>{item.accuracy}% · {item.total} questions · {statusFor(item.accuracy)}</span></div><div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className={'h-2 rounded-full '+(item.accuracy>=80?'bg-emerald-500':item.accuracy>=60?'bg-indigo-500':'bg-amber-500')} style={{width:`${item.accuracy}%`}}/></div></div>)}</div>:<p className="mt-3 text-sm text-slate-700 dark:text-slate-300">Topic analytics appear after completed attempts.</p>}</section></div>;

  const notebook=()=> <section className={cardClass}><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">Mistake Notebook</h2><p className="mt-1 text-xs text-slate-700 dark:text-slate-300">Incorrect answered questions from submitted attempts.</p></div>{mistakes.length>0&&<Button size="sm" variant="outline" onClick={()=>void retryIncorrect({id:'mistake-retry',user_id:'',topic_ids:[],difficulty:'mixed',question_count:mistakes.length,correct_count:0,incorrect_count:0,unanswered_count:0,score:0,accuracy:0,time_taken_seconds:0,questions:mistakes.map((item)=>({id:String(item.questionId),topicId:String(item.topicId),categoryId:String(item.categoryId),difficulty:item.difficulty as AptitudeQuestion['difficulty'],question:String(item.question),options:item.options as AptitudeQuestion['options'],correctOption:Number(item.correctOption),explanation:String(item.explanation)})),responses:mistakes.map((item)=>({questionId:String(item.questionId),selectedOption:Number(item.selectedOption),flagged:false})),created_at:new Date().toISOString(),status:'submitted',practice_mode:'practice',duration_seconds:0,expires_at:null})}>Retry notebook mistakes</Button>}</div>{mistakes.length?<div className="mt-4 space-y-3">{mistakes.map((item,index)=><article key={`${String(item.attemptId)}-${String(item.questionId)}-${index}`} className="rounded-xl border p-4"><p className="text-xs font-bold text-indigo-700 dark:text-indigo-200">{topicName(String(item.topicId))} · {String(item.difficulty)}</p><p className="mt-2 text-sm font-semibold">{String(item.question)}</p><p className="mt-2 text-xs text-rose-700 dark:text-rose-200">Your answer: {item.selectedOption==null?'Unanswered':(item.options as string[])[Number(item.selectedOption)]}</p><p className="mt-1 text-xs font-semibold text-emerald-800 dark:text-emerald-200">Correct: {(item.options as string[])[Number(item.correctOption)]}</p><p className="mt-2 text-sm">{String(item.explanation)}</p></article>)}</div>:<p className="mt-4 text-sm text-slate-700 dark:text-slate-300">No mistakes saved. Incorrect answers will appear here after test submission.</p>}</section>;

  const bookmarkList=()=> <section className={cardClass}><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-bold">Bookmarked questions</h2>{bookmarks.length>0&&<Button size="sm" variant="outline" onClick={()=>{const topics=Array.from(new Set(bookmarks.map((q)=>q.topicId)));setDifficulty('mixed');setSection('practice');void begin(bookmarks.map((q)=>q.id),topics);}}>Practice bookmarks</Button>}</div>{bookmarks.length?<div className="mt-4 space-y-3">{bookmarks.map((q)=><article key={q.id} className="rounded-xl border p-4"><div className="flex justify-between gap-3"><div><p className="text-xs text-indigo-700 dark:text-indigo-200">{topicName(q.topicId)} · {q.difficulty}</p><p className="mt-1 text-sm font-semibold">{q.question}</p></div><button aria-label="Remove bookmark" onClick={()=>void toggleBookmark(q.id)} className="text-amber-700 dark:text-amber-200"><Star className="h-4 w-4 fill-current"/></button></div><ol className="mt-2 list-[upper-alpha] pl-5 text-xs">{q.options.map((option,index)=><li key={index}>{option}</li>)}</ol></article>)}</div>:<p className="mt-4 text-sm text-slate-700 dark:text-slate-300">Bookmark a question during practice or from a result review to keep it here.</p>}</section>;

  const dailyView=()=>{
    const item=daily as {attempted?:boolean;selectedOption?:number;isCorrect?:boolean;question?:AptitudeQuestion}|null;
    const question=item?.question;
    if(!question)return <section className={cardClass}><h2 className="font-bold">Daily Challenge</h2><p className="mt-3 text-sm text-slate-700 dark:text-slate-300">{historyLoading?'Loading today’s challenge…':'The daily challenge is unavailable. Refresh to try again.'}</p></section>;
    const already=item?.attempted||dailyResult;
    return <section className={cardClass}><div className="flex items-center gap-2 text-indigo-700 dark:text-indigo-200"><Trophy className="h-5 w-5"/><h2 className="font-bold text-slate-900 dark:text-slate-100">Daily Challenge</h2></div><p className="mt-2 text-xs text-slate-700 dark:text-slate-300">One question per day · {topicName(question.topicId)}</p><h3 className="mt-4 font-semibold">{question.question}</h3><div className="mt-3 grid gap-2">{question.options.map((option,index)=><button key={index} type="button" disabled={Boolean(already)} onClick={()=>setDailyChoice(index)} className={'rounded-xl border px-4 py-3 text-left text-sm '+(dailyChoice===index?'border-indigo-500 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-900':'border-slate-200 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800')}>{option}</button>)}</div>{already&&<div className="mt-4 rounded-xl bg-emerald-50 dark:bg-emerald-950 p-4 text-sm"><strong>{(dailyResult?.isCorrect??item?.isCorrect)?'Correct':'Challenge completed'}</strong><p className="mt-1">{String(dailyResult?.explanation||question.explanation||'Your answer has been recorded for today.')}</p></div>}{!already&&<Button className="mt-4" disabled={dailyChoice===null||loading} onClick={async()=>{if(dailyChoice===null)return;setLoading(true);try{const result=await submitDailyAptitudeChallenge(dailyChoice);setDailyResult(result);setDaily({...item,attempted:true,selectedOption:dailyChoice,isCorrect:result.isCorrect,question:{...question,correctOption:result.correctOption,explanation:result.explanation}});}catch(e){setError(e instanceof Error?e.message:'Could not submit the challenge.');}finally{setLoading(false);}}}>Submit answer</Button>}</section>;
  };

  const body=attempt?(attempt.status==='submitted'?renderResult():run()):section==='overview'?overview():section==='learn'?learn():section==='practice'?setup():section==='performance'?performance():section==='mistakes'?notebook():section==='bookmarks'?bookmarkList():dailyView();

  return <div className="mx-auto max-w-6xl space-y-6 text-slate-900 dark:text-slate-100 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-indigo-500 [&_button:disabled]:cursor-not-allowed">
      <div className="flex items-center justify-between gap-3"><BackButton fallback="/dashboard" label="Dashboard"/><span className="rounded-full border border-indigo-200 dark:border-indigo-400 bg-indigo-50 dark:bg-indigo-950 px-3 py-1 text-xs font-semibold text-indigo-700 dark:text-indigo-200">{APTITUDE_TOPICS.length} topics · {attempts.length} saved attempts</span></div>
    <header className="rounded-3xl bg-gradient-to-r from-indigo-700 to-violet-700 p-6 text-white sm:p-8"><div className="flex items-start gap-4"><GraduationCap className="mt-1 h-8 w-8 shrink-0"/><div><h1 className="text-2xl font-extrabold sm:text-3xl">Aptitude Practice</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-indigo-100">Learn from trusted external resources, then practise with fresh topic-wise questions and track your progress.</p></div></div></header>
    {!attempt&&<nav className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 p-1" aria-label="Aptitude sections">{sections.map(([key,label])=><button key={key} type="button" onClick={()=>{setSection(key);setError('');}} className={'shrink-0 rounded-lg px-3 py-2.5 text-xs font-semibold '+(section===key?'bg-indigo-600 text-white':'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800')}>{label}</button>)}</nav>}
    {error&&<p role="alert" className="rounded-xl bg-rose-50 dark:bg-rose-950 p-3 text-sm text-rose-800 dark:text-rose-200">{error}</p>}
    {panelLoading && !attempt && section!=='practice'?<p role="status">Loading section...</p>:body}
    {attempt?.status==='in_progress'&&<p className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300"><Check className="h-4 w-4 text-emerald-700 dark:text-emerald-300"/>Answers save as you work. You can safely refresh and resume this attempt.</p>}
  </div>;
};
