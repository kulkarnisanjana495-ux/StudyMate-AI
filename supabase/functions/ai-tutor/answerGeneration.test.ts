import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTutorAnswerPrompt,
  detectTutorQuestionArchetype,
  retrieveTutorPages,
  tutorMarkGuidance,
} from './answerGeneration.ts';

const base = {
  question: 'Explain normalization in DBMS.',
  expertise: 'intermediate' as const,
  context: '',
  excerpts: '',
  pageNumbers: [] as number[],
};

test('mark guidance has distinct structures for 2, 5, 7, 8, 10 and 15 marks without forcing conclusions', () => {
  const two = tutorMarkGuidance(2);
  const five = tutorMarkGuidance(5);
  const seven = tutorMarkGuidance(7);
  const eight = tutorMarkGuidance(8);
  const ten = tutorMarkGuidance(10);
  const fifteen = tutorMarkGuidance(15);

  assert.match(two, /concise, direct/i);
  assert.match(two, /Omit unnecessary headings, examples, introductions, and conclusions/i);
  assert.match(five, /focused exam coverage/i);
  assert.match(five, /without.*forced conclusions/i);
  assert.match(seven, /developed explanation/i);
  assert.match(eight, /8 marks/i);
  assert.match(ten, /thorough, structured exam coverage/i);
  assert.match(fifteen, /comprehensive, high-depth/i);
  assert.equal(new Set([two, five, seven, eight, ten, fifteen]).size, 6);
});

test('custom marks scale coverage without padding or forcing conclusions', () => {
  const custom = tutorMarkGuidance(12);
  assert.match(custom, /custom 12-mark/);
  assert.match(custom, /proportionally/);
  assert.match(custom, /do not pad/);
  assert.match(custom, /boilerplate conclusion/i);
});

