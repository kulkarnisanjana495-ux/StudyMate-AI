import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectPrintedPageMap,
  verifyTutorAnswerEvidence,
} from './aiTutorEvidence.ts';
import { resolveSearchQueryWithContext } from './aiTutorRetrieval.ts';

test('detectPrintedPageMap distinguishes physical PDF pages from printed textbook page numbers without shifting canonical IDs', () => {
  const pages = [
    { page_number: 1, content: 'PREFACE\nCourse syllabus and objectives\nPage i' },
    { page_number: 4, content: 'Chapter 1: Gas Scrubbing\nWet scrubbers remove SO2 via liquid absorption.\n- 1 -' },
    { page_number: 5, content: 'Chapter 2: Adsorption\nActivated carbon beds trap organic VOC vapors.\n- 2 -' },
    { page_number: 6, content: 'Chapter 3: Thermal Combustion\nThermal oxidizers operate at 760 C.\nPage 3' },
  ];

  const map = detectPrintedPageMap(pages);
  assert.equal(map.get(4)?.pdf_page, 4);
  assert.equal(map.get(4)?.printed_page, '1');
  assert.equal(map.get(4)?.offset, 3);
  assert.equal(map.get(5)?.pdf_page, 5);
  assert.equal(map.get(5)?.printed_page, '2');
  assert.equal(map.get(6)?.pdf_page, 6);
  assert.equal(map.get(6)?.printed_page, '3');
});

test('verifyTutorAnswerEvidence rejects fabricated page citations, re-binds misattributed pages, and flags unverified claims', () => {
  const pages = [
    { page_number: 4, content: 'Wet limestone scrubbing absorbs SO2 into calcium carbonate slurry in packed towers.\n- 1 -' },
    { page_number: 5, content: 'Activated carbon adsorption beds capture hydrophobic VOC vapors selectively.\n- 2 -' },
    { page_number: 9, content: 'Cyclone separators remove coarse particulate matter above 10 microns by centrifugal force.\n- 6 -' },
  ];
  const deliveredChunks = [
    { chunk_index: 0, page_number: 4, page_end: 4, heading: 'Absorption', content: pages[0].content, score: 14 },
    { chunk_index: 1, page_number: 5, page_end: 5, heading: 'Adsorption', content: pages[1].content, score: 13 },
    { chunk_index: 2, page_number: 9, page_end: 9, heading: 'Cyclones', content: pages[2].content, score: 6 },
  ];

  // LLM wrongly cites p9 for adsorption, correctly cites p4 for SO2 scrubbing, and hallucinates a cosmic plasma point citing p9!
  const answer = [
    '- Wet limestone scrubbing absorbs SO₂ into calcium carbonate slurry (p4).',
    '- Activated carbon adsorption beds capture hydrophobic VOC vapors selectively (p9).',
    '- Quantum plasma laser arrays disintegrate nuclear isotopes at 9000 Kelvin (p9).',
  ].join('\n');

  const verified = verifyTutorAnswerEvidence({
    answer,
    deliveredChunks,
    pages,
    selectedVisuals: [],
  });

  // Citations must include ONLY genuine verified pages [4, 5], NEVER hallucinated/misattributed [9]!
  assert.deepEqual(verified.verifiedPages, [4, 5]);
  assert.equal(verified.verifiedClaims.length, 2);
  assert.equal(verified.unsupportedClaims.length, 1);
  assert.equal(verified.summary.status, 'partially_verified');

  // Misattributed (p9) on adsorption sentence was repaired to (p5), and hallucinated (p9) on unverified sentence was stripped!
  assert.match(verified.cleanedAnswer, /Activated carbon adsorption beds capture hydrophobic VOC vapors selectively \(p5\)/);
  assert.doesNotMatch(verified.cleanedAnswer, /\(p9\)/);

  const page5Citation = verified.citations.find((c) => c.page_number === 5);
  assert.ok(page5Citation);
  assert.equal(page5Citation.printed_page, '2');
  assert.match(page5Citation.excerpt, /Activated carbon adsorption/);
});

test('verifyTutorAnswerEvidence blocks numerical contradictions when cited chunk contains different measurements', () => {
  const pages = [
    { page_number: 8, content: 'Thermal oxidizers operate between 650 C and 850 C to destroy VOC fumes.' },
  ];
  const deliveredChunks = [
    { chunk_index: 0, page_number: 8, page_end: 8, heading: 'Combustion', content: pages[0].content, score: 12 },
  ];

  const badAnswer = '- Catalytic scrubbers require 1900 C and 4500 atm pressure inside reactor tubes (p8).';
  const result = verifyTutorAnswerEvidence({
    answer: badAnswer,
    deliveredChunks,
    pages,
    selectedVisuals: [],
  });

  assert.deepEqual(result.verifiedPages, []);
  assert.equal(result.verifiedClaims.length, 0);
  assert.equal(result.summary.status, 'unverified');
});

test('resolveSearchQueryWithContext avoids contaminating standalone technical questions with unrelated prior chat topics', () => {
  const priorMessages = [
    { role: 'user', content: 'Explain electrostatic precipitator corona discharge voltage.' },
    { role: 'assistant', content: 'ESP uses 30-75 kV electrodes (p13).' },
  ];

  // Standalone question happens to contain "that" as a relative pronoun — must NOT inject ESP keywords!
  const standalone = 'Discuss gaseous control methods that remove SO2 and VOCs from exhaust streams.';
  assert.equal(resolveSearchQueryWithContext(standalone, priorMessages), standalone);

  // Genuine short referential follow-up MUST resolve prior ESP context
  const followUp = 'Explain its advantages.';
  const resolved = resolveSearchQueryWithContext(followUp, priorMessages);
  assert.match(resolved, /electrostatic/i);
  assert.match(resolved, /precipitator/i);
});
