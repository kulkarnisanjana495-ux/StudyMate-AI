import {examPeriod} from '../../supabase/functions/_shared/examPeriod';
export {examPeriod};
import { getDateKey, getLastStudyDateKey } from './examPreparation';
export function getPreparationWindowDays(firstStudyDate: string, lastPreparationDate: string): number {
  const start = Date.parse(`${firstStudyDate}T00:00:00Z`);
  const end = Date.parse(`${lastPreparationDate}T00:00:00Z`);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? Math.floor((end - start) / 86_400_000) + 1 : 0;
}

export const getLastPreparationDateKey = getLastStudyDateKey;

export const getEmergencyWindowEndDateKey = getLastPreparationDateKey;

export function getPlannerWindow(uploadedAt: string | undefined, exams: readonly {date: string;completed?:boolean}[], today = getDateKey()) {
  if (!uploadedAt || !exams.length) return null;
  const uploaded = new Date(uploadedAt);
  if (!Number.isFinite(uploaded.getTime())) return null;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(uploadedAt) ? uploadedAt : getDateKey(uploaded);
  if (!getLastStudyDateKey(start) || !getLastStudyDateKey(today) || exams.some(e=>!getLastStudyDateKey(e.date))) return null;
  const period=examPeriod(exams,today);
  if(!period)return null;
  const days=getPreparationWindowDays(start,period.end);
  const firstOpenDate=today>start?today:start;
  const remaining=Math.min(days,period.remaining);
  const emergency=isEmergencyPreparationWindow(remaining);
  return {...period,start,days,firstOpenDate,remaining,
    emergency, mode: !remaining ? 'ended' : emergency ? 'emergency' : 'normal' };
}

export function isEmergencyPreparationWindow(days: number): boolean {
  return days > 0 && days < 5;
}

