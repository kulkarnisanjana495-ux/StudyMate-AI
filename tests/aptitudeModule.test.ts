import { adapters, penalize, providers, resetProviderHealth } from '../server/pdfLearning/providers';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, test } from 'node:test';
import { POST as startAttempt, handleStart } from '../server/aptitude/routes/generate';
import { POST as updateBookmarks } from '../server/aptitude/routes/bookmarks';
import { POST as saveResponse } from '../server/aptitude/routes/response';
import { POST as submitAttempt } from '../server/aptitude/routes/submit';
import { APTITUDE_CATEGORIES, APTITUDE_TOPICS } from '../src/data/aptitudeSyllabus';
import { APTITUDE_LEARNING_RESOURCES } from '../src/data/aptitudeResources';
import { calculateSummary, type AptitudeQuestion, type AptitudeResponse } from '../src/services/aptitude/aptitudeService';
import { secondsRemaining } from '../src/services/aptitude/session';
import { arithmeticMismatch, generateAptitudeQuestions, type AptitudeQuestionCandidate, type Difficulty } from '../server/aptitude/questionGeneration';

const originalFetch = globalThis.fetch;
const originalEnv={NVIDIA_API:process.env.NVIDIA_API,GROQ_API_KEY_02:process.env.GROQ_API_KEY_02,VITE_SUPABASE_URL:process.env.VITE_SUPABASE_URL,VITE_SUPABASE_ANON_KEY:process.env.VITE_SUPABASE_ANON_KEY,GEMINI_API_KEY:process.env.GEMINI_API_KEY,GROQ_API_KEY:process.env.GROQ_API_KEY,NVIDIA_API_KEY:process.env.NVIDIA_API_KEY,NVIDIA_MODEL:process.env.NVIDIA_MODEL};
afterEach(() => {resetProviderHealth(); globalThis.fetch = originalFetch;for(const [key,value] of Object.entries(originalEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;} });

async function getQuestionSeed() {
  const sql = await readFile('supabase/migrations/20261118130000_seed_aptitude_questions_and_workflows.sql', 'utf8');
  const marker='$seed$';
  const start=sql.indexOf(marker),end=sql.indexOf(marker,start+marker.length);
  assert.ok(start>=0&&end>start, 'question seed JSON block exists');
  return { sql, questions: JSON.parse(sql.slice(start+marker.length,end)) as Array<{category_id:string;topic_id:string;difficulty:string;question_text:string;options:string[];correct_option:number;explanation:string;hint:string}> };
}

function makeCandidate(index: number, topicId: string, difficulty: Exclude<Difficulty,'mixed'>): AptitudeQuestionCandidate {
  const topic=APTITUDE_TOPICS.find((item)=>item.id===topicId);
  assert.ok(topic);
  return {
    id:`20000000-0000-4000-8000-${String(index).padStart(12,'0')}`,
    topicId,categoryId:topic.categoryId,difficulty,
    question:`Existing ${topicId} ${difficulty} question ${index}?`,
    options:['12','14','16','18'],hint:'Check the given values.',
  };
}

interface AptitudeStubOptions {
  candidates: AptitudeQuestionCandidate[];
  recentQuestions?: Array<{id:string;topicId:string;question:string}>;
  geminiStatus?: number;
  geminiStatuses?: Array<number | undefined>;
  groqStatus?: number;
  geminiResponseMode?: 'markdown' | 'invalid-json' | 'incomplete';
  groqResponseMode?: 'markdown' | 'invalid-json' | 'incomplete';
  nvidiaResponseMode?: 'markdown' | 'markdown-array' | 'array' | 'invalid-json' | 'incomplete';
  geminiMaxQuestionBatch?: number;
  nvidiaMaxQuestionBatch?: number;
  nvidiaQuestionCounts?: number[];
  nvidiaDuplicateGenerationResponses?: number[];
  nvidiaStatus?: number;
  nvidiaStatuses?: Array<number | undefined>;
  nvidiaError?: string;
  nvidiaTimeouts?: number;
  verificationMode?: 'normal' | 'reordered';
  arithmeticScenario?: 'repair-passes' | 'repair-fails-replacement-passes' | 'always-fails' | 'nvidia-replacement-passes';
  nvidiaOnly?: boolean;
}

function installAptitudeStartStubs(options: AptitudeStubOptions) {
  resetProviderHealth();
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  if(options.nvidiaOnly){
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
  }else{
    process.env.GEMINI_API_KEY='test-gemini-key';
    process.env.GROQ_API_KEY='test-groq-key';
  }
  process.env.NVIDIA_API_KEY='test-nvidia-key';
  delete process.env.NVIDIA_MODEL;
  const calls:Array<{host:string;path:string;query:string;body?:Record<string,unknown>;authorization?:string}>=[];
  let generationIndex=0;
  let geminiRequestCount=0;
  let nvidiaRequestCount=0;
  let nvidiaGenerationResponseCount=0;
  let nvidiaTimeoutCount=0;
  const respondWithQuestions=(prompt:string,provider:'Gemini'|'Groq'|'NVIDIA')=>{
    const responseMode=provider==='Gemini'?options.geminiResponseMode:provider==='Groq'?options.groqResponseMode:options.nvidiaResponseMode;
    let output:{questions?:Array<Record<string,unknown>>;checks?:Array<Record<string,unknown>>};
    if(prompt.startsWith('Independently solve every aptitude question')){
      const marker='Items: ';
      const items=JSON.parse(prompt.slice(prompt.indexOf(marker)+marker.length)) as Array<{id:string;question:string;options:string[];explanation:string}>;
      const checks=items.map((item)=>{
        const answer=item.options.findIndex((option)=>option==='60');
        const isArithmetic=/25% of 240|75% of 80|30% of 200|20% of 300/.test(item.question);
        const actualCorrectOption=isArithmetic?answer:0;
        const answerIsCorrect=actualCorrectOption>=0&&item.explanation.includes(isArithmetic?'60':'12');
        return {
          id:item.id,correctOption:actualCorrectOption,answerIsCorrect,
          explanationIsConsistent:answerIsCorrect,
          reason:answerIsCorrect?'The calculation and explanation agree.':'The percentage calculation gives 60, not the selected answer.',
        };
      });
      if(options.verificationMode==='reordered')checks.reverse();
      output={checks};
    }else{
      const plan=provider==='NVIDIA'
        ? (JSON.parse(prompt.match(/^Assignments: (.+)$/m)?.[1]||'[]') as Array<{topicId:string;categoryId:string;difficulty:'easy'|'medium'|'hard'}>)
        : (()=>{const planStart=prompt.indexOf('Plan: ')+6;const planEnd=prompt.indexOf('\n\nTopic catalog:',planStart);return JSON.parse(prompt.slice(planStart,planEnd)) as Array<{topicId:string;categoryId:string;difficulty:'easy'|'medium'|'hard'}>;})();
      if(provider==='Gemini'&&options.geminiMaxQuestionBatch&&plan.length>options.geminiMaxQuestionBatch){
        return {text:'',finishReason:'MAX_TOKENS'};
      }
      if(provider==='NVIDIA'&&options.nvidiaMaxQuestionBatch&&plan.length>options.nvidiaMaxQuestionBatch){
        return {text:'',finishReason:'length'};
      }
      const stage=prompt.startsWith('Repair the listed rejected question')
        ? 'repair'
        : prompt.startsWith('Generate replacement question')
          ? 'replacement'
          : 'generation';
      const nvidiaGenerationResponse=provider==='NVIDIA'&&stage==='generation'
        ?nvidiaGenerationResponseCount++
        :-1;
      const returnedQuestionCount=provider==='NVIDIA'&&options.nvidiaQuestionCounts
        ?options.nvidiaQuestionCounts[nvidiaGenerationResponse]
        :undefined;
      const responsePlan=returnedQuestionCount===undefined?plan:plan.slice(0,returnedQuestionCount);
      const questions=responsePlan.map((item,itemIndex)=>{
        generationIndex++;
        if(options.arithmeticScenario&&(stage!=='generation'||generationIndex===1||options.arithmeticScenario==='always-fails')){
          const isCorrect=options.arithmeticScenario==='repair-passes'
            ? stage==='repair'
            : options.arithmeticScenario==='repair-fails-replacement-passes'
              ? stage==='replacement'
              : options.arithmeticScenario==='nvidia-replacement-passes'
                ? provider==='NVIDIA'&&stage==='replacement'
              : false;
          const question=provider==='NVIDIA'&&stage==='replacement'
            ?'What is 20% of 300?'
            :stage==='generation'?'What is 25% of 240?'
            : stage==='repair'?'What is 75% of 80?':'What is 30% of 200?';
          return {
            ...item,question,options:['50','60','80','40'],correctOption:isCorrect?1:0,
            explanation:isCorrect
              ? 'The percentage calculation gives 60, so the second option is correct.'
              : 'The percentage calculation gives 50, so the first option is correct.',
            hint:'Convert the percentage to a decimal.',
          };
        }
        return {
          ...item,question:`For case${generationIndex}, compare ${generationIndex+11} copper items with ${generationIndex+19} brass items; report set${generationIndex}.`,
          options:['12','14','16','18'],correctOption:0,
          explanation:'The verified result is 12 after applying the stated values.',
          hint:'Apply the relevant rule to the stated values.',
        };
      });
      if(provider==='NVIDIA'&&options.nvidiaDuplicateGenerationResponses?.includes(nvidiaGenerationResponse)&&questions.length){
        questions[0]={...questions[0],question:'For case1, compare 12 copper items with 20 brass items; report set1.'};
      }
      output={questions};
    }
    if(responseMode==='invalid-json')return {text:'{"questions":[',finishReason:'STOP'};
    if(responseMode==='incomplete'){
      if(output.questions)output.questions.pop();
      if(output.checks)output.checks.pop();
    }
    const responseValue=(provider==='NVIDIA'&&(responseMode==='array'||responseMode==='markdown-array')&&output.questions)
      ?output.questions
      :output;
    const text=JSON.stringify(responseValue);
    const useMarkdown=responseMode==='markdown'||responseMode==='markdown-array';
    return {
      text:useMarkdown?`Here is the requested result:\n\`\`\`json\n${text}\n\`\`\``:text,
      finishReason:'STOP',
    };
  };
  globalThis.fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    const body=typeof init?.body==='string'?JSON.parse(init.body) as Record<string,unknown>:undefined;
    const authorization=new Headers(init?.headers).get('authorization')||undefined;
    calls.push({host:url.hostname,path:url.pathname,query:url.search,body,authorization});
    if(url.pathname==='/functions/v1/aptitude-generate')return new Response(null,{status:404});
    if(url.pathname==='/auth/v1/user')return Response.json({id:'10000000-0000-4000-8000-000000000001'});
    if(url.pathname==='/rest/v1/rpc/get_aptitude_question_candidates')return Response.json({attempt:null,questions:options.candidates});
    if(url.pathname==='/rest/v1/aptitude_attempts')return Response.json(
      options.recentQuestions?.length?[{questions:options.recentQuestions}]:[],
    );
    if(url.pathname==='/rest/v1/rpc/start_aptitude_attempt_with_questions'){
      const ids=body?.p_question_ids as string[];
      const generatedPayload=body?.p_generated_questions as Array<Record<string,unknown>>;
      const questions=ids.map((id)=>{
        const q=options.candidates.find((item)=>item.id===id)||generatedPayload.find((item)=>item.id===id);
        assert.ok(q,`missing persisted question ${id}`);
        return {id:q.id,topicId:q.topicId,categoryId:q.categoryId,difficulty:q.difficulty,question:q.question,options:q.options,hint:q.hint};
      });
      return Response.json({
        id:'40000000-0000-4000-8000-000000000001',mode:'practice',practiceMode:body?.p_practice_mode,
        testType:'custom',topicIds:body?.p_topic_ids,difficulty:body?.p_difficulty,
        questionCount:body?.p_question_count,status:'in_progress',durationSeconds:body?.p_duration_seconds,
        createdAt:'2026-11-18T12:00:00.000Z',correctCount:0,incorrectCount:0,unansweredCount:ids.length,
        score:0,accuracy:0,questions,responses:ids.map((questionId)=>({questionId,selectedOption:null,flagged:false,timeSpentSeconds:0})),
      });
    }
    if(url.hostname==='generativelanguage.googleapis.com'){
      const status=options.geminiStatuses
        ? options.geminiStatuses[geminiRequestCount]
        : options.geminiStatus;
      geminiRequestCount++;
      if(status)return Response.json(
        {error:{message:'simulated Gemini failure'}},
        {status,headers:status===429?{'retry-after':'30','x-ratelimit-remaining':'0'}:undefined},
      );
      const request=body as {contents:Array<{parts:Array<{text:string}>}>};
      const prompt=request.contents[0].parts[0].text;
      const output=respondWithQuestions(prompt,'Gemini');
      return Response.json({candidates:[{finishReason:output.finishReason,content:{parts:[{text:output.text}]}}]});
    }
    if(url.hostname==='api.groq.com'){
      if(options.groqStatus)return Response.json({
        error:{message:options.groqStatus===400?'Invalid value for max_completion_tokens':'simulated Groq failure',code:'test_error',type:'invalid_request_error',param:options.groqStatus===400?'max_completion_tokens':null},
      },{status:options.groqStatus});
      const request=body as {messages:Array<{content:string}>};
      const output=respondWithQuestions(request.messages[1].content,'Groq');
      return Response.json({choices:[{finish_reason:output.finishReason==='MAX_TOKENS'?'length':'stop',message:{content:output.text}}]});
    }
    if(url.hostname==='integrate.api.nvidia.com'){
      const requestIndex=nvidiaRequestCount++;
      if(options.nvidiaTimeouts&&nvidiaTimeoutCount<options.nvidiaTimeouts){
        nvidiaTimeoutCount++;
        throw new DOMException('The operation was aborted.','AbortError');
      }
      const status=options.nvidiaStatuses
        ? options.nvidiaStatuses[requestIndex]
        : options.nvidiaStatus;
      if(status)return Response.json({detail:options.nvidiaError||'simulated NVIDIA failure'},{status});
      const request=body as {messages:Array<{content:string}>;model:string;stream:boolean;max_tokens:number;reasoning_budget:number};
      const output=respondWithQuestions(request.messages[1].content,'NVIDIA');
      return Response.json({choices:[{
        finish_reason:output.finishReason,
        message:{content:output.text},
      }]});
    }
    throw new Error('Unexpected request path: '+url.pathname);
  };
  return calls;
}