test('general generation prompt does not invoke or refer to PDF retrieval', () => {
  const prompt = buildTutorAnswerPrompt({ ...base, marks: 10, hasPdf: false });
  assert.match(prompt, /exam-focused academic study tutor/);
  assert.match(prompt, /10 marks/);
  assert.match(prompt, /empty integer array/);
  assert.doesNotMatch(prompt, /Relevant PDF excerpts|\[PDF page/);
});

test('PDF prompt preserves source grounding, mark guidance, and explicit insufficient-evidence behavior', () => {
  const prompt = buildTutorAnswerPrompt({
    ...base,
    marks: 15,
    hasPdf: true,
    excerpts: '[PDF page 4]\nNormalization reduces redundancy.',
    pageNumbers: [4],
  });
  assert.match(prompt, /Ground document claims primarily/);
  assert.match(prompt, /15 marks/);
  assert.match(prompt, /say so clearly/);
  assert.match(prompt, /never silently substitute/);
  assert.match(prompt, /\[PDF page 4\]/);
});

test('a no-match PDF question receives no unrelated fallback pages', () => {
  const pages = [
    { page_number: 1, content: 'Relational database normalization and functional dependencies.' },
    { page_number: 2, content: 'Transaction isolation and serializability.' },
  ];
  assert.deepEqual(retrieveTutorPages(pages, 'Explain photosynthesis in plants.'), []);
  assert.equal(retrieveTutorPages(pages, 'Explain normalization in database systems.')[0].page_number, 1);
});

test('changing the mark selection changes the next answer prompt', () => {
  const two = buildTutorAnswerPrompt({ ...base, marks: 2, hasPdf: false });
  const ten = buildTutorAnswerPrompt({ ...base, marks: 10, hasPdf: false });
  assert.notEqual(two, ten);
  assert.match(two, /Omit unnecessary headings/);
  assert.match(ten, /thorough, structured exam coverage/);
});

test('answer prompts enforce flexible exam formatting without repetitive Definition/Example/Conclusion boilerplate', () => {
  const shortPrompt = buildTutorAnswerPrompt({ ...base, marks: 2, hasPdf: false });
  assert.match(shortPrompt, /do not add unnecessary headings/i);
  assert.match(shortPrompt, /\*\*Example:\*\*/);

  const detailedPrompt = buildTutorAnswerPrompt({
    ...base,
    marks: 10,
    hasPdf: true,
    excerpts: '[PDF page 3]\nB-Tree.',
    pageNumbers: [3],
  });
  assert.match(detailedPrompt, /Markdown heading/i);
  assert.match(detailedPrompt, /bullet points/i);
  assert.match(detailedPrompt, /numbered lists/i);
  assert.match(detailedPrompt, /comparison table/i);
  assert.match(detailedPrompt, /\*\*Example:\*\*/);
  assert.match(detailedPrompt, /PDF page citations unchanged/);
  assert.match(detailedPrompt, /NEVER combine multiple numbered sections/i);
  assert.match(detailedPrompt, /NEVER add a Conclusion heading unless/i);
  assert.match(detailedPrompt, /Do NOT force a fixed/i);
  assert.doesNotMatch(detailedPrompt, /Required multi-line JSON answer shape example/);
});

test('context-aware question classification adapts prompt structure across all 7 exam question types', () => {
  // 1. Define
  assert.equal(detectTutorQuestionArchetype('Define isokinetic sampling.'), 'define');
  const definePrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'Define isokinetic sampling.',
    marks: 2,
    hasPdf: true,
    excerpts: '[PDF page 46]\nIsokinetic sampling matches nozzle velocity to stack velocity.',
    pageNumbers: [46],
  });
  assert.match(definePrompt, /Question type detected: Definition/);
  assert.match(definePrompt, /Do NOT add headings, examples, advantages, or a conclusion/);

  // 2. Explain
  assert.equal(detectTutorQuestionArchetype('Explain stack sampling.'), 'explain');
  const explainPrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'Explain stack sampling.',
    marks: 5,
    hasPdf: false,
  });
  assert.match(explainPrompt, /Question type detected: Topic Explanation/);
  assert.match(explainPrompt, /do NOT force a rigid Definition/i);

  // 3. Process/Design/Working (8 marks custom)
  assert.equal(
    detectTutorQuestionArchetype(
      'Discuss the design and working of a typical stack sampling train for 8 marks.',
    ),
    'process_working',
  );
  const trainPrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'Discuss the design and working of a typical stack sampling train for 8 marks.',
    marks: 8,
    hasPdf: true,
    excerpts: '[PDF page 46]\nA stack sampling train includes nozzle, probe, collector, flow meter, and vacuum pump.',
    pageNumbers: [46],
  });
  assert.match(trainPrompt, /Question type detected: Design \/ Process \/ Working/);
  assert.match(trainPrompt, /Components and Design/);
  assert.match(trainPrompt, /8 marks/);

  // 4. Differentiate / Compare
  assert.equal(
    detectTutorQuestionArchetype('Differentiate between wet and dry impingement.'),
    'compare',
  );
  const comparePrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'Differentiate between wet and dry impingement.',
    marks: 5,
    hasPdf: false,
  });
  assert.match(comparePrompt, /Question type detected: Comparison \/ Differentiation/);
  assert.match(comparePrompt, /Markdown comparison table/);

  // 5. List / Enumerate
  assert.equal(
    detectTutorQuestionArchetype('List the techniques used for particulate collection.'),
    'list',
  );
  const listPrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'List the techniques used for particulate collection.',
    marks: 5,
    hasPdf: true,
    excerpts: '[PDF page 47]\nFiltration, impingement, impaction.',
    pageNumbers: [47],
  });
  assert.match(listPrompt, /Question type detected: List \/ Enumeration/);
  assert.match(listPrompt, /Avoid unnecessary introductory paragraphs, examples, and concluding summaries/);

  // 6. Draw and explain (manual drawing guidance, never JSON or ASCII diagrams)
  assert.equal(detectTutorQuestionArchetype('Draw and explain computer architecture.'), 'draw_explain');
  const drawPrompt = buildTutorAnswerPrompt({
    ...base,
    question: 'Draw and explain computer architecture.',
    marks: 10,
    hasPdf: false,
  });
  assert.match(drawPrompt, /Question type detected: Diagram \/ Drawing Explanation/);
  assert.match(drawPrompt, /Note: I cannot draw or generate a visual diagram directly/);
  assert.match(drawPrompt, /### How to Draw the Diagram/);
  assert.match(drawPrompt, /NEVER (?:output|draw) ASCII/i);
  assert.doesNotMatch(drawPrompt, /\[\[STRUCTURED_DIAGRAM\]\]/);

  // 7. Numerical problem
  assert.equal(
    detectTutorQuestionArchetype(
      'Calculate the stack gas velocity when pitot velocity pressure is 12 mm H2O and gas density is 1.1 kg/m3.',
    ),
    'numerical',
  );
  const numericalPrompt = buildTutorAnswerPrompt({
    ...base,
    question:
      'Calculate the stack gas velocity when pitot velocity pressure is 12 mm H2O and gas density is 1.1 kg/m3.',
    marks: 5,
    hasPdf: false,
  });
  assert.match(numericalPrompt, /Question type detected: Numerical problem/);
  assert.match(numericalPrompt, /\*\*Given Data\*\*/);
  assert.match(numericalPrompt, /\*\*Formula\*\*/);
  assert.match(numericalPrompt, /\*\*Final Answer\*\*/);
});
