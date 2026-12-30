import type { StudyTaskItem, SubjectLevelSelection } from './shortPrepPriority';

export interface ShortPrepSupabaseClient {
  from: (table: string) => {
    upsert: (
      row: Record<string, unknown>,
      opts?: { onConflict?: string }
    ) => Promise<{ error: { message: string } | null }>;
    select: (columns: string) => {
      eq: (col: string, val: string) => {
        eq: (col2: string, val2: string) => {
          maybeSingle: () => Promise<{
            data: {
              subject_levels?: SubjectLevelSelection[];
              study_plan_tasks?: StudyTaskItem[];
            } | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
}

export async function saveShortPrepPlanToSupabase(
  supabaseClient: ShortPrepSupabaseClient,
  params: {
    userId: string;
    timetableId: string;
    selections: SubjectLevelSelection[];
    tasks: StudyTaskItem[];
  }
): Promise<void> {
  const { error } = await supabaseClient
    .from('exam_preparation_plans')
    .upsert(
      {
        user_id: params.userId,
        timetable_id: params.timetableId,
        mode: 'short_prep_5_days',
        subject_levels: params.selections,
        study_plan_tasks: params.tasks,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,timetable_id' }
    );

  if (error) {
    throw new Error(error.message);
  }
}

export async function loadShortPrepPlanFromSupabase(
  supabaseClient: ShortPrepSupabaseClient,
  userId: string,
  timetableId: string
): Promise<{ selections: SubjectLevelSelection[]; tasks: StudyTaskItem[] } | null> {
  const { data, error } = await supabaseClient
    .from('exam_preparation_plans')
    .select('subject_levels, study_plan_tasks')
    .eq('user_id', userId)
    .eq('timetable_id', timetableId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  if (!data) return null;

  return {
    selections: Array.isArray(data.subject_levels) ? data.subject_levels : [],
    tasks: Array.isArray(data.study_plan_tasks) ? data.study_plan_tasks : [],
  };
}