function startRequest(topicIds:string[],difficulty:Difficulty,questionCount:number,requestId:string=crypto.randomUUID()) {
  return startAttempt(new Request('http://localhost/api/aptitude/generate',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({requestId,practiceMode:'practice',topicIds,difficulty,questionCount,durationSeconds:0}),
  }));
}

function providerPrompt(call:{host:string;body?:Record<string,unknown>}):string {
  if(call.host==='generativelanguage.googleapis.com'){
    const contents=call.body?.contents as Array<{parts:Array<{text:string}>}>;
    return contents[0].parts[0].text;
  }
  const messages=call.body?.messages as Array<{content:string}>;
  return messages[1].content;
}

function promptPlan(prompt:string):Array<{topicId:string;categoryId:string;difficulty:string}> {
  if(prompt.includes('Assignments: ')){
    const assignments=JSON.parse(prompt.match(/^Assignments: (.+)$/m)?.[1]||'[]') as Array<{topicId:string;categoryId:string;difficulty:string}>;
    return assignments.map(({topicId,categoryId,difficulty})=>({topicId,categoryId,difficulty}));
  }
  const start=prompt.indexOf('Plan: ')+6;
  const end=prompt.indexOf('\n\nTopic catalog:',start);
  return JSON.parse(prompt.slice(start,end)) as Array<{topicId:string;categoryId:string;difficulty:string}>;
}

function isGenerationPrompt(prompt:string):boolean {
  return prompt.startsWith('Generate original aptitude question(s)') ||
    prompt.startsWith('Create original placement aptitude multiple-choice questions.');
}

test('all four requested syllabus categories and required topic coverage are present', () => {
  assert.equal(APTITUDE_CATEGORIES.length, 4);
  assert.equal(APTITUDE_TOPICS.length, 60);
  const required = [
    'partnership','progressions','non-verbal-reasoning','vocabulary','data-comparison',
    'reading-comprehension','sentence-correction','error-spotting','fill-blanks','para-jumbles',
    'sentence-completion','active-passive','direct-indirect','one-word-substitution','idioms-phrases',
    'tables','bar-graphs','line-graphs','pie-charts','mixed-graphs','caselets',
  ];
  for (const id of required) assert.ok(APTITUDE_TOPICS.some((topic) => topic.id === id), id);
});

