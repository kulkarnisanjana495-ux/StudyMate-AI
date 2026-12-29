export type DifficultyLevel = 'Easy' | 'Medium' | 'Difficult';
export type PreparationLevel = 'Beginner' | 'Intermediate' | 'Advanced';

export const SHORT_PREP_MAX_DAYS = 5;

export const SHORT_PREP_WARNING_MESSAGE =
  'Your examinations are approaching! You have only 5 days or fewer to prepare. Please select the difficulty level and your preparation level for each subject carefully. Your study plan will prioritize subjects according to your preparation needs.';

export const DIFFICULT_GROUP_MESSAGE =
  'First, concentrate on these difficult subjects. Give them more attention and revise the important concepts carefully before moving to the medium-level subjects.';

export const MEDIUM_GROUP_MESSAGE =
  'Once you finish revising the difficult subjects, move on to these medium-level subjects. Focus on understanding the important concepts and practising questions.';

export const EASY_GROUP_MESSAGE =
  'Finally, revise these easy subjects. Focus on important points, definitions and quick revision.';

export interface ExamTimetableItem {
  id: string;
  subject: string;
  examDate: string;
}

export interface SubjectLevelSelection {
  subjectKey: string;
  subject: string;
  examDate: string;
  daysRemaining: number;
  difficulty: DifficultyLevel;
  preparation: PreparationLevel;
}

export interface StudyTaskItem {
  id: string;
  subjectKey: string;
  subject: string;
  examDate: string;
  difficulty: DifficultyLevel;
  preparation: PreparationLevel;
  title: string;
  focusType: 'concepts' | 'practice' | 'revision';
  allocatedMinutes: number;
  status: 'Pending' | 'Completed';
}

export function normalizeSubjectKey(subject: string, examDate: string): string {
  return `${subject.trim().toLowerCase()}__${examDate.trim()}`;
}

export function parseDaysRemaining(rawDate: string, now = new Date()): number | null {
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  let year: number;
  let month: number;
  let day: number;

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  const dmy = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(trimmed);

  if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  } else {
    return null;
  }

  const examMidnight = new Date(year, month - 1, day).getTime();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (Number.isNaN(examMidnight)) return null;

  return Math.round((examMidnight - todayMidnight) / (1000 * 60 * 60 * 24));
}

export function hasShortPrepWindow(items: ExamTimetableItem[]): boolean {
  return items.some((item) => {
    const days = parseDaysRemaining(item.examDate);
    return days !== null && days >= 0 && days <= SHORT_PREP_MAX_DAYS;
  });
}

export function deduplicateTimetableItems(items: ExamTimetableItem[]): ExamTimetableItem[] {
  const seen = new Map<string, ExamTimetableItem>();
  for (const item of items) {
    const subject = item.subject.trim();
    const examDate = item.examDate.trim();
    if (!subject || !examDate) continue;
    const key = normalizeSubjectKey(subject, examDate);
    if (!seen.has(key)) {
      seen.set(key, { ...item, subject, examDate });
    }
  }
  return Array.from(seen.values());
}

const DIFFICULTY_WEIGHT: Record<DifficultyLevel, number> = {
  Difficult: 3,
  Medium: 2,
  Easy: 1,
};

const PREP_WEIGHT: Record<PreparationLevel, number> = {
  Beginner: 3,
  Intermediate: 2,
  Advanced: 1,
};

export function getPriorityScore(selection: SubjectLevelSelection): number {
  const diffScore = DIFFICULTY_WEIGHT[selection.difficulty] * 10;
  const prepScore = PREP_WEIGHT[selection.preparation] * 4;
  const urgencyBonus = Math.max(0, SHORT_PREP_MAX_DAYS - selection.daysRemaining) * 2;
  return diffScore + prepScore + urgencyBonus;
}

export function generateShortPrepTasks(
  selections: SubjectLevelSelection[],
  existingStatuses: Record<string, 'Pending' | 'Completed'> = {}
): StudyTaskItem[] {
  const sorted = [...selections].sort((a, b) => {
    const scoreDiff = getPriorityScore(b) - getPriorityScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining;
    return a.subject.localeCompare(b.subject);
  });

  const tasks: StudyTaskItem[] = [];

  for (const item of sorted) {
    const totalMinutes =
      DIFFICULTY_WEIGHT[item.difficulty] * 45 + PREP_WEIGHT[item.preparation] * 25;

    const specs: Array<{
      suffix: string;
      focusType: StudyTaskItem['focusType'];
      ratio: number;
      label: string;
    }> =
      item.difficulty === 'Difficult'
        ? [
            { suffix: 'core', focusType: 'concepts', ratio: 0.55, label: 'Deep concept revision' },
            { suffix: 'drill', focusType: 'practice', ratio: 0.45, label: 'Targeted problem practice' },
          ]
        : item.difficulty === 'Medium'
          ? [
              { suffix: 'concepts', focusType: 'concepts', ratio: 0.45, label: 'Core concepts review' },
              { suffix: 'qbank', focusType: 'practice', ratio: 0.55, label: 'Question bank practice' },
            ]
          : [
              { suffix: 'notes', focusType: 'revision', ratio: 0.6, label: 'Key points & definitions' },
              { suffix: 'quick', focusType: 'revision', ratio: 0.4, label: 'Quick formula/summary pass' },
            ];

    for (const spec of specs) {
      const taskId = `${item.subjectKey}::${spec.suffix}`;
      tasks.push({
        id: taskId,
        subjectKey: item.subjectKey,
        subject: item.subject,
        examDate: item.examDate,
        difficulty: item.difficulty,
        preparation: item.preparation,
        title: `${item.subject} - ${spec.label}`,
        focusType: spec.focusType,
        allocatedMinutes: Math.max(15, Math.round((totalMinutes * spec.ratio) / 5) * 5),
        status: existingStatuses[taskId] ?? 'Pending',
      });
    }
  }

  return tasks;
}
