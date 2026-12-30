import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveTurn} from '../server/pdfLearning/intent';
import {providers,penalize} from '../server/pdfLearning/providers';

const history=['Explain Bubble Sort','Give its algorithm','Explain Selection Sort','Explain Binary Search'].map(question=>({question}));
for(const [count,prompt,expected] of [
  [1,'Give the algorithm for Selection Sort',-1],[1,'Give its algorithm',0],
  [3,'Explain Binary Search',-1],[1,'Explain the Three Schema Architecture of DBMS',-1],
  [4,'Simplify the first answer',0],[4,'Show its diagram',3],
  [2,'Make it 10 marks',0],[4,'Explain the second point',3],
  [4,'Explain thermodynamics',-1],[4,'Draw a diagram of the solar system',-1]
] as const) test(prompt,()=>assert.equal(resolveTurn(prompt,history.slice(0,count))?.question,history[expected]?.question));

test('rotation, deduplication, compatibility and cooldown',()=>{
  const env={GEMINI_API_KEY:'a',GROQ_API_KEY1:'b',GROQ_API_KEY2:'b',GROQ_API_KEY3:'c',NVIDIA_API_KEY:'d'};
  assert.deepEqual(providers(false,env).map(p=>p.key),['a','b','c','d']);
  assert.deepEqual(providers(false,env).map(p=>p.key),['a','c','b','d']);
  assert.deepEqual(providers(true,env).map(p=>p.key).sort(),['a','b','c']);
  assert.deepEqual(providers(true,{...env,GROQ_MODEL:'custom-text-only'}).map(p=>p.key),['a']);
  penalize('a',401);
  penalize('b',429);
  assert.deepEqual(providers(false,env).map(p=>p.key),['c','d']);
  assert.deepEqual(providers(true,env).map(p=>p.key),['c']);
});

import {parsePdfAnswer} from '../server/pdfLearning/answerFormat';
test('multiple diagram crops require inspected pages',()=>{
  const output=JSON.stringify({supported:true,answer:'Two vector figures illustrate the system.',diagram_requested:true,
    diagram_available:true,diagram_page:1,figure_number:'',diagram_box:'10,20,600,700',
    additional_diagrams:[{page:4,box:'50,100,950,700'}]});
  assert.throws(()=>parsePdfAnswer(output,5,true,[1]),/unverified_diagram_page/);
  assert.equal(parsePdfAnswer(output,5,true,[1,4]).additional_diagrams?.[0].page,4);
});

test('exact five-turn switching sequence preserves only the active topic',()=>{
 const thread:{question:string}[]=[];
 for(const [question,expected] of [
  ['Explain Bubble Sort for 5 marks.',undefined],
  ['Give the algorithm for Selection Sort.',undefined],
  ['Explain its time complexity.','Give the algorithm for Selection Sort.'],
  ['Explain Binary Search.',undefined],
  ['Give its algorithm.','Explain Binary Search.']
 ] as const){
  assert.equal(resolveTurn(question,thread)?.question,expected);
  thread.push({question});
 }
});
test('reject omitted requested complexity and accept superscripts',()=>{
 const parse=(answer:string)=>parsePdfAnswer(JSON.stringify({answer,supported:true,diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''}),5,false,[],{},false,{question:'Time complexity and space?',evidence:'Time complexity O(n^2). Space O(1).'});
 assert.throws(()=>parse('Time complexity O(n^2).'),/missing_space_formula/);
 assert.throws(()=>parse('Time complexity O(n). Space O(1).'),/missing_time_formula/);
 assert.ok(parse('Time O(n\u00b2). Space O(1).').supported);
});

import {configuredKeyCount,coolingCount,resetProviderHealth} from '../server/pdfLearning/providers';
import {isDiagramRelatedQuestion} from '../server/pdfLearning/answerFormat';
test('text questions retain text slots even for graph algorithms and architecture',()=>{
  for(const q of ['Explain graph traversal','Explain computer architecture','Explain sorting without a diagram','Structure of a linked list'])
    assert.equal(isDiagramRelatedQuestion(q),false,q);
  for(const q of ['Show the architecture','Plot the graph','Draw a binary tree','Explain with a neat diagram'])
    assert.equal(isDiagramRelatedQuestion(q),true,q);
});

test('disabled credentials stay quarantined until replacement, while rate limits expire',()=>{
  const now=Date.now;
  let clock=now();
  Date.now=()=>clock;
  resetProviderHealth();
  try{
    const env={GEMINI_API_KEY:'bad',GROQ_API_KEY_302:'wait',GROQ_API_KEY1:'wait',NVIDIA_API:'available',FreeLLMs:'unknown-service'};
    assert.equal(configuredKeyCount(env),3);
    penalize('bad',403);penalize('wait',429,'15');
    assert.equal(coolingCount(env),2);
    assert.deepEqual(providers(false,env).map(s=>s.provider),['NVIDIA']);
    clock+=16000;
    assert.deepEqual(providers(false,env).map(s=>s.provider),['GROQ','NVIDIA']);
    clock+=86400000;
    assert.deepEqual(providers(true,env).map(p=>p.key),['wait']);
    env.GEMINI_API_KEY='replaced';
    assert.equal(providers(true,env).length,2);
  }finally{Date.now=now;resetProviderHealth()}
});