test('the curated bank maps every syllabus topic and has valid, unique, balanced questions', async () => {
  const { questions } = await getQuestionSeed();
  assert.equal(questions.length, 71);
  assert.equal(new Set(questions.map((question) => question.question_text)).size, questions.length);
  const topics = new Map(APTITUDE_TOPICS.map((topic) => [topic.id, topic.categoryId]));
  for (const question of questions) {
    assert.equal(topics.get(question.topic_id), question.category_id, question.topic_id);
    assert.ok(question.question_text.length >= 12);
    assert.equal(question.options.length, 4);
    assert.equal(new Set(question.options.map((option) => option.toLowerCase())).size, 4);
    assert.ok(question.correct_option >= 0 && question.correct_option <= 3);
    assert.ok(question.options[question.correct_option]);
    assert.ok(question.explanation.length >= 20);
    assert.ok(question.hint.length >= 10);
  }
  for (const topic of topics.keys()) assert.ok(questions.some((question) => question.topic_id === topic), 'empty question bank topic: ' + topic);
  for (const category of APTITUDE_CATEGORIES) {
    for (const difficulty of ['easy','medium','hard']) {
      assert.ok(questions.filter((q) => q.category_id === category.id && q.difficulty === difficulty).length >= 5, category.id + '/' + difficulty);
    }
  }
});

test('the seed contains checked answer choices for representative calculations', async () => {
  const { questions } = await getQuestionSeed();
  const expected = new Map([
    ['What is 25% of 240?','60'],
    ['A can complete a job in 12 days and B in 18 days. How long do they take working together at constant rates?','7.2 days'],
    ['A 120 m train moves at 54 km/h. How many seconds does it take to pass a pole?','8'],
    ['In a group of 80 people, 45 read paper A and 35 read paper B. If 10 read neither, how many read both?','10'],
    ['A chart shows revenue of ₹500 thousand and expenses equal to 72% of revenue. What is the surplus?','₹140 thousand'],
  ]);
  for (const [question, answer] of expected) {
    const row = questions.find((item) => item.question_text === question);
    assert.ok(row, question);
    assert.equal(row.options[row.correct_option], answer, question);
  }
});

test('every aptitude topic has a direct HTTPS learning page and resources are topic-specific', () => {
  assert.ok(APTITUDE_LEARNING_RESOURCES.length >= APTITUDE_TOPICS.length);
  const topicIds = new Set(APTITUDE_TOPICS.map((topic) => topic.id));
  for (const topic of APTITUDE_TOPICS) {
    const matches = APTITUDE_LEARNING_RESOURCES.filter((resource) => resource.topicId === topic.id);
    assert.ok(matches.length > 0, 'missing learning page for ' + topic.id);
    for (const resource of matches) {
      const url = new URL(resource.url);
      assert.equal(url.protocol, 'https:');
      assert.ok(resource.name.trim().length > 0);
      assert.ok(resource.description.trim().length > 0);
      assert.ok(!url.pathname.endsWith('/questions-and-answers/'), 'generic category page used for ' + topic.id);
    }
  }
  for (const resource of APTITUDE_LEARNING_RESOURCES) assert.ok(topicIds.has(resource.topicId), 'unknown topic: ' + resource.topicId);
  assert.equal(APTITUDE_LEARNING_RESOURCES.find((resource) => resource.topicId === 'trains')?.url, 'https://www.indiabix.com/aptitude/problems-on-trains/');
  assert.equal(APTITUDE_LEARNING_RESOURCES.find((resource) => resource.topicId === 'time-work')?.url, 'https://www.indiabix.com/aptitude/time-and-work/');
  assert.equal(APTITUDE_LEARNING_RESOURCES.find((resource) => resource.topicId === 'percentages')?.url, 'https://www.indiabix.com/aptitude/percentage/');
});

test('question-start RPC returns only prompt data and does not depend on AI provider credentials', async () => {
  const userId = '10000000-0000-4000-8000-000000000001';
  process.env.VITE_SUPABASE_URL = 'https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key';
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_MODEL;
  const distinctStems=[
    'A survey records attendance at a science workshop and asks for the missing total.',
    'A shopkeeper compares two separate invoices to identify the larger discount.',
    'A cyclist follows a route split into three differently sized segments.',
    'A library groups donated books into equal stacks after a schedule change.',
    'A researcher compares unrelated samples collected at different locations.',
  ];
  const candidates=distinctStems.map((question,index)=>({
    ...makeCandidate(index+1,'number-system','easy'),question,
  }));
  const rpcBodies:Array<{path:string;body:Record<string,unknown>}> = [];
  let authenticatedRpc=false;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input.toString() : input.url);
    if(url.pathname==='/functions/v1/aptitude-generate')return new Response(null,{status:404});
    if (url.pathname === '/auth/v1/user') return Response.json({ id: userId });
    if (url.pathname === '/rest/v1/rpc/get_aptitude_question_candidates') {
      const headers=new Headers(init?.headers);
      authenticatedRpc=headers.get('authorization')==='Bearer test-user-token';
      rpcBodies.push({path:url.pathname,body:JSON.parse(String(init?.body)) as Record<string,unknown>});
      return Response.json({attempt:null,questions:candidates});
    }
    if(url.pathname==='/rest/v1/aptitude_attempts')return Response.json([]);
    if (url.pathname === '/rest/v1/rpc/start_aptitude_attempt_with_questions') {
      rpcBodies.push({path:url.pathname,body:JSON.parse(String(init?.body)) as Record<string,unknown>});
      const questions=candidates;
      return Response.json({id:'40000000-0000-4000-8000-000000000001',mode:'practice',practiceMode:'practice',testType:'custom',
        topicIds:['number-system'],difficulty:'easy',questionCount:5,status:'in_progress',durationSeconds:0,
        expiresAt:null,createdAt:'2026-11-18T12:00:00.000Z',correctCount:0,incorrectCount:0,
        unansweredCount:5,score:0,accuracy:0,questions,
        responses:questions.map((question)=>({questionId:question.id,selectedOption:null,flagged:false,timeSpentSeconds:0}))});
    }
    throw new Error('Unexpected request path: ' + url.pathname);
  };
  const response = await startAttempt(new Request('http://localhost/api/aptitude/generate', {
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({requestId:'10000000-0000-4000-8000-000000000002',practiceMode:'practice',
      topicIds:['number-system'],difficulty:'easy',questionCount:5,durationSeconds:0}),
  }));
  const result = await response.json();
  assert.equal(response.status,200);
  assert.equal(rpcBodies[1]?.body.p_question_count,5);
  assert.equal(rpcBodies[1]?.body.p_mode,'practice');
  assert.equal(rpcBodies[1]?.body.p_test_type,'custom');
  assert.equal(rpcBodies[1]?.body.p_topic_ids instanceof Array,true);
  assert.deepEqual(rpcBodies.map((call)=>call.path),[
    '/rest/v1/rpc/get_aptitude_question_candidates',
    '/rest/v1/rpc/start_aptitude_attempt_with_questions',
  ]);
  assert.equal((rpcBodies[1]?.body.p_generated_questions as unknown[]).length,0);
  assert.equal(authenticatedRpc,true);
  assert.equal(result.questions[0].question,distinctStems[0]);
  assert.equal('correctOption' in result.questions[0],false);
  assert.equal('explanation' in result.questions[0],false);
});

