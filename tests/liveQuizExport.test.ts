import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { exportLiveQuizResultsPdf, exportLiveQuizResultsExcel } from '../src/services/liveQuizArena/liveQuizArenaExports';
import type { LiveQuizResultRow } from '../src/services/liveQuizArena/liveQuizArenaService';

test('Live Quiz results still export as PDF and XLSX', async () => {
  const rows = [{
    participant_id: 'test', attempt_id: null, rank: 1, usn: 'S001', name: 'Sample Student',
    department: 'Math', year_of_study: '1', branch: 'Science', division: 'A',
    marks_obtained: 4, total_marks: 5, correct_answers: 4, incorrect_answers: 1,
    unanswered_questions: 0, accuracy_percentage: 80, time_taken_ms: 12000,
    answered_count: 5, question_count: 5, submitted_at: null, submission_status: 'submitted',
  }] satisfies LiveQuizResultRow[];
  const cwd = process.cwd();
  const folder = 'node_modules/.cache/export-test';
  mkdirSync(folder, {recursive: true});
  try {
    process.chdir(folder);
    const title = 'Results_' + process.pid;
    exportLiveQuizResultsPdf(title, rows, 'rank');
    const bytes = readFileSync(title + '_rank_results.pdf');
    assert.equal(bytes.subarray(0,5).toString(), '%PDF-');
    assert.ok(bytes.includes('Sample Student'));
    let file = '';
    Object.defineProperty(globalThis, 'document', { configurable:true, value:{
      createElement: () => ({ download: '', click() { file = this.download; } }),
    }});
    await exportLiveQuizResultsExcel(title, rows, 'rank');
    assert.equal(file, title + '_rank_results.xlsx');
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
    process.chdir(cwd);
  }
});
