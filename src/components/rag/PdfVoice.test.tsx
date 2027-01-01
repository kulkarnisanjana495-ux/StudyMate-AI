// @vitest-environment jsdom
import {TutorPromptComposer} from '../aiTutor/TutorPromptComposer';
import {act, StrictMode, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';
import {PdfListen, PdfMic, spokenPdfAnswer, usePdfVoice} from './PdfVoice';
import {formatMarkdownForSpeech} from '../../services/aiTutor/speechVoice';

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
const send = vi.fn();
function Composer() {
  const [value,onChange] = useState('Draft');
  const voice = usePdfVoice('test');
  return <form onSubmit={e=>{e.preventDefault();send()}}>
    <textarea value={value} onChange={e=>onChange(e.target.value)}/>
    <PdfMic voice={voice} value={value} onChange={onChange} disabled={false}/>
    <PdfListen voice={voice} id="1" answer="One"/>
    <PdfListen voice={voice} id="2" answer="Two"/>
  </form>;
}

const view = document.createElement('div');
let root: ReturnType<typeof createRoot>;
function mount(){
  root=createRoot(view);
  act(()=>root.render(<Composer/>));
}
function click(name:string) {
  const target=Array.from(view.querySelectorAll('button')).find(b=>b.textContent===name);
  expect(target).toBeDefined();
  act(()=>target!.click());
}
afterEach(()=>{
  if(root) act(()=>root.unmount());
  vi.unstubAllGlobals();
  expect(send).not.toHaveBeenCalled();
});

it('preserves ordinary text entry without speech support',()=>{
  mount();
  expect(view.textContent).toContain('Voice input unavailable');
  expect(view.querySelector('textarea')?.disabled).toBe(false);
});

it('appends speech and restores the original question on cancellation',()=>{
  let current: any;
  const abort=vi.fn();
  vi.stubGlobal('SpeechRecognition',class {
    start(){current=this}
    abort=abort;
  });
  mount();
  click('Dictate question');
  act(()=>current.onresult({results:[{0:{transcript:'spoken'},isFinal:true}]}));
  expect(view.querySelector('textarea')?.value).toContain('spoken');
  click('Cancel recording');
  expect(view.querySelector('textarea')?.value).toBe('Draft');
  click('Dictate question');
  act(()=>current.onerror({error:'not-allowed'}));
  expect(view.textContent).toContain('denied');
  expect(abort).toHaveBeenCalledOnce();
});

it('replaces active playback, ignores late events and supports pause and replay',()=>{
  const synth={cancel:vi.fn(),pause:vi.fn(),resume:vi.fn(),speak:vi.fn()};
  vi.stubGlobal('speechSynthesis',synth);
  vi.stubGlobal('SpeechSynthesisUtterance',class {constructor(public text:string){}});
  mount();
  click('Listen');click('Pause');click('Resume');click('Listen');
  act(()=>synth.speak.mock.calls[0][0].onend());
  expect(synth.speak.mock.calls[1][0].text).toBe('Two');
  click('Stop playback');click('Listen');
  expect(synth.speak).toHaveBeenCalledTimes(3);
  expect(synth.pause).toHaveBeenCalledOnce();
  expect(synth.resume).toHaveBeenCalledOnce();
});

it('reads math and visible text without markup, links or fenced code',()=>{
  const text=formatMarkdownForSpeech(spokenPdfAnswer('# **Speed**\n<b>Distance</b> [source](https://example.org) $\\frac{x}{y}$\n~~~js\nhidden()\n~~~'));
  expect(text).toContain('x over y');
  expect(text).toContain('Distance');
  expect(text).not.toMatch(/hidden|https|[<>*#]/);
});

it.each(['SpeechRecognition','webkitSpeechRecognition'])('isolates %s callbacks across stop, restart and remount',key=>{
  let current:any;
  vi.stubGlobal(key,class {
    start(){current=this}
    stop(){current.onend()}
    abort(){}
  });
  mount();
  const event=(transcript:string,isFinal=true)=>({resultIndex:0,results:[{0:{transcript},isFinal}]});
  click('Dictate question');
  const late=current.onresult, error=current.onerror;
  act(()=>{late(event('first',false));late(event('first'));late(event('first'))});
  click('Stop recording');
  click('Dictate question');
  act(()=>{late(event('old'));error({error:'not-allowed'});current.onresult(event('second'))});
  expect(view.querySelector('textarea')?.value).toBe('Draft first second');
  const previous=current.onresult;
  act(()=>root.unmount());
  mount();
  click('Dictate question');
  act(()=>{previous(event('old'));current.onresult(event('new'))});
  click('Stop recording');
  expect(view.querySelector('textarea')?.value).toBe('Draft new');
});

function TutorInput(){
  const [value,onChange]=useState('Draft');
  return <TutorPromptComposer value={value} onChange={onChange} onSubmit={send} placeholder="Question"/>;
}
function typeIn(field:HTMLTextAreaElement,value:string){
  act(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
}
it.each(['pdf','tutor'])('handles mobile cumulative dictation, typing and interrupted %s sessions',kind=>{
  let current:any;
  const start=vi.fn();
  vi.stubGlobal('webkitSpeechRecognition',class{
    start(){current=this;start();this.onstart?.()}
    onstart?:()=>void;
    stop(){}
    abort(){}
  });
  root=createRoot(view);
  act(()=>root.render(<StrictMode>{kind==='pdf'?<Composer/>:<TutorInput/>}</StrictMode>));
  const field=view.querySelector('textarea')!;
  const mic=()=>act(()=>view.querySelector<HTMLButtonElement>(kind==='pdf'?'button':'button[aria-pressed]')!.click());
  typeIn(field,'Typed');
  mic();
  expect(start).toHaveBeenCalledTimes(1);
  const rows:any[]=[];
  const words='Could you please explain what is the meaning of'.split(' ');
  for(const n of [2,3,3,4,4,5,6,7,8,9]){
    rows.push({0:{transcript:words.slice(0,n).join(' ')},isFinal:true});
    act(()=>current.onresult({resultIndex:rows.length-1,results:rows}));
  }
  expect(field.value).toBe('Typed '+words.join(' '));
  typeIn(field,field.value+' today');
  act(()=>{current.onstart();current.onresult({resultIndex:0,results:[{0:{transcript:words.join(' ')+' queues'},isFinal:true}]})});
  expect(field.value).toBe('Typed '+words.join(' ')+' queues today');
  const stale=current.onresult;
  mic();mic();
  act(()=>{stale({results:rows});current.onerror({error:'network'})});
  expect(field.value).toBe('Typed '+words.join(' ')+' queues today');
  expect(view.textContent).toContain('network');
  typeIn(field,'Another question');
  mic();
  const late=current.onresult;
  act(()=>window.dispatchEvent(new Event('pagehide')));
  act(()=>late({results:rows}));
  expect(field.value).toBe('Another question');
});
