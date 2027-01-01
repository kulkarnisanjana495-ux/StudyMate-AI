import {LiveQuizArenaAttemptPage} from '../src/pages/LiveQuizArenaAttemptPage';
// @vitest-environment jsdom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {test,vi,expect,afterEach} from 'vitest';
import {QuizMockPage} from '../src/pages/QuizMockPage';
import {AptitudePracticePage} from '../src/pages/AptitudePracticePageV2';
import {SharedStudy} from '../src/components/rag/StudyAnswer';

const mocks=vi.hoisted(()=>({generate:vi.fn(),history:vi.fn(),read:vi.fn(),write:vi.fn()}));
vi.mock('../src/hooks/useAuth',()=>({useAuth:()=>({user:{id:'student-b'}})}));
vi.mock('../src/services/quizMock/quizMockService',()=>({createQuizMock:mocks.generate,getQuizMockHistory:mocks.history}));
vi.mock('../src/services/aptitude/aptitudeService',()=>({
  listAptitudeAttempts:async()=>[],listAptitudeBookmarks:async()=>[],listAptitudeMistakes:async()=>[],getDailyAptitudeChallenge:async()=>null,
}));
vi.mock('../src/services/pdfLearning/questionService',()=>({editSharedTurn:mocks.write}));
vi.mock('../src/lib/supabase',()=>({supabase:{removeChannel:vi.fn(),rpc:mocks.read,auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}));
const mount=async(element:React.ReactNode)=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const container=document.body.appendChild(document.createElement('div'));
  const root=createRoot(container);
  await act(async()=>root.render(element));
  return async()=>{await act(async()=>root.unmount());container.remove()};
};
afterEach(()=>{vi.clearAllMocks();vi.unstubAllGlobals()});
async function click(label:string){
  const button=Array.from(document.querySelectorAll<HTMLElement>('a,button')).find(b=>b.textContent?.trim()===label);
  expect(button,label).toBeDefined();
  await act(async()=>button!.click());
}
for(const [label,mode] of [['Create Quiz','practice'],['Create Contest','mock']]){
  test(label+' forwards the selected syllabus topic and waits for manual generation',async()=>{
    const close=await mount(<MemoryRouter><Routes>
      <Route path="/" element={<AptitudePracticePage/>}/>
      <Route path="/modules/quiz" element={<QuizMockPage initialSection="practice"/>}/>
      <Route path="/modules/mock-test" element={<QuizMockPage initialSection="mock"/>}/>
    </Routes></MemoryRouter>);
    try{
      await click('Learn');await click('Time and Work');await click('Practice this topic');await click(label);
      expect(mocks.generate).not.toHaveBeenCalled();
      expect(mocks.history).not.toHaveBeenCalled();
      expect(Array.from(document.querySelectorAll('input')).map(i=>i.value)).toContain('Time and Work');
      mocks.generate.mockRejectedValueOnce(new Error('End fixture'));
      await click(mode==='mock'?'Generate and review test':'Generate practice quiz');
      expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({
        subject:'Quantitative Aptitude',topic:'Time and Work',sessionType:mode,questionCount:10,
        additionalInstructions:expect.stringContaining('exclusively on the selected topic')
      }));
    }finally{await close()}
  });
}

test('editable shared copy accepts follow-ups without a private PDF, persists on reload and hides writes in read mode',async()=>{
  const token='a'.repeat(64);
  const view={version:1,mode:'edit',document:null,messages:[{question:'First question',marks:5,answer:'Original reply',pages:[]}]};
  mocks.read.mockImplementation(async()=>({data:{...view}}));
  mocks.write.mockImplementation(async input=>{
    view.messages.push({question:input.question,marks:input.marks,answer:'Second reply',pages:[]});view.version++;
  });
  const open=()=>mount(<SharedStudy token={token}/>);
  let close=await open();
  try{
    const field=document.querySelector('textarea')!;
    expect(field).toBeTruthy();
    expect(document.body.textContent).not.toContain('Regenerate');
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'Explain it');
      field.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await click('Ask follow-up');
    expect(mocks.write).toHaveBeenCalledWith({submissionId:expect.stringMatching(/^[0-9a-f-]{36}$/),shareToken:token,shareVersion:1,editIndex:null,question:'Explain it',marks:5,conversationOnly:true});
    await close();view.mode='read';close=await open();
    expect(document.body.textContent).toContain('Original reply');
    expect(document.body.textContent).toContain('Second reply');
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Ask follow-up|Regenerate|Edit Question|Delete/);
  }finally{await close()}
});

const arena=vi.hoisted(()=>({load:vi.fn(),submit:vi.fn()}));
vi.mock('../src/services/liveQuizArena/liveQuizArenaService',()=>({
  getLiveQuizAttempt:arena.load,submitLiveQuizAttempt:arena.submit,
  subscribeToLiveQuizAttempt:vi.fn(),subscribeToLiveQuizRoomState:vi.fn(),
  recordLiveQuizFullscreenEvent:vi.fn(async()=>({})),studentCheckReopen:vi.fn(async()=>({})),
}));
test('Arena counts down using the saved deadline and submits once at expiry',async()=>{
  vi.useFakeTimers();
  const attempt={server_now:new Date().toISOString(),quiz:{title:'Fixture',subject:'Math',status:'live'},
    attempt:{id:'trial',status:'in_progress',deadline_at:new Date(Date.now()+3000).toISOString()},
    questions:[{id:'q',question_text:'1+2',options:['1','2','3','4']}],answers:{}};
  arena.load.mockResolvedValue(attempt);
  arena.submit.mockImplementation(()=>new Promise(()=>{}));
  const close=await mount(<MemoryRouter initialEntries={[{pathname:'/arena/a',state:{initialAttempt:attempt}}]}>
    <Routes><Route path="/arena/:quizId" element={<LiveQuizArenaAttemptPage/>}/></Routes></MemoryRouter>);
  try{
    expect(document.body.textContent).not.toMatch(/extend time|extended timer/i);
    await act(async()=>{await vi.advanceTimersByTimeAsync(2000)});
    expect(arena.submit).not.toHaveBeenCalled();
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000)});
    expect(arena.submit).toHaveBeenCalledTimes(1);
    await act(async()=>{await vi.advanceTimersByTimeAsync(1000)});
    expect(arena.submit).toHaveBeenCalledTimes(1);
  }finally{await close();vi.useRealTimers()}
});