test('topic practice fills exactly five questions for selected topics and difficulties', async (t) => {
  const cases:Array<{name:string;topics:string[];difficulty:Difficulty;candidates:AptitudeQuestionCandidate[]}>=[
    {name:'one topic Easy',topics:['number-system'],difficulty:'easy',candidates:[makeCandidate(2,'number-system','easy')]},
    {name:'one topic Medium',topics:['percentages'],difficulty:'medium',candidates:[]},
    {name:'one topic Hard',topics:['logical-puzzles'],difficulty:'hard',candidates:[]},
    {name:'one topic Mixed',topics:['vocabulary'],difficulty:'mixed',candidates:[]},
    {name:'multiple selected topics',topics:['number-system','percentages'],difficulty:'easy',candidates:[]},
    {name:'all selected topics',topics:APTITUDE_TOPICS.map((topic)=>topic.id),difficulty:'mixed',candidates:[]},
    {name:'one existing bank question',topics:['number-system'],difficulty:'easy',candidates:[makeCandidate(3,'number-system','easy')]},
    {name:'no existing questions',topics:['number-system'],difficulty:'medium',candidates:[]},
  ];
  for(const scenario of cases){
    await t.test(scenario.name,async()=>{
      const calls=installAptitudeStartStubs({candidates:scenario.candidates});
      const response=await startRequest(scenario.topics,scenario.difficulty,5);
      const result=await response.json();
      assert.equal(response.status,200,JSON.stringify({result,calls}));
      assert.equal(result.questions.length,5);
      assert.equal(result.questionCount,5);
      assert.equal(result.mode,'practice');
      assert.ok(result.questions.every((question:{topicId:string;difficulty:string})=>
        scenario.topics.includes(question.topicId)&&
        (scenario.difficulty==='mixed'||question.difficulty===scenario.difficulty)));
      const startCall=calls.find((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions');
      assert.ok(startCall);
      assert.ok(startCall.body);
      assert.equal((startCall.body.p_question_ids as string[]).length,5);
      assert.equal((startCall.body.p_generated_questions as unknown[]).length,5-scenario.candidates.length);
      if(scenario.difficulty==='mixed'){
        const distribution=Object.fromEntries(['easy','medium','hard'].map((level)=>[
          level,result.questions.filter((question:{difficulty:string})=>question.difficulty===level).length,
        ]));
        assert.ok(Math.max(...Object.values(distribution))-Math.min(...Object.values(distribution))<=1);
      }
    });
  }
});

test('topic practice presents a fixed five-question count and cannot request another size', async (t) => {
  await t.test('the practice setup has a non-selectable five-question label',async()=>{
    const source=await readFile('src/pages/AptitudePracticePageV2.tsx','utf8');
    const setup=source.slice(source.indexOf('const setup=()=>'),source.indexOf('const run=()=>'));
    const fixedCountStart=setup.indexOf('<div aria-label="Question count"');
    const difficultyStart=setup.indexOf('<fieldset><legend className="text-xs font-semibold">Difficulty</legend>',fixedCountStart);
    assert.ok(fixedCountStart>=0&&difficultyStart>fixedCountStart);
    const fixedCount=setup.slice(fixedCountStart,difficultyStart);
    assert.match(fixedCount,/5 Questions per Practice/);
    assert.doesNotMatch(fixedCount,/\b(?:1|10|15|20|Custom)\b/);
    assert.match(source,/const count=retryIds\?\.length\|\|5/);
  });

  await t.test('the API rejects a new topic practice request that is not five questions',async()=>{
    const calls=installAptitudeStartStubs({candidates:[]});
    const response=await startRequest(['number-system'],'easy',10);
    const result=await response.json();
    assert.equal(response.status,400);
    assert.match(result.error,/always contains 5 questions/);
    assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
    assert.equal(calls.some((call)=>call.host==='integrate.api.nvidia.com'),false);
  });

  await t.test('the API does not accept a legacy mock mode',async()=>{
    let calls=0;
    globalThis.fetch=async()=>{calls++;return Response.json({});};
    const response=await startAttempt(new Request('http://localhost/api/aptitude/generate',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({requestId:'10000000-0000-4000-8000-000000000002',mode:'mock',
        practiceMode:'practice',topicIds:['number-system'],difficulty:'easy',questionCount:5,durationSeconds:0}),
    }));
    assert.equal(response.status,400);
    assert.equal(calls,0);
  });
});

test('topic practice excludes recently attempted questions for the authenticated student', async () => {
  const distinctStems=[
    'A survey records attendance at a science workshop and asks for the missing total.',
    'A shopkeeper compares two separate invoices to identify the larger discount.',
    'A cyclist follows a route split into three differently sized segments.',
    'A library groups donated books into equal stacks after a schedule change.',
    'A researcher compares unrelated samples collected at different locations.',
    'A school club divides its annual budget among several activities.',
  ];
  const candidates=distinctStems.map((question,index)=>({
    ...makeCandidate(index+1,'number-system','easy'),question,
  }));
  const calls=installAptitudeStartStubs({
    candidates,
    recentQuestions:[{
      id:candidates[0].id,topicId:candidates[0].topicId,question:candidates[0].question,
    }],
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const historyRequest=calls.find((call)=>call.path==='/rest/v1/aptitude_attempts');
  const saved=calls.find((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions');
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(historyRequest);
  assert.equal(historyRequest.authorization,'Bearer test-user-token');
  assert.match(historyRequest.query,/user_id=eq\.10000000-0000-4000-8000-000000000001/);
  assert.match(historyRequest.query,/status=eq\.submitted/);
  assert.notEqual(result.questions.some((question:{id:string})=>question.id===candidates[0].id),true);
  assert.equal((saved?.body?.p_question_ids as string[]).includes(candidates[0].id),false);
  assert.equal((saved?.body?.p_generated_questions as unknown[]).length,0);
});

test('AI fills five fresh questions when every available bank candidate was recently attempted', async () => {
  const candidates=Array.from({length:5},(_,index)=>makeCandidate(index+1,'number-system','easy'));
  const calls=installAptitudeStartStubs({
    candidates,
    recentQuestions:candidates.map((question)=>({
      id:question.id,topicId:question.topicId,question:question.question,
    })),
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const nvidiaGeneration=calls.find((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  const saved=calls.find((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions');
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(nvidiaGeneration);
  assert.match(providerPrompt(nvidiaGeneration),/Recently attempted question stems/);
  assert.equal((saved?.body?.p_question_ids as string[]).length,5);
  assert.equal((saved?.body?.p_generated_questions as unknown[]).length,5);
  assert.equal(new Set(result.questions.map((question:{question:string})=>question.question)).size,5);
});

test('NVIDIA is primary and its valid JSON response generates the complete requested set', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaResponseMode:'markdown-array'});
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const aiCalls=calls.filter((call)=>[
    'integrate.api.nvidia.com','generativelanguage.googleapis.com','api.groq.com',
  ].includes(call.host));
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.equal(aiCalls[0].host,'integrate.api.nvidia.com');
  assert.ok(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'));
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'),false);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
});

test('NVIDIA failure falls back to Gemini, and Groq is used only after Gemini also fails', async (t) => {
  await t.test('Gemini succeeds after NVIDIA failure',async()=>{
    const calls=installAptitudeStartStubs({candidates:[],nvidiaStatus:503});
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    assert.ok(calls.findIndex((call)=>call.host==='integrate.api.nvidia.com')<
      calls.findIndex((call)=>call.host==='generativelanguage.googleapis.com'));
    assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
  });
  await t.test('Groq succeeds only after NVIDIA and Gemini fail',async()=>{
    const calls=installAptitudeStartStubs({candidates:[],nvidiaStatus:503,geminiStatus:503});
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    const nvidiaIndex=calls.findIndex((call)=>call.host==='integrate.api.nvidia.com');
    const geminiIndex=calls.findIndex((call)=>call.host==='generativelanguage.googleapis.com');
    const groqIndex=calls.findIndex((call)=>call.host==='api.groq.com');
    assert.ok(nvidiaIndex>=0&&nvidiaIndex<geminiIndex&&geminiIndex<groqIndex);
  });
  await t.test('all provider failures return an error without saving an attempt',async()=>{
    const calls=installAptitudeStartStubs({candidates:[],nvidiaStatus:503,geminiStatus:503,groqStatus:503});
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,503);
    assert.match(result.error,/Configured providers \(NVIDIA, Gemini, Groq\) could not generate and verify/);
    assert.equal(calls.filter((call)=>call.host==='generativelanguage.googleapis.com').length,1);
    assert.equal(calls.filter((call)=>call.host==='api.groq.com').length,1);
    assert.equal(calls.filter((call)=>call.host==='integrate.api.nvidia.com').length,1);
    assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
  });
});

test('NVIDIA-only generation uses compact one- and two-question requests', async (t) => {
  for(const questionCount of [1,2]){
    await t.test(`${questionCount} question(s)`,async()=>{
      const calls=installAptitudeStartStubs({candidates:[],nvidiaOnly:true});
      const result=await generateAptitudeQuestions({
        topicIds:['number-system'],difficulty:'easy',questionCount,
      });
      const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
        isGenerationPrompt(providerPrompt(call)));
      assert.equal(result.provider,'NVIDIA');
      assert.equal(result.questions.length,questionCount);
      assert.deepEqual(generationCalls.map((call)=>promptPlan(providerPrompt(call)).length),[questionCount]);
      assert.ok(generationCalls.every((call)=>{
        const prompt=providerPrompt(call);
        return prompt.length<1200&&!prompt.includes('Topic catalog:')&&!prompt.includes('Excluded question stems:');
      }));
      assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'||call.host==='api.groq.com'),false);
    });
  }
});

test('NVIDIA-only token-limit errors split a two-question batch into one-question requests', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaOnly:true,nvidiaMaxQuestionBatch:1,
  });
  const result=await generateAptitudeQuestions({
    topicIds:['number-system'],difficulty:'easy',questionCount:2,
  });
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  assert.equal(result.questions.length,2);
  assert.deepEqual(generationCalls.map((call)=>promptPlan(providerPrompt(call)).length),[2,1,1]);
  assert.deepEqual(generationCalls.map((call)=>call.body?.max_tokens),[1024,512,512]);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'||call.host==='api.groq.com'),false);
});

test('NVIDIA input-limit responses are classified separately and retried as single questions', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaOnly:true,nvidiaStatuses:[413],nvidiaError:'prompt input exceeded its context token limit',
  });
  const result=await generateAptitudeQuestions({
    topicIds:['number-system'],difficulty:'easy',questionCount:2,
  });
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  assert.equal(result.questions.length,2);
  assert.deepEqual(generationCalls.map((call)=>promptPlan(providerPrompt(call)).length),[2,1,1]);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'||call.host==='api.groq.com'),false);
});

test('NVIDIA-only generation combines two batches into ten verified questions', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaOnly:true});
  const result=await generateAptitudeQuestions({
    topicIds:['number-system'],difficulty:'medium',questionCount:10,
  });
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  assert.equal(result.questions.length,10);
  assert.deepEqual(generationCalls.map((call)=>promptPlan(providerPrompt(call)).length),[5,5]);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'||call.host==='api.groq.com'),false);
});

