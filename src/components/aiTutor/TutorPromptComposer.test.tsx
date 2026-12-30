import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthProvider } from '../../hooks/useAuth';
import { AITutorPage } from '../../pages/AITutorPage';
import { TutorPromptComposer } from './TutorPromptComposer';

test('TutorPromptComposer renders textarea, accessible mic button beside input, and Send button', () => {
  const html = renderToStaticMarkup(
    <TutorPromptComposer
      value=""
      onChange={() => {}}
      onSubmit={() => {}}
      placeholder="Ask a study question or enter a topic"
    />
  );

  assert.match(html, /placeholder="Ask a study question or enter a topic"/);
  assert.match(html, /aria-label="Voice input not supported in this browser"/);
  assert.match(html, />Send<\/span>/);
  assert.match(html, /dark:bg-slate-900/);
  assert.match(html, /disabled=""/);
});

test('TutorPromptComposer disables textarea, mic button, and Send button while busy', () => {
  const html = renderToStaticMarkup(
    <TutorPromptComposer
      value="Explain recursion"
      onChange={() => {}}
      onSubmit={() => {}}
      placeholder="Ask a follow-up question"
      label="Question"
      busy={true}
    />
  );

  const disabledMatches = html.match(/disabled=""/g) ?? [];
  assert.equal(disabledMatches.length, 3);
  assert.match(html, /animate-spin/);
  assert.match(html, /<label for="[^"]+"[^>]*>Question<\/label>/);
});

test('AITutorPage renders initial prompt composer with Voice Mode mic control and PDF attachment upload', () => {
  const html = renderToStaticMarkup(
    <AuthProvider>
      <AITutorPage />
    </AuthProvider>
  );

  assert.match(html, /What would you like to learn\?/);
  assert.match(html, /Optional PDF attachment/);
  assert.match(html, /placeholder="Ask a study question, say hello, or enter a topic"/);
  assert.match(html, /aria-label="Voice input not supported in this browser"/);
});
