import { allocateTriageDays, normalizeDiff, sortEmergencySubjectsByPreparation, type EmergencyExamItem } from '../../supabase/functions/_shared/triage';
export { allocateTriageDays, sortEmergencySubjectsByPreparation, type EmergencyExamItem };
import React from "react";
import { EMERGENCY_DAILY_SUBJECT_LIMIT, getDateKey, getStudyPlanPriorityScore } from "../lib/examPreparation";

export type TriageSubjectItem = EmergencyExamItem;

export interface EmergencyModePanelProps {
  items?: EmergencyExamItem[];
  daysRemaining?: number;
  firstStudyDate?: string;
  preparationDays?: number;
  forceEmergency?: boolean;
  isEmergency?: boolean;
  suppress?: boolean;
  notice?: string;
  actions?: React.ReactNode;
}

export function getEmergencyStudentNotice(notice?: string): string | undefined {
  if (!notice) return undefined;
  return /minutes?|duration|start\s*time|end\s*time|startTime|endTime|\b\d+\s*(?:seconds?|ms)\b/i.test(notice)
    ? 'The emergency plan could not be updated within the available study limits. Your saved plan and progress were not changed.'
    : notice;
}

export function allocateEmergencyStudySessions(items: readonly EmergencyExamItem[], preparationDays: number, dailySubjectLimit = EMERGENCY_DAILY_SUBJECT_LIMIT) {
  const groups: Record<'Difficult' | 'Medium' | 'Easy', EmergencyExamItem[]> = { Difficult: [], Medium: [], Easy: [] };
  items.forEach((item) => groups[normalizeDiff(item.difficulty)].push(item));
  const subjects = Object.values(groups).flat();
  const cap = Math.max(0, Math.floor(preparationDays)) * Math.max(0, Math.floor(dailySubjectLimit));
  const allocation = new Map<string, number>();
  subjects.forEach((item, index) => allocation.set(item.id || `${item.subject}:${index}`, 0));
  for (let slot = 0; slot < cap; slot += 1) {
    const next = subjects.map((item, index) => {
      const key = item.id || `${item.subject}:${index}`;
      const weight = Math.max(1, getStudyPlanPriorityScore(normalizeDiff(item.difficulty), (item.preparationLevel ?? item.prepLevel) as 'Beginner' | 'Intermediate' | 'Well Prepared' | undefined));
      return { key, index, score: weight / ((allocation.get(key) || 0) + 1) };
    }).filter(({ key }) => (allocation.get(key) || 0) < preparationDays)
      .sort((a, b) => b.score - a.score || a.index - b.index)[0];
    if (!next) break;
    allocation.set(next.key, (allocation.get(next.key) || 0) + 1);
  }
  const daysPerSubject = { Difficult: 0, Medium: 0, Easy: 0 };
  for (const tier of allocateTriageDays(items, preparationDays)) daysPerSubject[tier.key] = tier.days;
  return { groups, allocation, daysPerSubject, capacity: cap };
}

export const EmergencyModePanel: React.FC<EmergencyModePanelProps> = ({
  items = [],
  daysRemaining = 5,
  firstStudyDate = getDateKey(),
  preparationDays = daysRemaining,
  forceEmergency = false,
  isEmergency = false,
  suppress = false,
  notice, actions,
}) => {
  if (suppress) return null;
  if (!forceEmergency && !isEmergency && daysRemaining >= 5) return null;
  const wholeDays = Math.max(0, Math.floor(preparationDays));
  const activeTiers = allocateTriageDays(items, wholeDays, firstStudyDate);
  const studentNotice = getEmergencyStudentNotice(notice);
  const getPrepLabel = (subj: any): string => {
    const raw = subj?.preparationLevel ?? subj?.expertiseLevel ?? subj?.preparation ?? subj?.level;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  };

  const getExamDate = (subj: any): string => {
    return String(subj?.examDate ?? subj?.exam_date ?? subj?.date ?? '');
  };

  return (
    <section className="space-y-4 my-4" aria-label="Priority Triage Study Plan">
      <header className="rounded-2xl border border-rose-200 bg-rose-50 p-5 dark:border-rose-900/60 dark:bg-rose-950/25">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Emergency Triage Mode</h2>
          {actions}
        </div>
        {activeTiers.length ? <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          {wholeDays} preparation {wholeDays === 1 ? 'day' : 'days'} remaining. Complete your review before the first exam.
        </p> : <p role="status">No preparation days remain before the first examination.</p>}
      </header>
      {studentNotice && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">{studentNotice}</p>}
      {activeTiers.length > 0 && <div className="text-sm text-slate-600 dark:text-slate-300">
        {activeTiers.some(t => !t.days) ? "Suggested split across shared days" : "Suggested preparation days"}
        <div className="mt-1 flex flex-wrap gap-3">
          {activeTiers.map(t => <strong key={t.key}>{t.key} &middot; {t.label}</strong>)}
        </div>
      </div>}
      {activeTiers.map((tier) => {
        const sortedSubjects = tier.subjects;
        const count = sortedSubjects.length;
        const styleMap = {
          Difficult: {
            box: "border-rose-200/90 bg-rose-50/70 dark:border-rose-900/60 dark:bg-rose-950/25",
            dot: "bg-rose-500",
            pill: "bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-200",
          },
          Medium: {
            box: "border-amber-200/90 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/25",
            dot: "bg-amber-500",
            pill: "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200",
          },
          Easy: {
            box: "border-emerald-200/90 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/25",
            dot: "bg-emerald-500",
            pill: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-200",
          },
        } as const;
        const palette = styleMap[tier.key];
        return (
          <div
            key={tier.key}
            className={`rounded-2xl border p-5 space-y-3 ${palette.box}`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${palette.dot}`} />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  PRIORITY {tier.priorityNum}
                </span>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{tier.title}</h3><span className="text-xs text-slate-600 dark:text-slate-300">{tier.label}</span>
              </div>
              <span className={`text-xs font-medium px-3 py-1 rounded-full shrink-0 ${palette.pill}`}>
                {count} {count === 1 ? 'subject' : 'subjects'}
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">Start with beginner subjects. For the same preparation level, review the earlier exam first.</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {sortedSubjects.map((subj: any, idx: number) => {
                const prep = getPrepLabel(subj);
                const examDate = getExamDate(subj);
                return (
                  <div
                    key={subj?.id ?? `${subj?.subject ?? 'subj'}-${idx}`}
                    className="rounded-xl border border-slate-200/90 bg-white px-4 py-3 flex items-center justify-between gap-3 dark:border-slate-700 dark:bg-slate-900"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {idx + 1}. {subj?.subject ?? subj?.name ?? 'Subject'}
                      </div>
                      {examDate && (
                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Exam: {examDate}</div>
                      )}
                    </div>
                    {prep && (
                      <span className={`text-xs font-medium px-2.5 py-1 rounded-md shrink-0 ${palette.pill}`}>
                        {prep}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
};