test('NVIDIA partial responses request only the remaining count and combine verified batches', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaQuestionCounts:[1,1,1,1,1,1,1,1,1,1],
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  const requestedCounts=generationCalls.map((call)=>promptPlan(providerPrompt(call)).length);
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.deepEqual(requestedCounts,[5,4,3,2,1]);
  assert.equal(new Set(result.questions.map((question:{question:string})=>question.question)).size,5);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'),false);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
  const saved=calls.find((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions');
  assert.equal((saved?.body?.p_generated_questions as unknown[]).length,5);
});

test('fallback generates only questions still missing after partial NVIDIA success', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],
    nvidiaQuestionCounts:[1],
    nvidiaStatuses:[undefined,undefined,503,503,503],
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const geminiGenerationPlans=calls
    .filter((call)=>call.host==='generativelanguage.googleapis.com')
    .map(providerPrompt)
    .filter((prompt)=>prompt.startsWith('Create original placement aptitude multiple-choice questions.'))
    .map((prompt)=>promptPlan(prompt));
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.deepEqual(geminiGenerationPlans.map((plan)=>plan.length),[4]);
  assert.equal(/case1,/.test(result.questions[0].question),true);
  assert.equal(result.questions.slice(1).every((question:{question:string})=>!/case1,/.test(question.question)),true);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
});

test('duplicate NVIDIA questions are rejected and only their missing slots are regenerated', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],
    nvidiaQuestionCounts:[1,1,1],
    nvidiaDuplicateGenerationResponses:[1],
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.equal(new Set(result.questions.map((question:{question:string})=>question.question)).size,5);
  assert.equal(generationCalls.length,4);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'),false);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
});

test('Gemini HTTP 429 immediately falls back to Groq after NVIDIA fails', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaStatus:503,geminiStatus:429});
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.equal(calls.filter((call)=>call.host==='generativelanguage.googleapis.com').length,1);
  assert.ok(calls.some((call)=>call.host==='api.groq.com'));
  assert.ok(calls.findIndex((call)=>call.host==='integrate.api.nvidia.com')<
    calls.findIndex((call)=>call.host==='generativelanguage.googleapis.com'));
  assert.ok(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'));
});

test('a later provider fills only the remaining batch after NVIDIA questions were verified', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaQuestionCounts:[2],nvidiaStatuses:[undefined,undefined,503,503,503],
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  const nvidiaGenerationPlans=calls
    .filter((call)=>call.host==='integrate.api.nvidia.com')
    .map(providerPrompt)
    .filter(isGenerationPrompt)
    .map((prompt)=>promptPlan(prompt));
  const geminiGenerationPlans=calls
    .filter((call)=>call.host==='generativelanguage.googleapis.com')
    .map(providerPrompt)
    .filter((prompt)=>prompt.startsWith('Create original placement aptitude multiple-choice questions.'))
    .map((prompt)=>promptPlan(prompt));
  assert.deepEqual(nvidiaGenerationPlans.map((plan)=>plan.length),[5,3]);
  assert.deepEqual(geminiGenerationPlans.map((plan)=>plan.length),[3]);
  assert.equal(result.questions.slice(0,2).every((question:{question:string},index:number)=>/case[1-2],/.test(question.question)),true);
  assert.equal(result.questions.slice(2).every((question:{question:string},index:number)=>/case[3-5],/.test(question.question)),true);
});

test('Groq HTTP 400 is classified as a request rejection after NVIDIA and Gemini fail', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaStatus:503,geminiStatus:503,groqStatus:400,
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,503);
  assert.match(result.error,/Groq: Groq rejected the request \(HTTP 400\)/);
  assert.equal(calls.filter((call)=>call.host==='api.groq.com').length,1);
  assert.ok(calls.findIndex((call)=>call.host==='integrate.api.nvidia.com')<
    calls.findIndex((call)=>call.host==='generativelanguage.googleapis.com'));
  assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
});

test('NVIDIA primary uses its default model securely', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaResponseMode:'markdown-array'});
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const nvidiaCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com');
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(nvidiaCalls.length>0);
  assert.ok(nvidiaCalls.every((call)=>call.authorization==='Bearer test-nvidia-key'));
  assert.ok(nvidiaCalls.every((call)=>call.body?.model==='nvidia/nemotron-3.5-lightning-30b-a3b'));
  assert.ok(nvidiaCalls.every((call)=>call.body?.stream===false));
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'),false);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
  assert.ok(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'));
});

test('NVIDIA_MODEL optionally overrides the server-side default', async () => {
  const calls=installAptitudeStartStubs({candidates:[]});
  process.env.NVIDIA_MODEL='nvidia/test-model-override';
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const nvidiaCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com');
  assert.equal(response.status,200,JSON.stringify(result));
  assert.ok(nvidiaCalls.length>0);
  assert.ok(nvidiaCalls.every((call)=>call.body?.model==='nvidia/test-model-override'));
});

test('NVIDIA replaces and independently verifies its rejected question', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],arithmeticScenario:'nvidia-replacement-passes',
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  const nvidiaPrompts=calls.filter((call)=>call.host==='integrate.api.nvidia.com').map(providerPrompt);
  const replacement=nvidiaPrompts.find((prompt)=>prompt.startsWith('Generate replacement question'));
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(replacement);
  assert.equal(promptPlan(replacement).length,1);
  assert.ok(nvidiaPrompts.some((prompt)=>prompt.startsWith('Independently solve every aptitude question')));
});

test('NVIDIA invalid JSON is rejected and no incomplete attempt is saved', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],geminiStatus:503,groqStatus:503,nvidiaResponseMode:'invalid-json',
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,503);
  assert.match(result.error,/NVIDIA: The AI provider returned an invalid question format/);
  assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
});

test('NVIDIA fails over immediately on 502, 503 and timeout', async (t) => {
  for(const status of [502,503]){
    await t.test(`HTTP ${status}`,async()=>{
      const calls=installAptitudeStartStubs({
        candidates:[],groqStatus:503,nvidiaStatuses:[status],
      });
      const response=await startRequest(['number-system'],'easy',5);
      const result=await response.json();
      assert.equal(response.status,200,JSON.stringify(result));
      assert.equal(result.questions.length,5);
      assert.equal(calls.filter((call)=>call.host==='integrate.api.nvidia.com').length,1);
    assert.equal(calls.filter(c=>c.host==='generativelanguage.googleapis.com').length,2);
    });
  }
  await t.test('timeout',async()=>{
    const calls=installAptitudeStartStubs({
      candidates:[],groqStatus:503,nvidiaTimeouts:1,
    });
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    assert.equal(calls.filter((call)=>call.host==='integrate.api.nvidia.com').length,1);
    assert.equal(calls.filter(c=>c.host==='generativelanguage.googleapis.com').length,2);
  });
});

test('NVIDIA HTTP 429 falls through without repeating the rate-limited request', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],geminiStatus:503,groqStatus:503,nvidiaStatus:429,
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,503);
  assert.equal(calls.filter((call)=>call.host==='integrate.api.nvidia.com').length,1);
  assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
  assert.match(result.error,/NVIDIA: NVIDIA NIM could not generate a response/);
});

test('NVIDIA token-limited generation splits batches and still returns the exact count', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],geminiStatus:503,groqStatus:503,nvidiaMaxQuestionBatch:1,
  });
  const response=await startRequest(['number-system'],'medium',5);
  const result=await response.json();
  const generationCalls=calls.filter((call)=>call.host==='integrate.api.nvidia.com'&&
    isGenerationPrompt(providerPrompt(call)));
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(generationCalls.length>3);
  const requests=generationCalls.map((call)=>{
    return {
      count:promptPlan(providerPrompt(call)).length,
      outputTokens:call.body?.max_tokens as number,
      reasoningBudget:call.body?.reasoning_budget as number,
    };
  });
  assert.deepEqual(requests.slice(0,4).map(request=>request.count),[5,3,2,1]);
  assert.ok(requests.some((request)=>request.count===2&&request.outputTokens===1024));
  assert.ok(requests.some((request)=>request.count===1&&request.outputTokens===512));
  assert.ok(requests.every((request)=>request.reasoningBudget>0&&request.reasoningBudget<request.outputTokens));
});

