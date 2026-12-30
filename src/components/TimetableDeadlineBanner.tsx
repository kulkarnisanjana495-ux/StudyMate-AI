import React from 'react';

export interface TimetableDeadlineEntry {
  subject: string;
  date: string; // YYYY-MM-DD
}

export function getDaysUntilExamDate(isoDate: string): number | null {
  const trimmed = isoDate.trim();
  let year: number;
  let month: number;
  let day: number;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  const dmyMatch = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(trimmed);

  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else if (dmyMatch) {
    day = Number(dmyMatch[1]);
    month = Number(dmyMatch[2]);
    year = Number(dmyMatch[3]);
  } else {
    return null;
  }

  const exam = new Date(year, month - 1, day);
  if (
    Number.isNaN(exam.getTime()) ||
    exam.getFullYear() !== year ||
    exam.getMonth() !== month - 1 ||
    exam.getDate() !== day
  ) {
    return null;
  }

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msPerDay = 1000 * 60 * 60 * 24;
  return Math.round((exam.getTime() - today.getTime()) / msPerDay);
}


export const TIGHT_WINDOW_DAYS = 5;

export const TIGHT_WINDOW_MESSAGE = 'Emergency Triage Mode Activated! You have 5 days or fewer to prepare. Your study plan will prioritize difficult subjects and topics that need more preparation.';

export function hasTightDeadlineEntries(entries: TimetableDeadlineEntry[]): boolean {
  return entries.some((entry) => {
    const daysLeft = getDaysUntilExamDate(entry.date);
    return daysLeft !== null && daysLeft >= 0 && daysLeft <= TIGHT_WINDOW_DAYS;
  });
}



export function buildReadingOrderMessage(subjectsInOrder: string[]): string {
  const base =
    "First read the difficult subjects, then medium subjects, and then other subjects.";
  if (subjectsInOrder.length === 0) return base;
  return `${base} Order: ${subjectsInOrder.join(" -> ")}.`;
}

export const TimetableDeadlineBanner: React.FC<{ entries?: TimetableDeadlineEntry[] }> = () => null;
