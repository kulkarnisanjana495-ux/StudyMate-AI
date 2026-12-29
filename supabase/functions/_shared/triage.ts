/** Difficulty and preparation need carry equal weight. */
export function getStudyPlanPriorityScore(
  difficulty: string | undefined,
  preparationLevel: string | undefined,
): number {
  const normalize = (value: unknown) => String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const normalizedDifficulty = normalize(difficulty);
  const normalizedPreparation = normalize(preparationLevel);
  const difficultyRank = normalizedDifficulty === 'difficult' || normalizedDifficulty === 'hard' ? 3
    : normalizedDifficulty === 'medium' ? 2 : normalizedDifficulty === 'easy' ? 1 : 0;
  const preparationRank = normalizedPreparation === 'beginner' ? 3 : normalizedPreparation === 'intermediate' ? 2
    : ['wellprepared', 'advanced', 'wellpreparedadvanced'].includes(normalizedPreparation) ? 1 : 0;
  return difficultyRank && preparationRank ? 2 * (difficultyRank + preparationRank) : 0;
}

export interface EmergencyExamItem {
  id?: string;
  subject: string;
  examDate?: string;
  difficulty?: "Difficult" | "Medium" | "Easy" | string;
  prepLevel?: string;
  preparationLevel?: string;
  completed?: boolean;
}

const PREP_RANK: Record<string, number> = {
  beginner: 0,
  intermediate: 1,
  advanced: 2,
  "well prepared": 2,
};

export function sortEmergencySubjectsByPreparation<T extends EmergencyExamItem>(items: readonly T[]): T[] {
  const getRank = (item: EmergencyExamItem) => {
    const value = item.prepLevel ?? item.preparationLevel ?? '';
    return PREP_RANK[value.toLowerCase()] ?? 3;
  };
  return [...items].sort((a, b) => getRank(a) - getRank(b)
    || String(a.examDate || '').localeCompare(String(b.examDate || ''))
    || a.subject.localeCompare(b.subject));
}

export function normalizeDiff(d: unknown): "Difficult" | "Medium" | "Easy" {
  const v = typeof d === "string" ? d.toLowerCase() : "";
  if (v.includes("hard") || v.includes("diff")) return "Difficult";
  if (v.includes("easy") || v.includes("low")) return "Easy";
  return "Medium";
}

const categories = [
  { key: 'Difficult', title: 'Study Difficult Subjects', priorityNum: 1 },
  { key: 'Medium', title: 'Give Time to Medium Subjects', priorityNum: 2 },
  { key: 'Easy', title: 'Easy Subjects', priorityNum: 3 },
] as const;

export function allocateTriageDays(items: readonly EmergencyExamItem[], available: number, start?: string) {
  const days = Math.max(0, Math.floor(available));
  if (!days) return [];
  const active = items.filter(e => !e.completed && (!start || !e.examDate || e.examDate > start));
  const first = active.map(e => e.examDate).filter(Boolean).sort()[0];
  const tiers = categories.map(category => {
    const subjects = sortEmergencySubjectsByPreparation(active.filter(e => normalizeDiff(e.difficulty) === category.key));
    const weight = subjects.reduce((sum,e) => {
      const gap = first && e.examDate ? (Date.parse(e.examDate) - Date.parse(first)) / 86400000 : 0;
      const urgency = 1 + 1 / (1 + (gap || 0));
      return sum + urgency * getStudyPlanPriorityScore(category.key, e.preparationLevel || e.prepLevel || 'Intermediate');
    }, 0);
    return { ...category, subjects, weight, days: 0, label: '' };
  }).filter(t => t.subjects.length);
  if (!tiers.length) return [];
  if (days < tiers.length) {
    // Count a shared calendar day only once, under its first category.
    tiers.forEach((t,i) => {
      t.days = Number(i < days);
      t.label = i < days ? 'Day ' + (i+1) : 'Share Day ' + days;
    });
    return tiers;
  }
  // Reserve one day per category, then distribute extras by largest remainder.
  const total = tiers.reduce((sum,t) => sum + t.weight, 0);
  let extras = days - tiers.length;
  const quotas = tiers.map(t => ({ t, quota: extras * t.weight / total }));
  for (const {t, quota} of quotas) {
    t.days = 1 + Math.floor(quota);
    extras -= Math.floor(quota);
  }
  quotas.sort((a,b) => (b.quota % 1) - (a.quota % 1) || a.t.priorityNum - b.t.priorityNum);
  for (const {t} of quotas.slice(0,extras)) t.days++;
  for (const tier of tiers) tier.label = tier.days + (tier.days === 1 ? ' day' : ' days');
  return tiers;
}