test('Gemini 503 after NVIDIA failure immediately selects Groq', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaStatus:503,geminiStatuses:[503]});
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.equal(calls.filter((call)=>call.host==='generativelanguage.googleapis.com').length,1);
  assert.ok(calls.findIndex((call)=>call.host==='integrate.api.nvidia.com')<
    calls.findIndex((call)=>call.host==='generativelanguage.googleapis.com'));
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),true);
});

test('Groq verification accepts valid checks returned in a different order', async () => {
  const calls=installAptitudeStartStubs({
    candidates:[],nvidiaStatus:503,geminiStatus:503,verificationMode:'reordered',
  });
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(calls.some((call)=>call.host==='api.groq.com'));
  assert.ok(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'));
});

test('an arithmetic verification failure is corrected or replaced one slot at a time', async (t) => {
  await t.test('corrected question passes a second independent verification',async()=>{
    const calls=installAptitudeStartStubs({candidates:[],arithmeticScenario:'repair-passes'});
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    const prompts=calls.filter((call)=>call.host==='integrate.api.nvidia.com').map(providerPrompt);
    assert.ok(prompts.some((prompt)=>prompt.startsWith('Repair the listed rejected question')));
    const repairPrompt=prompts.find((prompt)=>prompt.startsWith('Repair the listed rejected question'));
    assert.ok(repairPrompt);
    assert.equal(promptPlan(repairPrompt).length,1);
  });

  await t.test('still-invalid correction is rejected and only its slot is replaced',async()=>{
    const calls=installAptitudeStartStubs({
      candidates:[],arithmeticScenario:'repair-fails-replacement-passes',
    });
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    const prompts=calls.filter((call)=>call.host==='integrate.api.nvidia.com').map(providerPrompt);
    const repair=prompts.find((prompt)=>prompt.startsWith('Repair the listed rejected question'));
    const replacement=prompts.find((prompt)=>prompt.startsWith('Generate replacement question'));
    assert.ok(repair);
    assert.ok(replacement);
    for(const prompt of [repair,replacement]){
      assert.equal(promptPlan(prompt).length,1);
    }
    assert.equal(prompts.filter(isGenerationPrompt).length,1);
  });

  await t.test('incorrect arithmetic answer remains rejected after correction and replacement',async()=>{
    const calls=installAptitudeStartStubs({candidates:[],arithmeticScenario:'always-fails'});
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,503,JSON.stringify(result));
    assert.match(result.error,/correct_option_mismatch/);
    assert.match(result.error,/remaining \d+ of 5 questions/);
    assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
  });
});

test('markdown-wrapped NVIDIA JSON is parsed without unnecessary fallback', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaResponseMode:'markdown-array'});
  const response=await startRequest(['number-system'],'easy',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
});

test('token-limited provider batches are split and still fill the exact count', async () => {
  const calls=installAptitudeStartStubs({candidates:[],nvidiaMaxQuestionBatch:1});
  const response=await startRequest(['number-system'],'medium',5);
  const result=await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.questions.length,5);
  assert.ok(calls.filter((call)=>call.host==='integrate.api.nvidia.com').length>4);
  assert.equal(calls.some((call)=>call.host==='generativelanguage.googleapis.com'),false);
  assert.equal(calls.some((call)=>call.host==='api.groq.com'),false);
});

test('invalid or incomplete provider responses fall back safely and never save an incomplete attempt', async (t) => {
  await t.test('incomplete Gemini output falls back to a complete Groq set',async()=>{
    const calls=installAptitudeStartStubs({
      candidates:[],nvidiaStatus:503,geminiResponseMode:'incomplete',
    });
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,200,JSON.stringify(result));
    assert.equal(result.questions.length,5);
    assert.ok(calls.some((call)=>call.host==='api.groq.com'));
  });
  await t.test('invalid Gemini and incomplete Groq output do not start an attempt',async()=>{
    const calls=installAptitudeStartStubs({
      candidates:[],nvidiaResponseMode:'invalid-json',geminiResponseMode:'invalid-json',groqResponseMode:'incomplete',
    });
    const response=await startRequest(['number-system'],'easy',5);
    const result=await response.json();
    assert.equal(response.status,503);
    assert.match(result.error,/Configured providers \(NVIDIA, Gemini, Groq\) could not generate and verify/);
    assert.match(result.error,/NVIDIA: The AI provider returned an invalid question format/);
    assert.match(result.error,/Gemini: The AI provider returned an invalid question format/);
    assert.match(result.error,/remaining \d+ of 5 questions/);
    assert.equal(calls.some((call)=>call.path==='/rest/v1/rpc/start_aptitude_attempt_with_questions'),false);
  });
});

test('a repeated start request restores the complete existing attempt without starting another', async () => {
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_MODEL;
  const calls:string[]=[];
  const question=makeCandidate(4,'number-system','easy');
  globalThis.fetch=async(input)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    if(url.pathname==='/auth/v1/user')return Response.json({id:'10000000-0000-4000-8000-000000000001'});
    if(url.pathname==='/rest/v1/rpc/get_aptitude_question_candidates'){
      calls.push(url.pathname);
      return Response.json({attempt:{id:'40000000-0000-4000-8000-000000000001',
        mode:'practice',practiceMode:'practice',testType:'custom',topicIds:['number-system'],
        difficulty:'easy',questionCount:1,status:'in_progress',durationSeconds:0,questions:[question]}});
    }
    calls.push(url.pathname);
    throw new Error('Unexpected request path: '+url.pathname);
  };
  const response=await startRequest(['number-system'],'easy',1);
  const result=await response.json();
  assert.equal(response.status,200);
  assert.equal(result.questions.length,1);
  assert.deepEqual(calls,['/rest/v1/rpc/get_aptitude_question_candidates']);
});

test('bookmark writes use the owner-scoped Aptitude RPC', async () => {
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  const calls:Array<{path:string;body?:Record<string,unknown>}>=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    if(url.pathname==='/auth/v1/user')return Response.json({id:'10000000-0000-4000-8000-000000000001'});
    calls.push({path:url.pathname,body:typeof init?.body==='string'?JSON.parse(init.body):undefined});
    return Response.json({saved:true});
  };
  const response=await updateBookmarks(new Request('http://localhost/api/aptitude/bookmarks',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({action:'add',questionId:'20000000-0000-4000-8000-000000000001'}),
  }));
  assert.equal(response.status,200);
  assert.deepEqual(calls,[{path:'/rest/v1/rpc/set_aptitude_bookmark',body:{
    p_question_id:'20000000-0000-4000-8000-000000000001',p_saved:true,
  }}]);
});

test('answers are saved to the selected authenticated attempt before result submission', async () => {
  const userId='10000000-0000-4000-8000-000000000001';
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  const rpcCalls:Array<{name:string;body:Record<string,unknown>}> = [];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    if(url.pathname==='/auth/v1/user')return Response.json({id:userId});
    if(url.pathname.startsWith('/rest/v1/rpc/')){
      rpcCalls.push({name:url.pathname.split('/').at(-1)||'',body:JSON.parse(String(init?.body))});
      return Response.json({id:'attempt-1',status:'in_progress'});
    }
    throw new Error('Unexpected request path: '+url.pathname);
  };
  const save=await saveResponse(new Request('http://localhost/api/aptitude/response',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({attemptId:'10000000-0000-4000-8000-000000000003',questionId:'10000000-0000-4000-8000-000000000004',selectedOption:2,flagged:false,timeSpentSeconds:18}),
  }));
  const submit=await submitAttempt(new Request('http://localhost/api/aptitude/submit',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({attemptId:'10000000-0000-4000-8000-000000000003'}),
  }));
  assert.equal(save.status,200);
  assert.equal(submit.status,200);
  assert.deepEqual(rpcCalls.map((call)=>call.name),['save_aptitude_response','submit_aptitude_attempt']);
  assert.deepEqual(rpcCalls[0].body,{p_attempt_id:'10000000-0000-4000-8000-000000000003',p_question_id:'10000000-0000-4000-8000-000000000004',p_selected_option:2,p_flagged:false,p_time_spent_seconds:18});
  assert.deepEqual(rpcCalls[1].body,{p_attempt_id:'10000000-0000-4000-8000-000000000003'});
});

