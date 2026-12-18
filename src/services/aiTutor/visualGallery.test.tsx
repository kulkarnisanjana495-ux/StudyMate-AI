import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantMarkdown } from './AssistantMarkdown';
import { formatTutorAnswerForClipboard } from './answerClipboard';
import { formatMarkdownForSpeech } from './speechVoice';
import { formatStructuredDiagramToken } from '../../../supabase/functions/_shared/aiTutorDiagram';

test('AssistantMarkdown renders manual drawing instructions cleanly and strips legacy diagram tokens without rendering diagrams', () => {
  const manualAnswer = [
    '### Working of a Thermal Power Plant',
    '',
    'Note: I cannot draw or generate a visual diagram directly. However, I can provide the complete explanation and step-by-step instructions to help you draw the diagram correctly.',
    '',
    '**Components & Working:**',
    '1. **Boiler:** Produces high-pressure superheated steam.',
    '2. **Steam Turbine:** Expands steam to drive the **Generator**.',
    '',
    '| Component | Circuit |',
    '| --- | --- |',
    '| Boiler | Steam & Feedwater |',
    '| Cooling Tower | Cooling-Water |',
    '',
    '### How to Draw the Diagram',
    '',
    '1. Draw **Boiler** on the left feeding **Steam Turbine** and **Condenser** in the middle row.',
    '2. Keep the **Cooling Tower** loop connected solely to **Condenser** at the bottom.',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={manualAnswer} />);
  assert.match(html, /Note: I cannot draw or generate a visual diagram directly/);
  assert.match(html, /How to Draw the Diagram/);
  assert.match(html, /<table[\s>]/);
  assert.doesNotMatch(html, /data-testid="tutor-structured-diagram"/);
  assert.doesNotMatch(html, /data-testid="tutor-diagram-gallery"/);
  assert.doesNotMatch(html, /<svg[^>]*role="img"/);
  assert.doesNotMatch(html, /Regenerate Diagram/i);

  // Copy & TTS work normally on rich explanations + drawing instructions
  const copied = formatTutorAnswerForClipboard(manualAnswer, [], { includeReferences: true });
  assert.match(copied.plainText, /How to Draw the Diagram/);
  assert.match(copied.plainText, /Boiler/);
  assert.doesNotMatch(copied.html, /<svg/);

  const speechText = formatMarkdownForSpeech(manualAnswer);
  assert.match(speechText, /How to Draw the Diagram/);
  assert.doesNotMatch(speechText, /\[\[STRUCTURED_DIAGRAM/);
});

test('AssistantMarkdown strips legacy saved [[STRUCTURED_DIAGRAM:...]] tokens, [[PDF_DIAGRAM:...]] tokens, and ASCII box art without error banners', () => {
  const legacyToken = formatStructuredDiagramToken({
    id: 'legacy-thermal',
    title: 'Legacy Thermal Diagram',
    diagram_type: 'engineering_block',
    layout: 'horizontal',
    source: 'ai_generated',
    nodes: [
      { id: 'boiler', label: 'Boiler', group: 'steam' },
      { id: 'turbine', label: 'Turbine', group: 'steam' },
    ],
    edges: [{ from: 'boiler', to: 'turbine', label: 'Steam' }],
  });

  const legacyMixedAnswer = [
    '### Construction and Working of a Thermal Power Plant',
    '',
    '**Diagram:**',
    legacyToken,
    '[[PDF_DIAGRAM:vis-thermal-5]]',
    '```text',
    '+-------------+   High-Pressure Steam   +-----------+',
    '|   Boiler    | ----------------------> |  Turbine  |',
    '+-------------+                         +-----------+',
    '```',
    '',
    '**Components:**',
    '1. **Boiler:** Produces superheated steam.',
    '2. **Steam Turbine:** Converts thermal energy to mechanical energy.',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={legacyMixedAnswer} />);
  assert.doesNotMatch(html, /\+-------------+\+/);
  assert.doesNotMatch(html, /<pre[\s>]/);
  assert.doesNotMatch(html, /\[\[STRUCTURED_DIAGRAM:/);
  assert.doesNotMatch(html, /\[\[PDF_DIAGRAM:/);
  assert.doesNotMatch(html, /data-testid="tutor-structured-diagram"/);
  assert.doesNotMatch(html, /Use Regenerate Diagram/i);
  assert.match(html, /Boiler/);
  assert.match(html, /Steam Turbine/);
});
