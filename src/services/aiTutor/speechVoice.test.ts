import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSpeechTranscript,
  extractSpeechTranscript,
  formatMarkdownForSpeech,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechRecognitionError,
  mergePromptWithTranscript,
} from './speechVoice';

test('getSpeechRecognitionConstructor detects standard, webkit-prefixed, and unsupported browsers', () => {
  class MockSpeechRecognition {}
  class MockWebkitRecognition {}

  assert.equal(getSpeechRecognitionConstructor(undefined), null);
  assert.equal(getSpeechRecognitionConstructor({}), null);
  assert.equal(isSpeechRecognitionSupported({}), false);

  assert.equal(
    getSpeechRecognitionConstructor({ SpeechRecognition: MockSpeechRecognition }),
    MockSpeechRecognition
  );
  assert.equal(
    getSpeechRecognitionConstructor({ webkitSpeechRecognition: MockWebkitRecognition }),
    MockWebkitRecognition
  );
  assert.equal(
    isSpeechRecognitionSupported({ webkitSpeechRecognition: MockWebkitRecognition }),
    true
  );
});

test('isSpeechSynthesisSupported detects browser SpeechSynthesis availability', () => {
  class MockUtterance {}
  assert.equal(isSpeechSynthesisSupported(undefined), false);
  assert.equal(isSpeechSynthesisSupported({}), false);
  assert.equal(
    isSpeechSynthesisSupported({
      speechSynthesis: { speak: () => {} },
      SpeechSynthesisUtterance: MockUtterance,
    }),
    true
  );
});

test('mapSpeechRecognitionError maps permission denial and hardware errors to friendly messages', () => {
  assert.match(mapSpeechRecognitionError('not-allowed'), /Microphone access was denied/);
  assert.match(mapSpeechRecognitionError('service-not-allowed'), /Microphone access was denied/);
  assert.match(mapSpeechRecognitionError('audio-capture'), /No working microphone/);
  assert.match(mapSpeechRecognitionError('no-speech'), /No speech was detected/);
  assert.match(mapSpeechRecognitionError('network'), /network error/);
  assert.equal(mapSpeechRecognitionError('aborted'), '');
});

test('extractSpeechTranscript and mergePromptWithTranscript combine final and interim speech cleanly', () => {
  const { finalTranscript, interimTranscript } = extractSpeechTranscript({
    results: [
      { isFinal: true, length: 1, 0: { transcript: 'Explain binary' } },
      { isFinal: false, length: 1, 0: { transcript: 'search trees' } },
    ],
  });

  assert.equal(finalTranscript, 'Explain binary');
  assert.equal(interimTranscript, 'search trees');

  assert.equal(
    mergePromptWithTranscript('', `${finalTranscript} ${interimTranscript}`),
    'Explain binary search trees'
  );
  assert.equal(
    mergePromptWithTranscript('Topic:', `${finalTranscript} ${interimTranscript}`),
    'Topic: Explain binary search trees'
  );
  assert.equal(mergePromptWithTranscript('Hello', 'world', 8), 'Hello wo');
});

test('formatMarkdownForSpeech cleans markdown syntax into natural spoken text', () => {
  const input = [
    '## Binary Search Trees',
    '',
    'A **BST** satisfies:',
    '- Left subtree < *root*',
    '- Right subtree > [details](https://example.com)',
    '',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');

  const spoken = formatMarkdownForSpeech(input);
  assert.equal(
    spoken,
    'Binary Search Trees. A BST satisfies: Left subtree < root Right subtree > details. code block omitted.'
  );
});

test('interim revisions and repeated finals replace slots, including mobile cumulative hypotheses',()=>{
  const read=createSpeechTranscript();
  const emit=(i:number,...text:string[])=>read({resultIndex:i,results:text.map(t=>({isFinal:t.startsWith('!'),length:1,0:{transcript:t.replace(/^!/,'')}}))});
  assert.equal(emit(0,'Explain').interimTranscript,'Explain');
  assert.equal(emit(0,'Explain').interimTranscript,'Explain');
  assert.equal(emit(1,'Explain','Explain the OSI').interimTranscript,'Explain the OSI');
  assert.equal(emit(0,'!Explain','Explain the OSI model').interimTranscript,'the OSI model');
  assert.equal(emit(1,'!Explain','!Explain the OSI model').finalTranscript,'Explain the OSI model');
  assert.equal(emit(0,'!Explain','!Explain the OSI model').finalTranscript,'Explain the OSI model');
  assert.equal(emit(0,'!in detail').finalTranscript,'Explain the OSI model in detail');
  assert.equal(emit(0,'!in detail').finalTranscript,'Explain the OSI model in detail');
  assert.equal(emit(0).finalTranscript,'Explain the OSI model in detail');
});
test('dictation preserves intentional repetition and caps long questions',()=>{
  const read=createSpeechTranscript();
  const words=['very','very','good good'].map(transcript=>({isFinal:true,length:1,0:{transcript}}));
  assert.equal(read({results:words}).finalTranscript,'very very good good');
  assert.equal(mergePromptWithTranscript('Typed', 'question '.repeat(500),2000).length,2000);
});

const mobileWords='Could you please explain what is the meaning of'.split(' ');
const mobileSequence=[2,3,3,4,4,5,6,7,8,9].map(n=>mobileWords.slice(0,n).join(' '));
const speechRow=(transcript:string,isFinal=true)=>({0:{transcript},length:1,isFinal});
for(const mode of ['interim','final','adjacent finals','adjacent interims']){
  test('mobile cumulative '+mode+' produces one question',()=>{
    const read=createSpeechTranscript();
    const rows:ReturnType<typeof speechRow>[]=[];
    let output='';
    for(const text of mobileSequence){
      const final=mode.includes('final');
      if(!mode.startsWith('adjacent'))rows.length=0;
      rows.push(speechRow(text,final));
      const result=read({results:rows,resultIndex:rows.length-1});
      output=[result.finalTranscript,result.interimTranscript].filter(Boolean).join(' ');
      assert.equal(output,text);
    }
    assert.equal(output,'Could you please explain what is the meaning of');
  });
}
test('speech handles reset, multiple final slots, Unicode and older replay',()=>{
  const read=createSpeechTranscript();
  const emit=(...words:string[])=>read({resultIndex:0,results:words.map(t=>speechRow(t))}).finalTranscript;
  assert.equal(emit('very','very','important'),'very very important');
  assert.equal(emit(),'very very important');
  assert.equal(emit('Very very important!'),'Very very important!');
  assert.equal(emit('Very very'),'Very very important!');
  const second=createSpeechTranscript();
  const text='\u0915\u0948\u0938\u0947 \u0939\u094b';
  assert.equal(second({results:[speechRow(text),speechRow(text+'?')]}).finalTranscript,text+'?');
  const long='very very important '.repeat(80).trim();
  assert.equal(createSpeechTranscript()({results:[speechRow(long),speechRow(long)]}).finalTranscript,long);
});

test('a reset can grow only its latest finalized segment',()=>{
  const read=createSpeechTranscript();
  const emit=(s:string)=>read({resultIndex:0,results:[speechRow(s)]}).finalTranscript;
  assert.equal(emit('Explain'),'Explain');
  assert.equal(emit('binary search'),'Explain binary search');
  assert.equal(emit('binary search trees'),'Explain binary search trees');
  assert.equal(read({resultIndex:1,results:[speechRow('binary search trees'),speechRow('binary search trees again')]}).finalTranscript,'Explain binary search trees again');
});