test('topic list layout stays usable and practice is fixed at five questions', async () => {
  const source = await readFile('src/pages/AptitudePracticePageV2.tsx', 'utf8');
  assert.match(source, /max-h-\[420px\] space-y-2 overflow-y-auto overflow-x-hidden/);
  assert.match(source, /min-w-0 break-words/);
  assert.match(source, /inline-flex w-fit max-w-full/);
  assert.match(source, /5 Questions per Practice/);
  assert.match(source, /beginLock\.current/);
  assert.match(source, /retryIds\?retryTopics\|\|\[topicId\]/);
  assert.match(source, /await begin\(ids,topics\)/);
  assert.match(source, /void begin\(bookmarks\.map\(\(q\)=>q\.id\),topics\)/);
});

test('missing question-candidate RPC returns the required migration and schema-cache diagnosis', async () => {
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  globalThis.fetch=async(input)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    if(url.pathname==='/auth/v1/user')return Response.json({id:'10000000-0000-4000-8000-000000000001'});
    if(url.pathname==='/rest/v1/rpc/get_aptitude_question_candidates')return Response.json({code:'PGRST202',message:'Function was not found in the schema cache'}, {status:404});
    throw new Error('Unexpected request path: '+url.pathname);
  };
  const response=await startAttempt(new Request('http://localhost/api/aptitude/generate',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({requestId:'10000000-0000-4000-8000-000000000002',mode:'practice',practiceMode:'practice',
      testType:'custom',topicIds:['number-system'],difficulty:'mixed',questionCount:1,durationSeconds:0}),
  }));
  const result=await response.json();
  assert.equal(response.status,503);
  assert.match(result.error,/20261123140000_add_generated_aptitude_attempts\.sql/);
  assert.match(result.error,/PostgREST schema cache/);
});

test('invalid counts and topics are rejected before a database or provider request', async () => {
  let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({});};
  const make=(questionCount:number,topicIds:string[])=>startAttempt(new Request('http://localhost/api/aptitude/generate',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({requestId:'10000000-0000-4000-8000-000000000002',mode:'practice',practiceMode:'practice',
      testType:'custom',topicIds,difficulty:'easy',questionCount,durationSeconds:0}),
  }));
  assert.equal((await make(0,['number-system'])).status,400);
  assert.equal((await make(61,['number-system'])).status,400);
  assert.equal((await make(1,['unknown-topic'])).status,400);
  assert.equal(calls,0);
});

test('submission delegates grading to the authenticated server RPC', async () => {
  const userId='10000000-0000-4000-8000-000000000001';
  process.env.VITE_SUPABASE_URL='https://aptitude-test.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY='test-anon-key';
  let called=false;
  globalThis.fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'||input instanceof URL?input.toString():input.url);
    if(url.pathname==='/auth/v1/user')return Response.json({id:userId});
    if(url.pathname==='/rest/v1/rpc/submit_aptitude_attempt'){
      called=true;
      assert.deepEqual(JSON.parse(String(init?.body)),{p_attempt_id:'10000000-0000-4000-8000-000000000003'});
      return Response.json({id:'attempt-1',status:'submitted',correctCount:1,questions:[{id:'q1',correctOption:2,explanation:'Checked on server.'}]});
    }
    throw new Error('Unexpected request path: '+url.pathname);
  };
  const response=await submitAttempt(new Request('http://localhost/api/aptitude/submit',{
    method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
    body:JSON.stringify({attemptId:'10000000-0000-4000-8000-000000000003'}),
  }));
  assert.equal(response.status,200);
  assert.equal(called,true);
  const result=await response.json();
  assert.equal(result.questions[0].correctOption,2);
});

