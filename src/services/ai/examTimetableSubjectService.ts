import type { ExamDifficulty, PreparationLevel } from '../../lib/examPreparation';
import { supabase } from '../../lib/supabase';

export type ConfirmedExamSubjectPreferences = {
  id: string;
  difficulty: Exclude<ExamDifficulty, 'Hard'>;
  preparationLevel: PreparationLevel;
};

const validDifficulties = new Set(['Easy', 'Medium', 'Difficult']);
const validPreparationLevels = new Set(['Beginner', 'Intermediate', 'Well Prepared']);

export async function saveConfirmedExamSubjectPreferences(
  userId: string,
  timetableId: string,
  preferences: ConfirmedExamSubjectPreferences[],
): Promise<void> {
  if (!userId || !timetableId || !preferences.length) throw new Error('A signed-in student, timetable, and subject preferences are required.');
  if (new Set(preferences.map(({ id }) => id)).size !== preferences.length) throw new Error('Duplicate examination IDs were included in the preference save.');
  if (preferences.some(({ id, difficulty, preparationLevel }) => !id
    || !validDifficulties.has(difficulty) || !validPreparationLevels.has(preparationLevel))) {
    throw new Error('Each examination requires its own difficulty and preparation level.');
  }

  const results = await Promise.all(preferences.map(({ id, difficulty, preparationLevel }) => supabase
    .from('exam_timetable_exams')
    .update({ difficulty, preparation_level: preparationLevel })
    .eq('id', id)
    .eq('user_id', userId)
    .eq('timetable_id', timetableId)
    .select('id, difficulty, preparation_level')
    .maybeSingle()));
  const failedIndex = results.findIndex(({ data, error }, index) => error
    || !data
    || data.id !== preferences[index].id
    || data.difficulty !== preferences[index].difficulty
    || data.preparation_level !== preferences[index].preparationLevel);
  if (failedIndex >= 0) {
    const failed = results[failedIndex];
    throw Object.assign(new Error(failed.error?.message
      || `Study preferences were not verified for examination ${preferences[failedIndex].id}.`), {
      code: failed.error?.code,
      operation: 'save_subject_study_preferences',
    });
  }
}
