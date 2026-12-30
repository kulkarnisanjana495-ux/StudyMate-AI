import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deduplicatePdfChunkList,
  estimateTokenCount,
  fitTutorPromptToBudget,
  formatBudgetedConversationHistory,
  GROQ_REQUEST_BUDGET,
  selectChunksWithinTokenBudget,
  type TutorPromptSpec,
} from './aiTutorBudget.ts';

test('deduplicatePdfChunkList removes duplicate chunks and overlapping repeated lines while preserving citations', () => {
  const result = deduplicatePdfChunkList([
    {
      chunk_index: 0,
      page_number: 3,
      page_end: 3,
      heading: 'Absorption',
      content: 'Absorption transfers soluble gases like SO₂ into liquid solvents inside packed towers.\nWet limestone scrubbing captures sulfur dioxide effectively in industrial flue streams.',
      score: 12,
    },
    {
      chunk_index: 1,
      page_number: 4,
      page_end: 4,
      heading: 'Condensation',
      content: 'Wet limestone scrubbing captures sulfur dioxide effectively in industrial flue streams.\nCondensation cools saturated VOC vapor streams below their dew point.',
      score: 10,
    },
    {
      chunk_index: 0,
      page_number: 3,
      page_end: 3,
      heading: 'Absorption',
      content: 'Duplicate index chunk should be skipped.',
      score: 9,
    },
  ]);

  assert.equal(result.chunks.length, 2);
  assert.equal(result.duplicateChunksRemoved, 1);
  assert.equal(result.duplicateLinesRemoved, 1);
  assert.match(result.chunks[1].content, /Condensation cools saturated VOC/);
  assert.doesNotMatch(result.chunks[1].content, /Wet limestone scrubbing/);
});

test('selectChunksWithinTokenBudget preserves multi-concept coverage across pages instead of dropping distinct concepts', () => {
  const question = 'Discuss absorption, adsorption, condensation, and combustion for SO2, NOx, CO, and VOCs.';
  const filler = 'Supplementary background engineering details about duct sizing and pressure drops. '.repeat(30);

  const selection = selectChunksWithinTokenBudget(
    [
      { chunk_index: 1, page_number: 3, page_end: 3, heading: 'Absorption', content: `Absorption captures SO2 into liquid scrubbers. ${filler}`, score: 15 },
      { chunk_index: 2, page_number: 4, page_end: 4, heading: 'Filler', content: filler + filler, score: 14 },
      { chunk_index: 3, page_number: 8, page_end: 8, heading: 'Combustion', content: `Combustion oxidizes CO and VOCs to CO2 at high temperature. ${filler}`, score: 11 },
      { chunk_index: 4, page_number: 9, page_end: 9, heading: 'Adsorption', content: `Adsorption traps VOCs on activated carbon and reduces NOx; condensation cools vapors. ${filler}`, score: 10 },
    ],
    question,
    900,
  );

  assert.ok(selection.pageNumbers.includes(3));
  assert.ok(selection.pageNumbers.includes(8));
  assert.ok(selection.pageNumbers.includes(9));
  assert.match(selection.excerpts, /Absorption/);
  assert.match(selection.excerpts, /Combustion/);
  assert.match(selection.excerpts, /Adsorption/);
});

test('formatBudgetedConversationHistory deduplicates current question and summarizes older turns compactly', () => {
  const currentQuestion = 'Explain stack particulate sampling with an isokinetic sampling train.';
  const history = [
    { role: 'user', content: 'What are primary ambient air pollutants?' },
    { role: 'assistant', content: 'Primary pollutants include particulate matter, SO₂, NOₓ, and CO. '.repeat(20) },
    { role: 'user', content: 'How is particulate concentration expressed in flue gas?' },
    { role: 'assistant', content: 'Concentration is measured in mg/Nm³ under standard conditions. '.repeat(20) },
    { role: 'user', content: 'What is cyclone separator efficiency?' },
    { role: 'assistant', content: 'Cyclones remove coarse particulates via centrifugal force. '.repeat(20) },
    { role: 'user', content: 'What role does a pitot tube play?' },
    { role: 'assistant', content: 'An S-type pitot tube measures stack gas velocity pressure ΔP.' },
    // Duplicate of current question should be stripped
    { role: 'user', content: currentQuestion },
  ];

  const budgeted = formatBudgetedConversationHistory(history, currentQuestion, 320);
  assert.ok(estimateTokenCount(budgeted.text) <= 340);
  assert.match(budgeted.text, /Earlier covered topics:/);
  assert.match(budgeted.text, /pitot tube/i);
  assert.equal(budgeted.duplicateRemoved >= 1, true);
  assert.doesNotMatch(budgeted.text, new RegExp(currentQuestion, 'i'));
});

test('fitTutorPromptToBudget keeps oversized structured RAG request within Groq budget without truncating question or system instructions', () => {
  const systemInstructions = 'You are an exam-focused, document-grounded academic tutor. Cite PDF page numbers accurately.';
  const answerContract = 'Return JSON only with answer, insufficient_evidence, general_knowledge_answer, source_pages, selected_visual_ids.';
  const question = 'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions including isokinetic velocity equations.';
  const bigParagraph = 'Isokinetic stack sampling equalizes nozzle velocity Vn and stack stream velocity Vs using calibrated orifices and particulate thimbles. '.repeat(40);

  const spec: TutorPromptSpec = {
    kind: 'structured_tutor_prompt',
    components: {
      systemInstructions,
      metadataHeader: 'Requested answer length: 8 marks.',
      answerContract,
      question,
      priorMessages: Array.from({ length: 12 }, (_, idx) => ({
        role: idx % 2 === 0 ? 'user' : 'assistant',
        content: `Turn ${idx}: ${bigParagraph}`,
      })),
      chunks: Array.from({ length: 10 }, (_, idx) => ({
        chunk_index: idx,
        page_number: idx + 1,
        page_end: idx + 1,
        heading: `Section ${idx + 1}`,
        content: `Page ${idx + 1} detail: ${bigParagraph}`,
        score: 20 - idx,
      })),
      pageNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      visualCatalog: '[Diagram id=v1 | PDF Page 5 | Title: Sampling Train]\nDescription: Detailed diagram labels.',
      compactVisualCatalog: '[Diagram id=v1 | PDF Page 5 | Title: Sampling Train]',
    },
    renderedPrompt: bigParagraph.repeat(12),
  };

  const fitted = fitTutorPromptToBudget(spec, 5000, GROQ_REQUEST_BUDGET);
  assert.ok(fitted.metrics.estimated_input_tokens <= GROQ_REQUEST_BUDGET.maxInputTokens + 150);
  assert.ok(
    fitted.metrics.estimated_input_tokens + fitted.metrics.reserved_output_tokens <= GROQ_REQUEST_BUDGET.maxTotalTokens + 150,
  );
  assert.ok(fitted.metrics.serialized_bytes <= GROQ_REQUEST_BUDGET.maxSerializedBytes);
  assert.ok(fitted.prompt.includes(question));
  assert.ok(fitted.prompt.includes(systemInstructions));
  assert.ok(fitted.prompt.includes(answerContract));

  // Retry reduction produces a strictly smaller payload
  const retryFitted = fitTutorPromptToBudget(spec, 5000, GROQ_REQUEST_BUDGET, { isRetryReduction: true });
  assert.ok(retryFitted.metrics.serialized_bytes < fitted.metrics.serialized_bytes);
  assert.ok(retryFitted.prompt.includes(question));
  assert.ok(retryFitted.prompt.includes(systemInstructions));
});
