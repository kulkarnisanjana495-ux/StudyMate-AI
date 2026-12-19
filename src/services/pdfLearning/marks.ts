const MAX_QUESTION_MARKS = 2_147_483_647;

export type CustomMarksResult = { marks: number; error: null } | { marks: null; error: string };

export function parseCustomMarks(input: string): CustomMarksResult {
  const value = input.trim();
  if (!value) return { marks: null, error: 'Enter marks before generating an answer.' };
  if (!/^\d+$/.test(value)) return { marks: null, error: 'Enter a positive whole number. Decimals and other characters are not allowed.' };

  const marks = Number(value);
  if (marks < 1) return { marks: null, error: 'Marks must be greater than zero.' };
  if (!Number.isSafeInteger(marks) || marks > MAX_QUESTION_MARKS) {
    return { marks: null, error: `Enter no more than ${MAX_QUESTION_MARKS.toLocaleString()} marks.` };
  }
  return { marks, error: null };
}

export { MAX_QUESTION_MARKS };