test('attempt migration prevents direct score writes and constrains attempt ownership', async () => {
  const first=await readFile('supabase/migrations/20261117120000_create_aptitude_attempts.sql','utf8');
  const secure=await readFile('supabase/migrations/20261118120000_secure_aptitude_question_bank.sql','utf8');
  const workflows=await readFile('supabase/migrations/20261118130000_seed_aptitude_questions_and_workflows.sql','utf8');
  const generated=await readFile('supabase/migrations/20261123140000_add_generated_aptitude_attempts.sql','utf8');
  assert.match(first,/enable row level security/i);
  assert.match(secure,/for select to authenticated using \(user_id = \(select auth\.uid\(\)\)\)/i);
  assert.match(secure,/revoke insert, update, delete, truncate, references, trigger on public\.aptitude_attempts from authenticated/i);
  assert.match(secure,/aptitude_questions_topic_category_fk/i);
  assert.match(workflows,/where user_id=v_user and client_request_id=p_request_id/i);
  assert.match(workflows,/declare v_user uuid := auth\.uid\(\)/i);
  assert.match(workflows,/values \(v_user,p_mode,p_topic_ids,p_difficulty/i);
  assert.match(workflows,/v_attempt\.status='submitted' then return public\.get_aptitude_attempt/i);
  assert.match(workflows,/v_attempt\.practice_mode<>'learning' then raise exception 'Answer reveal is available only in Learning Mode'/i);
  assert.match(workflows,/a\.user_id=auth\.uid\(\) and a\.status='submitted'/i);
  assert.match(workflows,/grant execute on function public\.get_aptitude_attempt/i);
  assert.match(workflows,/public\.start_aptitude_attempt\(uuid,text,text,text,text\[\],text,integer,integer,uuid\[\]\)/i);
  assert.doesNotMatch(secure+workflows,/drop table|truncate table|delete from public\.aptitude_attempts/i);
  assert.match(generated,/generated_by uuid references auth\.users\(id\) on delete cascade/i);
  assert.match(generated,/generated_for_attempt uuid/i);
  assert.match(generated,/question_type,active,generated_by,generated_for_attempt/i);
  assert.match(generated,/item->>'hint','mcq',false,v_user,v_attempt_id/i);
  assert.match(generated,/public\.get_aptitude_question_candidates\(uuid,text\[\],text,integer,uuid\[\]\)/i);
  assert.match(generated,/public\.start_aptitude_attempt_with_questions\(uuid,text,text,text,text\[\],text,integer,integer,uuid\[\],jsonb,uuid\[\]\)/i);
  assert.match(generated,/revoke insert,delete on public\.aptitude_bookmarks from authenticated/i);
  assert.match(generated,/public\.set_aptitude_bookmark\(uuid,boolean\)/i);
  assert.doesNotMatch(generated,/drop table|truncate table|delete from public\.aptitude_attempts/i);
});

test('server deadline, autosave, and idempotent submit semantics are represented in the migration', async () => {
  const {sql:seedSql}=await getQuestionSeed();
  const secureSql=await readFile('supabase/migrations/20261118120000_secure_aptitude_question_bank.sql','utf8');
  const sql=secureSql+seedSql;
  assert.match(sql,/client_request_id uuid/i);
  assert.match(sql,/expires_at timestamptz/i);
  assert.match(sql,/status in \('in_progress','submitted'\)/i);
  assert.match(sql,/if v_attempt\.status='submitted' then return public\.get_aptitude_attempt/i);
  assert.match(sql,/if v_attempt\.expires_at is not null and now\(\)>=v_attempt\.expires_at then raise exception/i);
  assert.match(sql,/on conflict \(user_id,client_request_id\).*do nothing/is);
});

test('actual-result calculation and practice countdown handle blank answers and untimed sessions', () => {
  const questions=[{id:'a',correctOption:0},{id:'b',correctOption:1},{id:'c',correctOption:2}] as AptitudeQuestion[];
  const responses=[{questionId:'a',selectedOption:0,flagged:false},{questionId:'b',selectedOption:0,flagged:true},{questionId:'c',selectedOption:null,flagged:false}] as AptitudeResponse[];
  assert.deepEqual(calculateSummary(questions,responses),{correct:1,incorrect:1,unanswered:1,accuracy:33.33});
  const deadline=1_000_000+30*60_000;
  assert.equal(secondsRemaining(deadline,1_000_000),1800);
  assert.equal(secondsRemaining(deadline,1_000_000+31*60_000),0);
  assert.equal(secondsRemaining(null,1_000_000),0);
});

test('remaining Aptitude features stay wired and removed features have no UI references', async () => {
  const service=await readFile('src/services/aptitude/aptitudeService.ts','utf8');
  const page=await readFile('src/pages/AptitudePracticePageV2.tsx','utf8');
  assert.match(service,/start_aptitude_attempt|api\/aptitude\/generate/);
  assert.match(service,/submitAptitudeAttempt/);
  assert.match(service,/listAptitudeMistakes/);
  assert.match(service,/listAptitudeBookmarks/);
  assert.match(service,/getDailyAptitudeChallenge/);
  assert.match(page,/5 Questions per Practice/);
  assert.match(page,/Learning.*hints and answer reveal/);
  assert.match(page,/Practice.*review after submission/);
  assert.match(page,/Timed.*countdown and auto-submit/);
  assert.match(page,/Retry notebook mistakes/);
  assert.match(page,/Practice bookmarks/);
  assert.match(page,/Solve More Questions/);
  assert.match(page,/Create Quiz.*Create Contest/);
  assert.doesNotMatch(page,/QuizMockPage|createQuizMock|Mock Tests|Open formula sheet/);
  assert.doesNotMatch(service,/AptitudeTestType|AptitudeMode|test_type/);
  assert.doesNotMatch(service,/GEMINI_API_KEY|GROQ_API_KEY|NVIDIA_API_KEY|NVIDIA_MODEL/);
});

test('shared NVIDIA alias and numbered Groq fallback handle a token authentication error', async () => {
  const calls = installAptitudeStartStubs({ candidates: [], nvidiaOnly: true, nvidiaStatus: 401, nvidiaError: 'invalid token' });
  delete process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API = 'test-nvidia-key';
  process.env.GROQ_API_KEY_02 = 'test-groq-key';
  assert.equal((await startRequest(['number-system'], 'easy', 5)).status, 200);
  assert.equal(calls.filter(c => c.host === 'integrate.api.nvidia.com').length, 1);
  assert.ok(calls.some(c => c.host === 'api.groq.com'));
});

test('direct arithmetic rejects wrong or equivalent multiple answers even if a reviewer approves', () => {
  assert.ok(arithmeticMismatch({question:'What is 25% of 240?',options:['50','60','80','40'],correctOption:0}));
  assert.ok(arithmeticMismatch({question:'What is 1 / 2?',options:['0.5','1/2','2','4'],correctOption:0}));
  assert.equal(arithmeticMismatch({question:'What is 6 * 8?',options:['48','60','80','40'],correctOption:0}),false);
});

test('five eligible mixed bank questions bypass providers in all modes, restore never generates', async () => {
  for (const practiceMode of ['practice','learning','timed']) {
    const candidates = [
      'How many positive divisors does 72 have?', 'Find the least common multiple of 7 and 2.',
      'Which integer is the square root of 256?', 'Compute the remainder when 119 is divided by 101.',
      'What is the next even number after 10?',
    ].map((question,i) => ({...makeCandidate(i,'number-system',i < 3 ? 'easy' : 'medium'),question}));
    const calls = installAptitudeStartStubs({candidates});
    const send = (restoreOnly:boolean) => startAttempt(new Request('http://localhost:5174/api/aptitude/generate',{
      method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
      body:JSON.stringify({requestId:crypto.randomUUID(),practiceMode,topicIds:['number-system'],difficulty:'mixed',
        questionCount:5,durationSeconds:practiceMode==='timed'?600:0,restoreOnly}),
    }));
    const response = await send(false);
    const body = await response.json();
    assert.equal(response.status,200,JSON.stringify(body));
    assert.equal(body.practiceMode,practiceMode);
    assert.equal(body.questions.length,5);
    assert.doesNotMatch(JSON.stringify(body),/correctOption|explanation/);
    candidates.length=0;
    assert.equal(await (await send(true)).json(),null);
    assert.equal(calls.filter(c=>c.path.includes('start_aptitude_attempt_with_questions')).length,1);
    assert.ok(calls.every(c=>c.host==='aptitude-test.supabase.co'));
  }
});

test('without app keys the authenticated Edge handler rechecks ownership and starts exactly once', async () => {
  const calls = installAptitudeStartStubs({candidates:[],nvidiaOnly:true});
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_API;
  delete process.env.GROQ_API_KEY_02;
  const stub = globalThis.fetch;
  let forwarded = 0;
  globalThis.fetch = async (input,init) => {
    if (String(input) !== 'https://aptitude-test.supabase.co/functions/v1/aptitude-generate') return stub(input,init);
    forwarded++;
    const request = new Request(input,init);
    assert.equal(request.headers.get('authorization'),'Bearer test-user-token');
    assert.doesNotMatch(await request.clone().text(),/key|prompt|correctOption/i);
    process.env.NVIDIA_API='test-nvidia-key';
    return handleStart(request,false);
  };
  const response = await startRequest(['number-system'],'easy',5);
  assert.equal(response.status,200);
  assert.equal((await response.json()).questions.length,5);
  assert.equal(forwarded,1);
  assert.equal(calls.filter(c=>c.path.endsWith('get_aptitude_question_candidates')).length,1);
  assert.equal(calls.filter(c=>c.path.endsWith('start_aptitude_attempt_with_questions')).length,1);
});

test('Aptitude manager rotates aliases, honors Retry-After, recovers, and discovers registered chat adapters', async t => {
  t.mock.timers.enable({apis:['Date'],now:100000});
  const env={NVIDIA_API:'alpha',NVIDIA_API_2:'beta',NVIDIA_API_KEY3:'gamma',SERPAPI_API_KEY:'excluded'};
  resetProviderHealth();
  assert.deepEqual(providers(false,env).map(x=>x.key),['alpha','beta','gamma']);
  assert.equal(providers(false,env)[0].key,'beta');
  penalize('beta',429,'7200',true);
  t.mock.timers.tick(7199000);
  assert.equal(providers(false,env).length,2);
  t.mock.timers.tick(1100);
  assert.equal(providers(false,env).length,3);
  assert.equal(providers(true,env).length,0);
  adapters.TESTCHAT={wire:'chat',model:'test',endpoint:'https://example.invalid'};
  try {
    assert.deepEqual(providers(false,{TESTCHAT_API_KEY:'test'}).map(c=>c.provider),['TESTCHAT']);
  } finally { delete adapters.TESTCHAT; }
});

test('concurrent identical starts share the missing-slot batch, while a new request gets fresh questions',async()=>{
  const calls=installAptitudeStartStubs({candidates:[makeCandidate(1,'number-system','easy')]});
  const id=crypto.randomUUID();
  const start=()=>startRequest(['number-system'],'easy',5,id);
  const responses=await Promise.all([start(),start()]);
  assert.ok(responses.every(r=>r.ok));
  const generations=()=>calls.filter(c=>c.host==='integrate.api.nvidia.com'&&isGenerationPrompt(providerPrompt(c)));
  assert.equal(generations().length,1);
  assert.equal(promptPlan(providerPrompt(generations()[0])).length,4);
  assert.equal(calls.filter(c=>c.path==='/auth/v1/user').length,2);
  assert.match(responses[0].headers.get('server-timing')||'',/persistence/);
  assert.ok((await startRequest(['number-system'],'easy',5)).ok);
  assert.equal(generations().length,2);
});

test('a rate limit during repair prevents further calls on that key',async()=>{
  const calls=installAptitudeStartStubs({candidates:[],arithmeticScenario:'repair-passes',
    nvidiaStatuses:[undefined,undefined,429]});
  await startRequest(['percentages'],'easy',5);
  assert.equal(calls.filter(c=>c.host==='integrate.api.nvidia.com').length,3);
  assert.ok(calls.some(c=>c.host==='generativelanguage.googleapis.com'));
});

test('Aptitude Edge workflow timing separates authorization, bank, provider and persistence',async()=>{
  const stats:Record<string,number[]>={};
  const record=(key:string,ms:number)=>(stats[key]??=[]).push(ms);
  const trials=process.env.APTITUDE_TIMING==='1'?20:1;
  for(let i=0;i<trials;i++){
    const calls=installAptitudeStartStubs({candidates:[]});
    const stub=globalThis.fetch;
    globalThis.fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      const start=performance.now();
      const local=url.host==='aptitude-test.supabase.co';
      if(trials>1)await new Promise(resolve=>setTimeout(resolve,local?12:45));
      const response=await stub(input,init);
      record(local?url.pathname:'modelCall',performance.now()-start);
      return response;
    };
    const started=performance.now();
    const result=await handleStart(new Request('http://localhost/functions/v1/aptitude-generate',{
      method:'POST',headers:{Authorization:'Bearer test-user-token','Content-Type':'application/json'},
      body:JSON.stringify({requestId:crypto.randomUUID(),practiceMode:'practice',topicIds:['number-system'],difficulty:'medium',questionCount:5,durationSeconds:0}),
    }),false);
    record('handler',performance.now()-started);
    assert.equal(result.status,200);
    assert.equal(calls.filter(c=>c.path==='/auth/v1/user').length,1);
    assert.equal(calls.filter(c=>c.path.endsWith('/start_aptitude_attempt_with_questions')).length,1);
    for(const metric of (result.headers.get('Server-Timing')||'').split(', ')){
      const [name,value]=metric.split(';dur=');
      if(value)record(name,Number(value));
    }
  }
  if(trials>1)for(const [name,ms] of Object.entries(stats)){
    ms.sort((a,b)=>a-b);
    console.log('TIMING',name,ms.length,...[.5,.95].map(q=>ms[Math.ceil(ms.length*q)-1].toFixed(1)));
  }
});
