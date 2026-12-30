import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fromMock, writes, selectedColumns } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  writes: [] as Array<{ values: Record<string, unknown>; filters: Record<string, unknown> }>,
  selectedColumns: [] as string[],
}));

vi.mock('../../lib/supabase', () => ({ supabase: { from: fromMock } }));

import { saveConfirmedExamSubjectPreferences } from './examTimetableSubjectService';

describe('exam timetable subject persistence', () => {
  beforeEach(() => {
    writes.splice(0);
    selectedColumns.splice(0);
    fromMock.mockReset();
    fromMock.mockImplementation((table: string) => {
      const values: Record<string, unknown> = {};
      const filters: Record<string, unknown> = {};
      const query: Record<string, any> = {};
      query.update = (next: Record<string, unknown>) => {
        Object.assign(values, next);
        return query;
      };
      query.eq = (key: string, value: unknown) => {
        filters[key] = value;
        return query;
      };
      query.select = (columns: string) => { selectedColumns.push(columns); return query; };
      query.maybeSingle = async () => {
        if (table !== 'exam_timetable_exams') return { data: null, error: new Error('Unexpected table') };
        const row = { id: filters.id, ...values };
        writes.push({ values: { ...values }, filters: { ...filters } });
        return { data: row, error: null };
      };
      return query;
    });
  });

  it('saves distinct difficulty and preparation values per confirmed subject without unrelated fields', async () => {
    await saveConfirmedExamSubjectPreferences('student-1', 'timetable-1', [
      { id: 'exam-1', difficulty: 'Difficult', preparationLevel: 'Beginner' },
      { id: 'exam-2', difficulty: 'Easy', preparationLevel: 'Well Prepared' },
    ]);

    expect(writes).toEqual([
      {
        values: { difficulty: 'Difficult', preparation_level: 'Beginner' },
        filters: { id: 'exam-1', user_id: 'student-1', timetable_id: 'timetable-1' },
      },
      {
        values: { difficulty: 'Easy', preparation_level: 'Well Prepared' },
        filters: { id: 'exam-2', user_id: 'student-1', timetable_id: 'timetable-1' },
      },
    ]);
    expect(selectedColumns).toEqual(['id, difficulty, preparation_level', 'id, difficulty, preparation_level']);
    expect(writes.every(({ values }) => !('department' in values))).toBe(true);
  });

  it('rejects incomplete preferences before writing', async () => {
    await expect(saveConfirmedExamSubjectPreferences('student-1', 'timetable-1', [
      { id: 'exam-1', difficulty: 'Difficult', preparationLevel: '' as never },
    ])).rejects.toThrow('Each examination requires its own difficulty and preparation level');
    expect(fromMock).not.toHaveBeenCalled();
  });
});
