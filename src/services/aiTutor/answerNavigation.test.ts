import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findLatestAssistantMessage,
  findPairedAssistantMessage,
  getTutorAnswerElementId,
  getTutorQuestionElementId,
  scrollToTutorAnswerById,
} from './answerNavigation.ts';

test('Go to Answer navigation resolves paired and latest answers for live and saved conversations', () => {
  const savedMessages = [
    { id: '11111111-1111-4111-8111-111111111111', role: 'user' as const, content: 'Explain thermal power plant.' },
    { id: '22222222-2222-4222-8222-222222222222', role: 'assistant' as const, content: 'Steam cycle answer.' },
    { id: '33333333-3333-4333-8333-333333333333', role: 'user' as const, content: 'Draw OSI model.' },
    { id: '44444444-4444-4444-8444-444444444444', role: 'assistant' as const, content: '7-layer OSI answer.' },
  ];

  assert.equal(
    getTutorQuestionElementId('11111111-1111-4111-8111-111111111111'),
    'tutor-question-11111111-1111-4111-8111-111111111111',
  );
  assert.equal(
    getTutorAnswerElementId('22222222-2222-4222-8222-222222222222'),
    'tutor-answer-22222222-2222-4222-8222-222222222222',
  );

  const firstPaired = findPairedAssistantMessage(savedMessages, '11111111-1111-4111-8111-111111111111');
  assert.equal(firstPaired?.id, '22222222-2222-4222-8222-222222222222');

  const latest = findLatestAssistantMessage(savedMessages);
  assert.equal(latest?.id, '44444444-4444-4444-8444-444444444444');

  const scrollCalls: Array<{ behavior?: ScrollBehavior; block?: ScrollLogicalPosition }> = [];
  const focusCalls: Array<{ preventScroll?: boolean }> = [];
  const scrolledIds: string[] = [];

  const mockDoc = {
    getElementById(id: string) {
      scrolledIds.push(id);
      if (id !== 'tutor-answer-22222222-2222-4222-8222-222222222222') return null;
      return {
        scrollIntoView(opts?: ScrollIntoViewOptions) {
          scrollCalls.push({ behavior: opts?.behavior, block: opts?.block });
        },
        focus(opts?: FocusOptions) {
          focusCalls.push({ preventScroll: opts?.preventScroll });
        },
      } as unknown as HTMLElement;
    },
  };

  assert.equal(
    scrollToTutorAnswerById('22222222-2222-4222-8222-222222222222', { doc: mockDoc }),
    true,
  );
  assert.deepEqual(scrolledIds, ['tutor-answer-22222222-2222-4222-8222-222222222222']);
  assert.deepEqual(scrollCalls, [{ behavior: 'smooth', block: 'start' }]);
  assert.deepEqual(focusCalls, [{ preventScroll: true }]);

  assert.equal(
    scrollToTutorAnswerById('missing-id', { doc: mockDoc }),
    false,
  );
});
