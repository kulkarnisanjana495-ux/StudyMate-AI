import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onlyAnsweredQuestionHistory, type PdfQuestionHistory } from '../src/services/pdfLearning/questionService';

function historyItem(id: string, status: string, createdAt: string): PdfQuestionHistory {
  return {
    id,
    user_id: 'user-1',
    subject_id: 'subject-1',
    document_id: 'document-1',
    document_name: 'notes.pdf',
    question: 'Question ' + id,
    marks: 5,
    answer: status === 'answered' ? 'Answer ' + id : null,
    source_pages: [],
    status,
    error_message: null,
    created_at: createdAt,
  } as PdfQuestionHistory;
}

test('history list keeps only answered items and preserves newest-first ordering', () => {
  const records = [
    historyItem('newest-answered', 'answered', '2026-11-17T10:00:00Z'),
    historyItem('pending', 'pending', '2026-11-17T09:00:00Z'),
    historyItem('processing', 'processing', '2026-11-17T08:00:00Z'),
    historyItem('failed', 'failed', '2026-11-17T07:00:00Z'),
    historyItem('unsupported', 'unsupported', '2026-11-17T06:00:00Z'),
    historyItem('other', 'other', '2026-11-17T05:00:00Z'),
    historyItem('older-answered', 'answered', '2026-11-17T04:00:00Z'),
  ];

  assert.deepEqual(
    onlyAnsweredQuestionHistory(records).map((item) => item.id),
    ['newest-answered', 'older-answered'],
  );
});
