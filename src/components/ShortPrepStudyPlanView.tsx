import React from 'react';
import {
  DIFFICULT_GROUP_MESSAGE,
  EASY_GROUP_MESSAGE,
  MEDIUM_GROUP_MESSAGE,
  type DifficultyLevel,
  type StudyTaskItem,
  type SubjectLevelSelection,
} from '../lib/shortPrepPriority';

interface ShortPrepStudyPlanViewProps {
  selections: SubjectLevelSelection[];
  tasks: StudyTaskItem[];
  onToggleTaskStatus: (taskId: string) => void;
  onEditLevels: () => void;
}

const GROUPS: Array<{
  level: DifficultyLevel;
  heading: string;
  guidance: string;
}> = [
  {
    level: 'Difficult',
    heading: 'Difficult Subjects — Prepare These First',
    guidance: DIFFICULT_GROUP_MESSAGE,
  },
  {
    level: 'Medium',
    heading: 'Medium Subjects — Prepare These Next',
    guidance: MEDIUM_GROUP_MESSAGE,
  },
  {
    level: 'Easy',
    heading: 'Easy Subjects — Revise These Last',
    guidance: EASY_GROUP_MESSAGE,
  },
];

export const ShortPrepStudyPlanView: React.FC<ShortPrepStudyPlanViewProps> = ({
  selections,
  tasks,
  onToggleTaskStatus,
  onEditLevels,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Prioritized Study Plan (5 Days or Fewer)</h3>
        <button
          type="button"
          onClick={onEditLevels}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          Change Levels
        </button>
      </div>

      {GROUPS.map((group) => {
        const groupSubjects = selections.filter((s) => s.difficulty === group.level);
        if (groupSubjects.length === 0) return null;

        const groupTasks = tasks.filter((t) => t.difficulty === group.level);

        return (
          <section
            key={group.level}
            className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <h4 className="text-sm font-bold">{group.heading}</h4>
            <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              {group.guidance}
            </p>

            <div className="mt-3 flex flex-wrap gap-2">
              {groupSubjects.map((subj) => (
                <span
                  key={subj.subjectKey}
                  className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                >
                  {subj.subject} ({subj.preparation}, {subj.daysRemaining}d left)
                </span>
              ))}
            </div>

            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
              {groupTasks.map((task) => {
                const isCompleted = task.status === 'Completed';
                return (
                  <li
                    key={task.id}
                    className="flex items-center justify-between gap-3 py-2.5 text-xs"
                  >
                    <label className="flex cursor-pointer items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={isCompleted}
                        onChange={() => onToggleTaskStatus(task.id)}
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <span className={isCompleted ? 'line-through opacity-60' : 'font-medium'}>
                        {task.title}
                      </span>
                      <span className="text-slate-500">({task.allocatedMinutes} min)</span>
                    </label>
                    <span
                      className={`rounded-md px-2 py-0.5 font-semibold ${
                        isCompleted
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      }`}
                    >
                      {task.status}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
};
