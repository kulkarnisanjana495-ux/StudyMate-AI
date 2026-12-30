import { cleanupRetry } from '../lib/timetableCleanup';
import { fingerprintFile, originalPath, verifyOriginal } from '../services/ai/timetableOriginal.js';
import {savedExamTime} from '../../supabase/functions/_shared/reminderSnapshot';
import { Reminders } from '../components/StudyReminders';
import { Assessment, DailyProgress, Countdown } from '../components/PlannerActivity';
import { applicableTasks, manualError, manualDocument, recordOutcome } from '../lib/plannerActivity';
﻿
const savedDifficulty = (value?: string | null): ExamDifficulty | undefined =>
  ({ hard: 'Difficult', difficult: 'Difficult', medium: 'Medium', easy: 'Easy' } as Record<string, ExamDifficulty>)[value?.trim().toLowerCase() || ''];
const savedPreparation = (value?: string | null): PreparationLevel | undefined =>
  ({ beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Well Prepared', wellprepared: 'Well Prepared' } as Record<string, PreparationLevel>)[value?.toLowerCase().replace(/[\s_-]/g, '') || ''];
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { identifyTimetableDocument, MAX_TIMETABLE_UPLOAD_SIZE, validateTimetableUploadFile } from '../services/ai/timetableDocumentExtractor';

const TIMETABLE_UPLOAD_HELPER_TEXT = 'Upload a .doc or .docx exam timetable (up to 12 MB).';
import { getTimetableDocumentSubjects, isExcludedTimetableSubject, partitionTimetableCards } from '../services/ai/timetableDocumentDisplay.js';
import {
  loadExamStudyPlanTasks,
  saveExamStudyPlan,
} from '../services/ai/examStudyPlanPersistence';
import { saveConfirmedExamSubjectPreferences } from '../services/ai/examTimetableSubjectService';
import { examPeriod, getPlannerWindow } from '../lib/studyPlanGenerationPolicy';
import { summarizeAssignments, createStudyPlanPdfBlob, studyPlanFilename } from '../lib/studyPlanPdf';
import { generateLocalFirstStudyPlan } from '../lib/studyPlanGenerationFlow';
import {
  Archive,
  CalendarDays,
  CircleCheck,
  CircleX,
  ChevronDown,
  Clock3,
  FileText,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { normalizeSemester, semestersByYear } from '../constants/academic';
import { useAuth } from '../hooks/useAuth';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { getDuplicateStudyPlanTaskIdDiagnostics, getInvalidStudyPlanDateDiagnostics, reconcileScheduledStudyPlan, validateDailySubjectLimit, validateSavedStudyPlan } from '../lib/studyScheduler';
import {
  deduplicateExamRecords,
  getDateKey,
  getDaysRemaining,
  getLastAvailablePairedStudyDateKey,

  getUpcomingCommonLastStudyDateKey,
  findInvalidScheduledStudySessions,
  groupExamsBySubject,
  keepCurrentAndHistoricalTasks,
  normalizeExamSubjectKey,
  readExamPreparationState,
  saveExamPreparationState,
  type Exam,
  type ExamDifficulty,
  type PreparationLevel,
  type QuestionPaper,
  type StudyTask,
  type StudyTaskStatus,
  type StudyUnderstanding,
} from '../lib/examPreparation';
import { PreferenceDialog } from '../components/PreferenceDialog';
import { EmergencyModePanel, allocateTriageDays } from '../components/EmergencyModePanel';

type ExtractedExamRow = {
  id: string;
  subject: string;
  date: string;
  subjectCode?: string;
  examTime?: string;
  venue: string;
  difficulty: ExamDifficulty | '';
  preparationLevel: PreparationLevel | '';
  confidence: Record<string, number>;
  validationIssues: string[];
};

const semesterOptions = Array.from(new Set(Object.values(semestersByYear).flat()));
const createStudyPlanTraceId = () => globalThis.crypto?.randomUUID?.() || `study-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const getRowValidationReasons = (issues: string[]) => issues.map((issue) => ({
  missing_subject: 'Subject is missing.',
  missing_or_invalid_exam_date: 'Exam date is missing or invalid.',
}[issue] || 'This row needs review.')).filter((message, index, all) => all.indexOf(message) === index);

const TIMETABLE_ANALYSIS_TIMEOUT_MS = 90_000;

const logTimetableUploadFailure = (
  operation: string,
  error: unknown,
  file: File,
  context: { bucket?: string; storagePath?: string; storageReference?: { bucket: string; path: string } } = {},
) => {
  const details = error && typeof error === 'object'
    ? error as TimetableDatabaseError & { name?: string; stack?: string; operation?: string; bucket?: string; storagePath?: string; storageReference?: { bucket: string; path: string } }
    : {};
  const reference = context.storageReference || details.storageReference;
  console.error('[exam-timetable] Timetable upload workflow failed', {
    operation: details.operation || operation,
    requestId: details.requestId,
    code: details.code,
    message: details.message || String(error),
    status: details.status || details.statusCode,
    details: details.details,
    hint: details.hint,
    bucket: context.bucket || details.bucket || reference?.bucket,
    storagePath: context.storagePath || details.storagePath || reference?.path,
    file: { name: file.name, type: file.type || 'unknown', sizeBytes: file.size },
    error,
  });
};

export const normalizeDateValue = (value: string) => {
  if (!value) return '';
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [year, month, day] = raw.split('-').map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day ? raw : '';
  }

  const monthMap: Record<string, number> = {
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    may: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    sept: 8,
    oct: 9,
    nov: 10,
    dec: 11,
  };

  const numericDate = raw.match(/^(\d{1,2})[/\.\-](\d{1,2})[/\.\-](\d{4})$/);
  if (numericDate) {
    const day = Number(numericDate[1]);
    const month = Number(numericDate[2]);
    if(day<=12 && month<=12 && day!==month)return '';
    const year = Number(numericDate[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day) {
      return parsed.toISOString().slice(0, 10);
    }
    return '';
  }

  const monthMatch = raw.match(/([A-Za-z]{3,9})/i);
  const dayMatch = raw.match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/i);
  const yearMatch = raw.match(/\b(20\d{2}|19\d{2})\b/);

  if (monthMatch && dayMatch) {
    const month = monthMap[(monthMatch[1] || '').slice(0, 3).toLowerCase()];
    const day = Number(dayMatch[1]);
    if (!yearMatch) return '';
    const year = Number(yearMatch[1]);

    if (Number.isFinite(month) && day >= 1 && day <= 31) {
      const parsed = new Date(Date.UTC(year, month, day));
      if (parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month && parsed.getUTCDate() === day) {
        return parsed.toISOString().slice(0, 10);
      }
    }
  }

  return '';
};

const normalizeExamSubjectName = (value: unknown) => String(value || '')
  .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
  .replace(/\u00A0/g, ' ')
  .trim()
  .replace(/(?:\s*\(\s*\)\s*)+$/, '')
  .trim()
  .replace(/\s+/g, ' ');

const isVisibleExamSubject = (value: unknown) => /[\p{L}\p{N}]/u.test(normalizeExamSubjectName(value));

const normalizeExamIdentityPart = (value: unknown) => String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

const timetableRowIdentity = (row: { subject: string; date: string; semester?: string | null }) => [
  normalizeExamIdentityPart(normalizeExamSubjectName(row.subject)),
  normalizeDateValue(row.date),
  normalizeExamIdentityPart(row.semester),
].join('|');

type PersistedExamRow = {
  id: string;
  user_id: string;
  subject: string;
  subject_code: string | null;
  exam_date: string;
  exam_time?: string | null;
  venue: string | null;
  semester: string | null;
  exam_type: string | null;
  timetable_id: string | null;
  syllabus_topics?: string[] | null;
  selected_topics?: string[] | null;
  topic_progress?: Record<string, 'unfinished' | 'weak' | 'completed'> | null;
  study_plan: StudyTask[] | null;
  difficulty: string | null;
  preparation_level: string | null;
  created_at: string;
  source_file_name?: string | null;
  storage_delete_completed_at?: string | null;
};

type UploadedTimetableCard = {
  id: string;
  timetableId: string | null;
  metadataSaved?: boolean;
  filePath: string | null;
  fileBucket: string | null;
  storageDeleteCompletedAt: string | null;
  fileName: string;
  hasStudyPlan: boolean;
  documentType: string;
  uploadedAt: string;
  semester: string;
  extractedCount: number | null;
  confirmedCount: number;
  deletionRequestedAt: string | null;
  status: string;
  extractionStatus: string;
  extractionError: string | null;
  confirmationStatus: string;
  examIds: string[];
  subjects: Array<{ subject: string; subjectCode: string }>;
  exams: Exam[];
};

type TimetableDocumentRecord = {
  id: string;
  user_id: string;
  original_filename: string | null;
  content_type: string | null;
  storage_bucket: string | null;
  storage_path: string | null;
  file_fingerprint: string | null;
  uploaded_at: string;
  semester: string | null;
  extracted_subject_count: number | null;
  extraction_status: string;
  extraction_error?: string | null;
  confirmation_status: string;
  deletion_requested_at: string | null;
  extracted_rows: Array<{
    subject?: string;
    exam_date?: string;
    exam_time?: string | null;
    difficulty?: string | null;
    preparation_level?: string | null;
    subject_code?: string | null;
    venue?: string | null;
  }> | null;
  storage_delete_completed_at: string | null;
};

type TimetableDatabaseError = {
  code?: string;
  message?: string;
  status?: number | string;
  statusCode?: number | string;
  requestId?: string;
  details?: string | null;
  hint?: string | null;
};

type TimetableDeletionResponse = {
  accepted: boolean;
  complete: boolean;
  cleanupPending?: boolean;
  deleted?: boolean;
  deletedCount?: number;
  storageDeleted?: boolean;
  error?: string;
  message?: string;
  operation?: string;
  requestId?: string;
};

const requestTimetableDeletion = async (
  timetableId: string | null,
  examIds: string[],
  retryOnly = false,
): Promise<TimetableDeletionResponse> => {
  const requestId = crypto.randomUUID();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw Object.assign(new Error('AUTH_REQUIRED'), { operation: 'get_delete_session', requestId });
  }

  let response: Response;
  try {
    response = await fetch('/api/exam-timetable-delete', {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        'X-Request-ID': requestId,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ timetableId, retryOnly, examIds: timetableId ? [] : examIds }),
    });
  } catch (error) {
    throw Object.assign(new Error(error instanceof Error ? error.message : 'Deletion endpoint could not be reached.'), {
      operation: 'call_server_timetable_deletion',
      code: 'TIMETABLE_DELETE_API_UNAVAILABLE',
      requestId,
    });
  }
  const responseText = await response.text();
  let result: TimetableDeletionResponse | null = null;
  try {
    const parsed: unknown = JSON.parse(responseText);
    if (parsed && typeof parsed === 'object') result = parsed as TimetableDeletionResponse;
  } catch {
    // The error below retains the HTTP status and request correlation ID.
  }
  if (!response.ok && response.status !== 202) {
    throw Object.assign(new Error(result?.message || result?.error || `HTTP ${response.status}`), {
      operation: result?.operation || 'server_timetable_deletion',
      code: result?.error || 'TIMETABLE_DELETE_FAILED',
      status: response.status,
      requestId: result?.requestId || requestId,
      serverMessage: result?.message,
    });
  }
  if (!result || result.accepted !== true || typeof result.complete !== 'boolean') {
    throw Object.assign(new Error('The server returned an invalid timetable deletion response.'), {
      operation: 'validate_server_timetable_deletion',
      code: 'TIMETABLE_DELETE_RESPONSE_INVALID',
      status: response.status,
      requestId,
    });
  }
  return { ...result, requestId: result.requestId || requestId };
};

const isMissingStorageObjectError = (error: unknown) => {
  const storageError = error && typeof error === 'object'
    ? error as { status?: number; statusCode?: string; code?: string }
    : {};
  return storageError.status === 404
    || storageError.statusCode === '404'
    || storageError.code === 'NoSuchKey'
    || storageError.code === 'NotFound';
};

const isStorageDuplicateObjectError = (error: unknown) => {
  const storageError = error && typeof error === 'object'
    ? error as { status?: number; statusCode?: number | string; error?: string; code?: string }
    : {};
  return storageError.status === 409
    || String(storageError.statusCode) === '409'
    || storageError.error === 'Duplicate'
    || storageError.code === 'KeyAlreadyExists';
};

const STUDY_TASK_FIELDS: ReadonlyArray<keyof StudyTask> = [
  'id', 'examId', 'subject', 'topic', 'description', 'date', 'priority', 'difficulty', 'preparationLevel', 'status',
  'completedAt', 'understandingFeedback', 'type', 'rescheduledFrom', 'scheduled', 'startTime',
  'endTime', 'durationMinutes', 'actualDurationMinutes', 'unscheduledReason',
];

const mapPersistedStudyTask = (value: unknown): StudyTask | null => {
  if (!value || typeof value !== 'object') return null;
  const task = value as Partial<StudyTask>;
  if (typeof task.id !== 'string' || typeof task.examId !== 'string' || typeof task.date !== 'string'
    || typeof task.status !== 'string' || !['pending', 'completed', 'missed'].includes(task.status)
    || typeof task.priority !== 'string') return null;
  return Object.fromEntries(STUDY_TASK_FIELDS.flatMap((field) => (
    task[field] === undefined ? [] : [[field, task[field]]]
  ))) as unknown as StudyTask;
};

export const mapPersistedExam = (row: PersistedExamRow): Exam => ({
  id: row.id,
  name: `${row.subject} exam`,
  subject: normalizeExamSubjectName(row.subject),
  date: row.exam_date,
  examTime: row.exam_time || undefined,
  venue: row.venue || '',
  duration: 90,
  syllabus: '',
  difficulty: savedDifficulty(row.difficulty),
  completed: false,
  subjectCode: row.subject_code || '',
  examType: row.exam_type || '',
  semester: row.semester || '',
  timetableId: row.timetable_id || undefined,
  syllabusTopics: Array.isArray(row.syllabus_topics) ? row.syllabus_topics : [],
  selectedTopics: Array.isArray(row.selected_topics) ? row.selected_topics : [],
  topicProgress: row.topic_progress || {},
  // JSONB can contain legacy or partially written values. Keep only tasks
  // with the fields the planner relies on so malformed saved data cannot
  // crash the page while rendering a timetable.
  savedStudyPlan: Array.isArray(row.study_plan)
    ? row.study_plan.map(mapPersistedStudyTask).filter((task): task is StudyTask => task !== null)
    : [],
  createdAt: row.created_at,
  preparationLevel: savedPreparation(row.preparation_level),
  notes: [row.semester, row.exam_type, row.subject_code].filter(Boolean).join(' | '),
});

export async function readPlannerInputs(userId: string, timetableId: string) {
  const [document, subjects, normalized] = await Promise.all([
    supabase.from('exam_timetable_documents').select('uploaded_at')
      .eq('user_id', userId).eq('id', timetableId).is('deletion_requested_at', null).single(),
    supabase.from('exam_timetable_exams')
      .select('id, subject, subject_code, venue, semester, exam_type, timetable_id, exam_date, exam_time, difficulty, preparation_level, study_plan, created_at')
      .eq('user_id', userId).eq('timetable_id', timetableId).order('id'),
    loadExamStudyPlanTasks(userId, timetableId),
  ]);
  if (document.error || subjects.error) throw document.error || subjects.error;
  const exams = (subjects.data as PersistedExamRow[]).map(mapPersistedExam);
  const progress = new Map(exams.flatMap(e => e.savedStudyPlan || []).map(t => [t.id, t]));
  const ids = new Set(exams.map(e => e.id));
  for (const task of normalized || []) {
    const existing = progress.get(task.id);
    if (task.unscheduledReason === 'superseded_by_regeneration') continue;
    if (ids.has(task.examId) && (!existing || task.status === 'completed')) {
      progress.set(task.id, { ...existing, ...task, completedAt: task.completedAt || existing?.completedAt,
        understandingFeedback: task.understandingFeedback || existing?.understandingFeedback });
    }
  }
  return { exams, uploadDate: document.data.uploaded_at as string, progress: [...progress.values()] };
}

export function generateSavedPlanner(inputs: Awaited<ReturnType<typeof readPlannerInputs>>, today: string) {
  const { exams, progress, uploadDate } = inputs;
  const plan = generateLocalFirstStudyPlan(exams, progress, uploadDate, today);
  if (plan.tasks.length) {
    const errors = getStudyPlanCandidateErrors(plan.tasks, exams, getPlannerWindow(uploadDate, exams, today)!.firstOpenDate, plan.uncoveredExamIds || []);
    if (errors.length) throw new Error(errors.join(' '));
  }
  return plan;
}

export function hasStaleAllocation(exams: Exam[], tasks: StudyTask[]) {
  const byId = new Map(exams.map(e => [e.id, e]));
  return tasks.some(t => {
    const exam = byId.get(t.examId);
    return t.status === 'pending' && t.scheduled !== false && exam &&
      ((t.difficulty && savedDifficulty(t.difficulty) !== exam.difficulty) ||
       (t.preparationLevel && savedPreparation(t.preparationLevel) !== exam.preparationLevel));
  });
}

const getNewestTimetableRows = (rows: Exam[]) => {
  // Legacy exam rows without a confirmed document reference have no upload timestamp.
  const groups = new Map<string, Exam[]>();
  rows.forEach((row) => {
    const key = row.timetableId || 'legacy';
    groups.set(key, [...(groups.get(key) || []), row]);
  });
  return [...groups.values()].sort((a, b) => {
    const latest = (group: Exam[]) => group.reduce((value, row) => row.createdAt && row.createdAt > value ? row.createdAt : value, '');
    return latest(b).localeCompare(latest(a));
  })[0] || [];
};

const getDocumentType = (fileName: string) => {
  const extension = fileName.match(/\.([^.]+)$/)?.[1]?.toUpperCase();
  if (!extension) return 'Document';
  if (['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP', 'BMP', 'TIFF', 'HEIC'].includes(extension)) return `Image (${extension})`;
  return extension;
};

const storageObjectExists = async (bucket: string, userId: string, storedPath: string): Promise<boolean> => {
  if (!storedPath.startsWith(`${userId}/`)) {
    throw Object.assign(new Error('Storage path is outside the authenticated user folder.'), {
      operation: 'verify_timetable_storage_object',
      code: 'STORAGE_OWNER_PATH_MISMATCH',
      status: 403,
    });
  }
  const { data, error } = await supabase.storage.from(bucket).info(storedPath);
  if (error) {
    const storageError = error as typeof error & { status?: number; statusCode?: string; code?: string };
    const isExplicitlyMissing = storageError.status === 404
      || storageError.statusCode === '404'
      || storageError.code === 'NoSuchKey'
      || storageError.code === 'NotFound';
    if (isExplicitlyMissing) return false;
    throw Object.assign(error, {
      operation: 'verify_timetable_storage_object',
      bucket,
      storagePath: storedPath,
      verificationState: storageError.status === 401 || storageError.status === 403
        ? 'permission_denied'
        : 'verification_request_failed',
    });
  }
  if (!data || data.bucketId !== bucket) {
    throw Object.assign(new Error('Storage returned metadata for a different or incomplete object reference.'), {
      operation: 'verify_timetable_storage_object',
      code: 'STORAGE_METADATA_MISMATCH',
      bucket,
      storagePath: storedPath,
      verificationState: 'metadata_mismatch',
    });
  }
  return true;
};

const updateTimetableDocument = async (
  userId: string,
  documentId: string,
  updates: Partial<Pick<TimetableDocumentRecord, 'storage_bucket' | 'storage_path' | 'file_fingerprint' | 'semester' | 'extracted_subject_count' | 'extracted_rows' | 'extraction_status' | 'extraction_error' | 'confirmation_status' | 'storage_delete_completed_at'>>,
) => {
  const { data, error } = await supabase.from('exam_timetable_documents')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', documentId).eq('user_id', userId).is('deletion_requested_at',null).is('storage_delete_completed_at',null).select('id').maybeSingle();
  if (error) throw error;
  if (!data?.id) throw new Error('TIMETABLE_DOCUMENT_METADATA_UPDATE_NOT_VERIFIED');
};

const getSavedDocumentForAnalysisRetry = async (
  file: File,
  userId: string,
  documentId: string,
  storageReference: { bucket: string; path: string },
): Promise<TimetableDocumentRecord> => {
  const { data, error } = await supabase.from('exam_timetable_documents')
    .select('id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status, deletion_requested_at, storage_delete_completed_at')
    .eq('id', documentId).eq('user_id', userId).maybeSingle();
  if (error) throw Object.assign(error, { operation: 'load_saved_timetable_for_analysis_retry', documentId });
  if (!data || data.id !== documentId || data.user_id !== userId) {
    throw Object.assign(new Error('The saved timetable document could not be verified for this account.'), {
      operation: 'load_saved_timetable_for_analysis_retry',
      code: 'TIMETABLE_DOCUMENT_NOT_FOUND',
      documentId,
    });
  }
  if (data.deletion_requested_at || data.storage_delete_completed_at) {
    throw Object.assign(new Error('This saved timetable is being deleted and cannot be analyzed.'), {
      operation: 'load_saved_timetable_for_analysis_retry',
      code: 'DOCUMENT_DELETE_IN_PROGRESS',
      documentId,
    });
  }
  const ownedDocumentPath = storageReference.path.startsWith(`${userId}/`);
  if (data.storage_bucket !== storageReference.bucket || data.storage_path !== storageReference.path
    || storageReference.bucket !== 'exam-timetables' || !ownedDocumentPath) {
    throw Object.assign(new Error('The saved timetable Storage reference did not match its document record.'), {
      operation: 'verify_saved_timetable_for_analysis_retry',
      code: 'TIMETABLE_DOCUMENT_REFERENCE_MISMATCH',
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      documentId,
    });
  }
  if (!await storageObjectExists(storageReference.bucket, userId, storageReference.path)) {
    throw Object.assign(new Error('The saved timetable object was not found in Storage.'), {
      operation: 'verify_saved_timetable_for_analysis_retry',
      code: 'STORAGE_OBJECT_MISSING',
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      documentId,
    });
  }
  const { data: storedFile, error: downloadError } = await supabase.storage
    .from(storageReference.bucket).download(storageReference.path);
  if (downloadError) throw Object.assign(downloadError, {
    operation: 'download_saved_timetable_for_analysis_retry',
    bucket: storageReference.bucket,
    storagePath: storageReference.path,
    documentId,
  });
  if (!storedFile || await fingerprintFile(storedFile) !== await fingerprintFile(file)) {
    throw Object.assign(new Error('The retrieved timetable did not match the saved Storage object.'), {
      operation: 'verify_saved_timetable_for_analysis_retry',
      code: 'STORAGE_CONTENT_MISMATCH',
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      documentId,
    });
  }
  return { ...data, deletion_requested_at: data.deletion_requested_at || null } as TimetableDocumentRecord;
};

const TIMETABLE_DOCUMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ExamDateNotice({rows,today}:{rows:readonly {date:string}[];today:string}){
  const period=examPeriod(rows,today);
  if(!period || period.status==='open')return null;
  const [title,message]=period.status==='expired'
    ? ['Examination Dates Have Passed.','Please upload an upcoming examination timetable.']
    : period.status==='today'
      ? ['Your Examinations Start Today.','There are no preparation days remaining to generate a Study Planner.']
      : ['Examination Period Has Already Started.','A new Study Planner cannot be generated after the examination period has started.'];
  return <section role="status" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
    <h3 className="pr-6 font-bold">{title}</h3><p>{message}</p>
  </section>;
}

const buildBlankRow = (): ExtractedExamRow => ({
  id: crypto.randomUUID(),
  subject: '',
  date: '',
  subjectCode: '',
  venue: '',
  difficulty: '',
  preparationLevel: '',
  confidence: { subject: 0, date: 0 },
  validationIssues: [],
});

const extractRowsFromAnalysis = (result: Record<string, unknown>): ExtractedExamRow[] => (
  (result.exams as Array<Record<string, unknown>>).map((exam) => {
    const confidence = exam.confidence && typeof exam.confidence === 'object'
      ? exam.confidence as Record<string, unknown>
      : {};
    const validationIssues = exam.validationIssues ?? exam.validation_issues;
    return {
      id: crypto.randomUUID(),
      subject: String(exam.subject || exam.subject_name || ''),
      date: normalizeDateValue(String(exam.date || exam.exam_date || '')),
      examTime: String(exam.examTime || exam.exam_time || ''),
      subjectCode: String(exam.subjectCode || exam.subject_code || exam.course_code || ''),
      venue: String(exam.venue || ''),
      difficulty: '',
      preparationLevel: '',
      validationIssues: Array.isArray(validationIssues)
        ? validationIssues.map(String)
        : [],
      confidence: {
        subject: Number(confidence.subject ?? exam.subjectConfidence ?? exam.subject_confidence) || 0,
        date: Number(confidence.date ?? exam.dateConfidence ?? exam.date_confidence) || 0,
      },
    };
  })
);

export const fetchUploadedTimetableCards = async (userId: string): Promise<UploadedTimetableCard[]> => {
  const documentBaseColumns = 'id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status';
  const documentColumns = `${documentBaseColumns}, deletion_requested_at, extraction_error, storage_delete_completed_at`;
  const documents: TimetableDocumentRecord[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data: rows, error: queryError } = await supabase.from('exam_timetable_documents').select(documentColumns)
      .eq('user_id', userId)
      .order('uploaded_at', { ascending: false }).range(offset, offset + 499);
    if (queryError) throw queryError;
    const page = (rows || [])
      .filter((document) => document.user_id === userId
        && TIMETABLE_DOCUMENT_ID_PATTERN.test(document.id)
        && document.storage_bucket === 'exam-timetables'
        && typeof document.storage_path === 'string'
        && document.storage_path.startsWith(`${userId}/`))
      .map((document) => ({ ...document, deletion_requested_at: document.deletion_requested_at || null }));
    documents.push(...page);
    if (page.length < 500) break;
  }

  const examsByTimetable = new Map<string, PersistedExamRow[]>();
  for (let index = 0; index < documents.length; index += 100) {
    const ids = documents.slice(index, index + 100).map((document) => document.id);
    const rows: PersistedExamRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await supabase.from('exam_timetable_exams')
        .select('id, subject, subject_code, exam_date, exam_time, venue, semester, exam_type, timetable_id, study_plan, difficulty, preparation_level, created_at')
        .eq('user_id', userId).in('timetable_id', ids)
        .order('exam_date', { ascending: true }).range(offset, offset + 499);
      if (error) throw error;
      const page = (data || []) as unknown as PersistedExamRow[];
      rows.push(...page);
      if (page.length < 500) break;
    }
    rows.forEach((row) => examsByTimetable.set(row.timetable_id!, [...(examsByTimetable.get(row.timetable_id!) || []), row]));
  }

  return documents
    .filter((document) => document.storage_path !== null)
    .map((document) => {
      const rows = examsByTimetable.get(document.id) || [];
      const exams = deduplicateExamRecords(rows.map(mapPersistedExam)
        );
      const extractedRows = Array.isArray(document.extracted_rows) ? document.extracted_rows : [];
      const subjects = getTimetableDocumentSubjects(extractedRows, rows);
      const extractedExams = extractedRows.filter((row) => !isExcludedTimetableSubject(row.subject)).map((row, index) => ({
        id: `extracted:${document.id}:${index}`,
        name: `${row.subject || 'Examination'} exam`,
        subject: normalizeExamSubjectName(row.subject || ''),
        date: normalizeDateValue(row.exam_date || ''),
        venue: row.venue || '',
        duration: 90,
        syllabus: '',
        completed: false,
        difficulty: savedDifficulty(row.difficulty),
        preparationLevel: savedPreparation(row.preparation_level),
        subjectCode: row.subject_code || '',
        examType: '',
        semester: document.semester || '',
        timetableId: document.id,
        syllabusTopics: [],
        selectedTopics: [],
        topicProgress: {},
        savedStudyPlan: [],
        createdAt: document.uploaded_at,
        notes: '',
      }));
      const displayedExams = exams.length ? exams : deduplicateExamRecords(extractedExams);
      const confirmedCount = exams.length;
      const fileName = document.original_filename || 'Uploaded timetable document';
      const status = document.deletion_requested_at
        ? 'Cleanup pending'
        : document.storage_delete_completed_at
          ? 'Original file removed; record cleanup pending'
          : document.confirmation_status === 'confirmed'
            ? 'Confirmed'
            : document.extraction_status === 'failed'
              ? 'Uploaded; extraction failed'
              : document.extraction_status === 'extracted'
                ? 'Uploaded; extracted and awaiting confirmation'
                : 'Uploaded; extraction pending';
      return {
        id: document.id,
        timetableId: document.id,
        hasStudyPlan: exams.some((exam) => (exam.savedStudyPlan?.length || 0) > 0),
        metadataSaved: true,
        filePath: document.storage_path,
        fileBucket: document.storage_bucket,
        storageDeleteCompletedAt: document.storage_delete_completed_at,
        fileName,
        documentType: getDocumentType(fileName),
        uploadedAt: document.uploaded_at,
        semester: document.semester || rows[0]?.semester || '',
        extractedCount: document.extracted_subject_count,
        confirmedCount,
        deletionRequestedAt: document.deletion_requested_at,
        status,
        extractionStatus: document.extraction_status,
        extractionError: document.extraction_error || null,
        confirmationStatus: document.confirmation_status,
        examIds: rows.map((row) => row.id),
        subjects,
        exams: displayedExams,
      } satisfies UploadedTimetableCard;
    });
};

const extractTimetableRows = async (
  file: File,
  storageReference: { bucket: string; path: string } | null,
  documentId: string,
  correct = false,
): Promise<ExtractedExamRow[]> => {
  const documentType = identifyTimetableDocument(file);
  if (!documentType) throw new Error('UNSUPPORTED_FILE');

  if (!storageReference || !documentId) throw new Error('DOCUMENT_STORAGE_REFERENCE_MISSING');
  const mimeType = documentType.contentType;
  let requestBody: string;
  let requestContentType: string;
  if (documentType.kind === 'doc') {
    requestBody = JSON.stringify({ storageReference });
    requestContentType = 'application/json; charset=utf-8';
  } else {
    // Parse the saved original once, after server-side ownership verification.
    requestBody = '';
    requestContentType = 'text/plain; charset=utf-8';
  }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('AUTH_REQUIRED');

  const requestId = crypto.randomUUID();
  const requestBytes = new TextEncoder().encode(requestBody).byteLength;
  const payloadFields = documentType.kind === 'doc'
    ? ['storageReference']
    : ['extractedText', 'savedDocumentReference'];
  const abortController = new AbortController();
  const timeoutId = window.setTimeout(() => abortController.abort(), TIMETABLE_ANALYSIS_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch('/api/exam-timetable', {
      method: 'POST',
      headers: {
        'Content-Type': requestContentType,
        'X-Timetable-Mime-Type': mimeType,
        'X-Exam-Timetable-Action': correct ? 'correct' : 'analyze',
        'X-Timetable-Document-ID': documentId,
        'X-Timetable-Storage-Bucket': storageReference.bucket,
        'X-Timetable-Storage-Path': storageReference.path,
        'X-Request-ID': requestId,
        Authorization: `Bearer ${session.access_token}`,
      },
      body: requestBody,
      signal: abortController.signal,
    });
  } catch (error) {
    console.error('[exam-timetable] Analysis transport failed', {
      requestId,
      documentId,
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      request: { url: '/api/exam-timetable', method: 'POST', contentType: requestContentType, mimeType, payloadFields, payloadBytes: requestBytes },
      file: { type: file.type || 'unknown', sizeBytes: file.size },
      timedOut: abortController.signal.aborted,
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
    });
    const requestError = new Error(abortController.signal.aborted ? 'ANALYSIS_TIMEOUT' : 'ANALYSIS_UNAVAILABLE');
    Object.assign(requestError, { requestId });
    throw requestError;
  } finally {
    window.clearTimeout(timeoutId);
  }

  const responseText = await response.text();
  let result: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(responseText);
    if (parsed && typeof parsed === 'object') result = parsed as Record<string, unknown>;
  } catch {
    // Keep a bounded response excerpt in diagnostics; some platforms return an
    // HTML/plain-text error before the API handler can respond.
  }
  if (!response.ok) {
    const serverMessage = typeof result.error === 'string'
      ? result.error
      : 'ANALYSIS_FAILED';
    const diagnosticMessage = typeof result.message === 'string' ? result.message : '';
    console.error('[exam-timetable] Analysis request failed', {
      requestId,
      documentId,
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      request: { url: response.url || '/api/exam-timetable', method: 'POST', contentType: requestContentType, mimeType, payloadFields, payloadBytes: requestBytes },
      file: { type: file.type || 'unknown', sizeBytes: file.size },
      status: response.status,
      statusText: response.statusText,
      responseContentType: response.headers.get('content-type'),
      handler: response.headers.get('x-exam-timetable-handler') || 'no-handler-marker',
      responseBody: responseText.slice(0, 2_000),
      serverMessage,
      diagnosticMessage,
      operation: result.operation,
    });
    const requestError = new Error(serverMessage);
    Object.assign(requestError, {
      status: response.status,
      serverMessage: diagnosticMessage,
      code: serverMessage,
      operation: typeof result.operation === 'string' ? result.operation : undefined,
      requestId: typeof result.requestId === 'string' ? result.requestId : requestId,
      responseBody: responseText.slice(0, 2_000),
    });
    throw requestError;
  }
  if (result.success !== true || !Array.isArray(result.exams)) {
    console.error('[exam-timetable] Analysis response schema was invalid', {
      requestId,
      documentId,
      bucket: storageReference.bucket,
      storagePath: storageReference.path,
      status: response.status,
      mimeType,
      responseContentType: response.headers.get('content-type'),
      responseBody: responseText.slice(0, 2_000),
    });
    const requestError = new Error('ANALYSIS_INVALID_RESPONSE');
    Object.assign(requestError, { status: response.status, requestId });
    throw requestError;
  }
  if (!result.exams.length) {
    console.warn('[exam-timetable] Analysis response contained no examination rows', {
      requestId,
      status: response.status,
      mimeType,
    });
    throw Object.assign(new Error('NO_TIMETABLE_ENTRIES'), { status: response.status, requestId });
  }
  console.debug('[exam-timetable] Analysis request succeeded', {
    requestId, status: response.status, requestBytes, mimeType,
    returnedExamCount: result.exams.length,
    handler: response.headers.get('x-exam-timetable-handler') || 'no-handler-marker',
  });
  return extractRowsFromAnalysis(result);
};

const ensureTimetableDocumentSaved = async (
  file: File,
  userId: string,
  requestedDocumentId: string,
  semester: string,
  recoveryReference?: { bucket: string; path: string } | null,
): Promise<{ documentId: string; bucket: string; path: string; document: TimetableDocumentRecord }> => {
  const bucket = 'exam-timetables';
  if (file.size > MAX_TIMETABLE_UPLOAD_SIZE) throw new Error('FILE_TOO_LARGE');
  if (!await validateTimetableUploadFile(file)) throw new Error('UNSUPPORTED_FILE');
  const fileType = identifyTimetableDocument(file);
  if (!fileType) throw new Error('UNSUPPORTED_FILE');
  const fingerprint = await fingerprintFile(file);
  const fingerprintColumns = 'id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status, deletion_requested_at, storage_delete_completed_at';
  const fingerprintQuery = await supabase.from('exam_timetable_documents')
    .select(fingerprintColumns)
    .eq('user_id', userId).eq('file_fingerprint', fingerprint).maybeSingle();
  const { data: fingerprintMatch, error: fingerprintError } = fingerprintQuery;
  if (fingerprintError) throw Object.assign(fingerprintError, { operation: 'find_document_by_fingerprint' });
  const fingerprintRecord = fingerprintMatch as unknown as Record<string, unknown> | null;
  let existingDocument = fingerprintRecord
    ? { ...fingerprintRecord, deletion_requested_at: fingerprintRecord.deletion_requested_at || null } as unknown as TimetableDocumentRecord
    : null;

  // Legacy documents were saved before fingerprints existed. Compare a same-name
  // private object once and backfill its fingerprint rather than duplicating it.
  if (!existingDocument) {
    const nameColumns = 'id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status, deletion_requested_at, storage_delete_completed_at';
    const buildNameMatchesQuery = (columns: string) => supabase.from('exam_timetable_documents')
      .select(columns)
      .eq('user_id', userId).eq('original_filename', file.name).is('file_fingerprint', null)
      .not('storage_path', 'is', null).limit(10);
    const nameMatchesQuery = await buildNameMatchesQuery(nameColumns);
    const { data: nameMatches, error: nameError } = nameMatchesQuery;
    if (nameError) throw Object.assign(nameError, { operation: 'find_legacy_document_by_name' });
    for (const candidate of (((nameMatches || []) as unknown as Array<Record<string, unknown>>).map((item) => ({
      ...item,
      deletion_requested_at: item.deletion_requested_at || null,
    })) as unknown as TimetableDocumentRecord[])) {
      if (candidate.deletion_requested_at || candidate.storage_delete_completed_at || candidate.storage_bucket !== bucket || !candidate.storage_path?.startsWith(userId+'/')) continue;
      const { data: existingFile, error: downloadError } = await supabase.storage.from(candidate.storage_bucket).download(candidate.storage_path);
      if (downloadError) {
        if (!isMissingStorageObjectError(downloadError)) throw Object.assign(downloadError, { operation: 'verify_legacy_document_object' });
        console.warn('[exam-timetable] Legacy document metadata references a missing Storage object.', {
          documentId: candidate.id,
          bucket: candidate.storage_bucket,
          storagePath: candidate.storage_path,
          code: (downloadError as { code?: string }).code,
        });
        continue;
      }
      if (!existingFile) throw new Error('Legacy timetable download returned no file data.');
      if (await fingerprintFile(existingFile) !== fingerprint) continue;
      const { error: backfillError } = await supabase.from('exam_timetable_documents')
        .update({ file_fingerprint: fingerprint }).eq('id', candidate.id).eq('user_id', userId);
      if (backfillError) throw Object.assign(backfillError, { operation: 'backfill_document_fingerprint' });
      candidate.file_fingerprint = fingerprint;
      existingDocument = candidate;
      break;
    }
  }

  const documentId = existingDocument?.id || requestedDocumentId;
  const makeUniquePath = () => originalPath(userId, documentId, file.name);
  const recoveryPathMatchesDocument = recoveryReference?.path.startsWith(`${userId}/${documentId}/`)
    || recoveryReference?.path.startsWith(`${userId}/${documentId}-`);
  if (recoveryReference && (recoveryReference.bucket !== bucket || !recoveryPathMatchesDocument)) {
    throw new Error('The saved upload retry reference does not match this student and timetable.');
  }
  if (existingDocument && existingDocument.user_id !== userId) throw new Error('DOCUMENT_OWNER_MISMATCH');
  if (existingDocument?.deletion_requested_at || existingDocument?.storage_delete_completed_at) throw new Error('DOCUMENT_DELETE_IN_PROGRESS');
  if (existingDocument?.storage_bucket && existingDocument.storage_bucket !== bucket) throw Object.assign(new Error('The saved timetable document uses an unexpected Storage bucket.'), {
    operation: 'verify_timetable_storage_reference',
    code: 'STORAGE_BUCKET_MISMATCH',
    bucket: existingDocument.storage_bucket,
    documentId,
  });

  const existingBucket = existingDocument?.storage_bucket || recoveryReference?.bucket;
  const existingPath = existingDocument?.storage_path || recoveryReference?.path;
  if (Boolean(existingBucket) !== Boolean(existingPath)) {
    throw new Error('The saved timetable document has an incomplete Storage reference.');
  }
  let storedBucket = bucket;
  let storedPath = '';
  if (existingDocument) {
    const verified = await verifyOriginal(supabase,userId,documentId,file,true);
    return {documentId,bucket:verified.bucket,path:verified.path,document:existingDocument};
  }
  if (existingPath && existingBucket && await storageObjectExists(existingBucket,userId,existingPath)) {
    storedPath = existingPath;
  }

  if (!storedPath) {
    let uploadPath = makeUniquePath();
    const uploadDocument = async (path: string) => {
      const { data, error } = await supabase.storage.from(bucket).upload(path, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: fileType.contentType,
        metadata: { original_file_name: file.name, timetable_id: documentId },
      });
      return { data, error };
    };
    let uploadResult = await uploadDocument(uploadPath);
    if (uploadResult.error) {
      if (!isStorageDuplicateObjectError(uploadResult.error)) throw Object.assign(uploadResult.error, {
        operation: 'upload_original_timetable_file',
        bucket,
        storagePath: uploadPath,
        verificationState: 'upload_failed',
      });
      console.warn('[exam-timetable] Unique Storage path already existed; retrying with a fresh path.', {
        bucket,
        storagePath: uploadPath,
        code: (uploadResult.error as { code?: string }).code,
      });
      uploadPath = makeUniquePath();
      uploadResult = await uploadDocument(uploadPath);
      if (uploadResult.error) throw Object.assign(uploadResult.error, {
        operation: 'upload_original_timetable_file',
        bucket,
        storagePath: uploadPath,
        verificationState: 'upload_failed_after_collision_retry',
      });
    }
    if (!uploadResult.data?.path) throw Object.assign(new Error('Storage upload succeeded without returning an object path.'), {
      operation: 'upload_original_timetable_file',
      code: 'STORAGE_UPLOAD_RETURNED_NO_PATH',
      bucket,
      verificationState: 'upload_response_incomplete',
    });
    if (uploadResult.data.path !== uploadPath) {
      throw Object.assign(new Error('Storage returned a different object path than the unique upload request.'), {
        operation: 'verify_timetable_storage_reference',
        code: 'STORAGE_UPLOAD_PATH_MISMATCH',
        bucket,
        requestedPath: uploadPath,
        returnedPath: uploadResult.data.path,
      });
    }
    storedBucket = bucket;
    storedPath = uploadResult.data.path;
  }

  let uploadedObjectExists: boolean;
  try {
    uploadedObjectExists = await storageObjectExists(storedBucket, userId, storedPath);
  } catch (error) {
    throw Object.assign(error as object, {
      storageReference: { bucket: storedBucket, path: storedPath },
      documentId,
    });
  }
  if (!uploadedObjectExists) {
    throw Object.assign(new Error('The uploaded object was not found at its saved Storage reference.'), {
      operation: 'verify_timetable_storage_object',
      code: 'STORAGE_OBJECT_MISSING',
      bucket: storedBucket,
      storagePath: storedPath,
      storageReference: { bucket: storedBucket, path: storedPath },
      documentId,
      verificationState: 'missing',
    });
  }
  const { data: verifiedFile, error: verificationError } = await supabase.storage.from(storedBucket).download(storedPath);
  if (verificationError) throw Object.assign(verificationError, {
    operation: 'verify_timetable_storage_content',
    bucket: storedBucket,
    storagePath: storedPath,
    storageReference: { bucket: storedBucket, path: storedPath },
    documentId,
  });
  if (!verifiedFile || await fingerprintFile(verifiedFile) !== fingerprint) {
    throw Object.assign(new Error('The stored timetable bytes did not match the selected upload.'), {
      operation: 'verify_timetable_storage_content',
      code: 'STORAGE_CONTENT_MISMATCH',
      bucket: storedBucket,
      storagePath: storedPath,
      storageReference: { bucket: storedBucket, path: storedPath },
      documentId,
    });
  }

  const metadata = {
    id: documentId,
    user_id: userId,
    original_filename: file.name,
    content_type: fileType.contentType,
    storage_bucket: storedBucket,
    storage_path: storedPath,
    file_fingerprint: fingerprint,
    semester: semester || null,
    extraction_status: 'pending',
    confirmation_status: 'pending',
  };
  const { data: inserted, error: insertError } = await supabase.from('exam_timetable_documents')
    .insert(metadata).select('id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status, storage_delete_completed_at').single();
  if (insertError) {
    if (insertError.code === '23505') {
      const { data: retryMatch, error: retryError } = await supabase.from('exam_timetable_documents')
        .select('id, user_id, original_filename, content_type, storage_bucket, storage_path, file_fingerprint, uploaded_at, semester, extracted_subject_count, extracted_rows, extraction_status, confirmation_status, storage_delete_completed_at')
        .eq('user_id', userId).eq('file_fingerprint', fingerprint).maybeSingle();
      if (retryError) throw Object.assign(retryError, { operation: 'verify_document_metadata_after_conflict' });
      if (retryMatch) {
        const racedDocument = retryMatch as TimetableDocumentRecord;
        if (racedDocument.storage_bucket !== storedBucket || racedDocument.storage_path !== storedPath) {
          const { error: cleanupError } = await supabase.storage.from(storedBucket).remove([storedPath]);
          if (cleanupError) throw Object.assign(cleanupError, {
            operation: 'remove_duplicate_timetable_upload',
            storageReference: { bucket: storedBucket, path: storedPath },
            documentId: racedDocument.id,
          });
          if (await storageObjectExists(storedBucket, userId, storedPath)) {
            throw Object.assign(new Error('Duplicate upload cleanup could not be verified.'), {
              operation: 'verify_duplicate_timetable_upload_cleanup',
              storageReference: { bucket: storedBucket, path: storedPath },
              documentId: racedDocument.id,
            });
          }
        }
        const verified = await verifyOriginal(supabase,userId,racedDocument.id,file);
        return { documentId: racedDocument.id, bucket: verified.bucket, path: verified.path, document: racedDocument };
      }
    }
    throw Object.assign(insertError, {
      operation: 'save_timetable_document_metadata',
      storageReference: { bucket: storedBucket, path: storedPath },
      documentId,
    });
  }
  if (inserted.user_id !== userId || inserted.storage_bucket !== storedBucket || inserted.storage_path !== storedPath) {
    throw Object.assign(new Error('Saved document metadata did not match its verified Storage object or owner.'), {
      operation: 'verify_timetable_document_metadata',
      code: 'TIMETABLE_DOCUMENT_REFERENCE_MISMATCH',
      documentId,
      bucket: storedBucket,
      storagePath: storedPath,
    });
  }
  return { documentId, bucket: storedBucket, path: storedPath, document: inserted as TimetableDocumentRecord };
};

const formatDate = (dateValue: string) => {
  if (!dateValue) return 'Not set';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(dateValue);
  if (Number.isNaN(date.getTime())) return dateValue;

  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
};

export function canChangeAssignment(date: string, status: StudyTaskStatus, today: string) {
  return status === 'completed' ? date <= today : status === 'missed' ? date <= today : date >= today;
}

export function DayAssignments({rows,actions}: {actions?:(task:StudyTask)=>React.ReactNode;rows: {date:string; tasks: StudyTask[]}[]}) {
  return (
<div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
        <table className="w-full min-w-[420px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
            <tr><th className="px-4 py-3">Date</th><th className="px-4 py-3">Subjects to Study</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map(({ date, tasks }) => <tr key={date} className="align-top text-slate-700 dark:text-slate-300">
              <td className="whitespace-nowrap px-4 py-3">{formatStudyPlanDateLabel(date)}</td>
              <td className="px-4 py-3">
                <div className="flex flex-col gap-1.5">
                  {tasks.map((task) => <span key={task.id} className="break-words">
                    <span>{task.subject}</span>

                    <span className="mt-0.5 block text-xs font-medium text-slate-500 dark:text-slate-400">
                      {task.status === 'completed' ? 'Completed' : task.status === 'missed' ? 'Missed' : 'Pending'}
                    </span>
                    {actions?.(task)}
                  </span>)}
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
  );
}

export function AllocationSummary({rows}: {rows: ReturnType<typeof summarizeAssignments>}) {
  return <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
    <h3 className="font-bold text-slate-900 dark:text-white">Subject allocations</h3>
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {rows.map(row => <li key={row.id} className="flex items-center justify-between gap-3 py-3 text-sm text-slate-800 dark:text-slate-200">
        <div className="min-w-0 break-words"><strong>{row.subject}</strong>
          <p className="text-xs text-slate-500 dark:text-slate-400">{row.difficulty} &middot; {row.preparation}</p>
          {!row.count && <p className="text-amber-700 dark:text-amber-300">No available date before the first exam within the two-subject daily limit.</p>}
        </div>
        <span className="shrink-0 font-semibold text-indigo-700 dark:text-indigo-300">{row.count} {row.count === 1 ? 'time' : 'times'}</span>
      </li>)}
    </ul>
  </section>;
}

export function StudySubjectSummary({exam}: {exam: Exam}) {
  return (
    <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-3 bg-slate-50/80 px-4 py-4 dark:bg-slate-800/50 sm:px-5">
      <span className="min-w-0">
        <span className="block break-words font-bold text-slate-900 dark:text-white">{exam.subject}</span>
        <span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">Exam date: {formatDate(exam.date)}</span>
        <span className="mt-1 inline-flex rounded-full border border-indigo-100 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300">Difficulty: {exam.difficulty || 'Not selected'}</span>

        <span className="mt-1 ml-1 inline-flex rounded-full border border-sky-100 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300">Preparation: {exam.preparationLevel === 'Well Prepared' ? 'Advanced' : exam.preparationLevel || 'Not selected'}</span>
      </span>

    </summary>
  );
}

const formatDateTime = (dateValue: string) => {
  if (!dateValue) return 'Unknown upload time';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return dateValue;
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

const formatLocalDateKey = (dateValue: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) return formatDate(dateValue);
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short' }).format(date);
};

const formatLocalWeekday = (dateValue: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) return '';
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short' })
    .format(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
};

const formatStudyPlanDateLabel = (dateValue: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) return formatDate(dateValue);
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
};

const deactivateTasksAfterStudyCutoff = (tasks: StudyTask[], exams: Exam[] = [], todayKey: string = getDateKey()) => {
  const examById = new Map(exams.map((exam) => [exam.id, exam]));

  return tasks.map((task) => {
    const exam = examById.get(task.examId);
    return !exam || task.date > (getUpcomingCommonLastStudyDateKey(exams,todayKey) || '')
      ? { ...task, scheduled: false }
      : task;
  });
};

const getPlannerLastPairedStudyDateKey = (exams: Exam[], referenceDateKey: string = getDateKey()) =>
  getUpcomingCommonLastStudyDateKey(exams, referenceDateKey);

type PlannerRenderExpectation = {
  token: string;
  selectedSubjectKey: string;
  coverageNotice: string;
  subjectsWithoutStudyWindow: string[];
  subjects: Array<{ key: string; subject: string; examRecordIds: string[]; sessionIds: string[] }>;
};

function isHistoricalAssignment(task: StudyTask) {
  return task.status !== 'pending' || ['historical_assignment','outside_current_subject_study_window'].includes(task.unscheduledReason || '');
}

export const getRenderableSubjectTasks = (tasks: StudyTask[], records: Exam[], todayKey: string, timetableExams: Exam[] = records) => {
  const recordById = new Map([...timetableExams, ...records].map((record) => [record.id, record]));
  const recordIds = new Set(records.map((record) => record.id));
  const end = getUpcomingCommonLastStudyDateKey(timetableExams,todayKey);
  return tasks.filter((task) => {
    if (task.unscheduledReason === 'superseded_by_regeneration' || (task.scheduled === false && !isHistoricalAssignment(task))) return false;
    if (!recordIds.has(task.examId)) return false;
    const exam = recordById.get(task.examId);
    if (!exam || task.date < todayKey || task.date > (end || '')) return false;
    if (task.status === 'completed' || task.status === 'missed') return true;
    return task.status === 'pending';
  }).sort((a, b) => a.date.localeCompare(b.date) || a.subject.localeCompare(b.subject));
};

const isElementVisiblyMounted = (element: HTMLElement | null): boolean => {
  if (!element || !element.isConnected) return false;
  const style = window.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== 'none'
    && style.visibility !== 'hidden'
    && Number(style.opacity) !== 0
    && rect.width > 0
    && rect.height > 0;
};

type ExamPreparationView = 'planner' | 'saved-timetables' | 'study-plan' | 'timetable';

export const ExamPreparationPage: React.FC = () => {
  const { user, profile, loading: authLoading } = useAuth();
  const [view, setView] = useState<ExamPreparationView>('planner');
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  // Keep navigation only. The authenticated document query reloads all data.
  const [openedReminder,setOpenedReminder]=useState<{target:string;key:string} | null>(null);
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id || authLoading) return;
    const history = window.history;
    if (restoredFor.current !== user.id) {
      restoredFor.current = user.id;
      const url=new URL(window.location.href);
      const target=url.searchParams.get('studyReminder');
      if(target && TIMETABLE_DOCUMENT_ID_PATTERN.test(target)){
        const key=url.searchParams.get('reminderKey');
        if(key && /^\d{4}-\d{2}-\d{2}:(morning|evening)$/.test(key))setOpenedReminder({target,key});
        url.searchParams.delete('reminderKey');
        url.searchParams.delete('studyReminder');
        history.replaceState(history.state,'',url);
        setSelectedDocumentId(target);
        setView('study-plan');
        return;
      }
      const saved = history.state?.studyMatePlanner;
      if (saved?.owner === user.id && typeof saved.id === 'string') {
        setSelectedDocumentId(saved.id);
        setView(saved.view === 'timetable' ? 'timetable' : 'study-plan');
        return;
      }
    }
    const selection = selectedDocumentId && view !== 'saved-timetables'
      ? { owner: user.id, id: selectedDocumentId, view } : null;
    history.replaceState({...history.state, studyMatePlanner: selection}, '');
  }, [authLoading, user?.id, view, selectedDocumentId]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const studyPlanRootRef = useRef<HTMLDivElement | null>(null);
  const difficultyPlanDirtyRef = useRef(false);

  const [exams, setExams] = useState<Exam[]>([]);
  const [studyPlan, setStudyPlan] = useState<StudyTask[]>([]);
  const [questionPapers, setQuestionPapers] = useState<QuestionPaper[]>([]);
  const [analysisNotice, setAnalysisNotice] = useState('');
  const [showExtractionHelp, setShowExtractionHelp] = useState(false);
  const analysisLock = useRef(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isGeneratingPlanner, setIsGeneratingPlanner] = useState(false);
  const [isSavingStudyPreference, setIsSavingStudyPreference] = useState(false);
  const [reviewRows, setReviewRows] = useState<ExtractedExamRow[]>([]);
  const [showReviewPanel, setShowReviewPanel] = useState(false);
  const [editingPreferences, setEditingPreferences] = useState<Exam[] | null>(null);
  const generating = useRef(false);
  const [showPreferences, setShowPreferences] = useState(false);
  const preferencesFormRef = useRef<HTMLDivElement | null>(null);
  const [replacePrompt, setReplacePrompt] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingStorageReference, setPendingStorageReference] = useState<{ bucket: string; path: string } | null>(null);
  const [pendingDocumentId, setPendingDocumentId] = useState<string | null>(null);
  const [plannerNotice, setPlannerNotice] = useState('');
  const [loadedUpload, setLoadedUpload] = useState<{id: string; timestamp: string} | null>(null);
  const [plannerFailure, setPlannerFailure] = useState<{ operation: string; code?: string; message: string; retryAction?: 'generate' | 'sync' } | null>(null);
  const [isRetryingPlanSync, setIsRetryingPlanSync] = useState(false);
  const [studyPlanDownloadError, setStudyPlanDownloadError] = useState('');
  const [isDownloadingStudyPlan, setIsDownloadingStudyPlan] = useState(false);
  const [completionFeedbackTaskId, setCompletionFeedbackTaskId] = useState<string | null>(null);
  const [savingOutcome,setSavingOutcome] = useState(false);
  const [outcomeError,setOutcomeError] = useState('');
  const outcomeLock = useRef(false);
  const [manual,setManual] = useState(false);

  const [localCacheWarning, setLocalCacheWarning] = useState<'quota' | 'unavailable' | 'error' | null>(null);
  const [planSemester, setPlanSemester] = useState('');
  const [semesterError, setSemesterError] = useState('');
  const [stateOwnerId, setStateOwnerId] = useState<string | null>(null);
  const [activeTimetableId, setActiveTimetableId] = useState<string | null>(null);
  const [openSubjectSchedules, setOpenSubjectSchedules] = useState<Set<string>>(() => new Set());
  const [selectedSubjectKey, setSelectedSubjectKey] = useState('');
  const [plannerClockNow, setPlannerClockNow] = useState(() => new Date());
  const [pendingRenderExpectation, setPendingRenderExpectation] = useState<PlannerRenderExpectation | null>(null);
  const skipNextDocumentResetRef = useRef(false);
  const navigatedForGenerationTokenRef = useRef<string | null>(null);
  const emergencyNoticeLockUntilRef = useRef(0);
  const generationRunIdRef = useRef(0);
  const generationAbortControllerRef = useRef<AbortController | null>(null);
  const [isSavingGeneratedPlan, setIsSavingGeneratedPlan] = useState(false);
  useEffect(() => {
    if (!isGeneratingPlanner) {
      generationAbortControllerRef.current = null;
      setIsSavingGeneratedPlan(false);
    }
  }, [isGeneratingPlanner]);
  const [returnToPlannerAfterGeneration, setReturnToPlannerAfterGeneration] = useState(false);
  const [uploadedTimetables, setUploadedTimetables] = useState<UploadedTimetableCard[]>([]);
  const [pendingTimetableCleanups, setPendingTimetableCleanups] = useState<UploadedTimetableCard[]>([]);
  const [expandedUploadedTimetableId, setExpandedUploadedTimetableId] = useState<string | null>(null);
  const [isLoadingUploadedTimetables, setIsLoadingUploadedTimetables] = useState(true);
  const [isLoadingTimetableData, setIsLoadingTimetableData] = useState(view === 'study-plan' || view === 'timetable');
  const [uploadedTimetablesOwnerId, setUploadedTimetablesOwnerId] = useState<string | null>(null);
  const [uploadedTimetableError, setUploadedTimetableError] = useState('');
  const [, setShowUploadedTimetables] = useState(false);
  const [timetableCleanupRetryError, setTimetableCleanupRetryError] = useState('');
  const [retryingTimetableCleanupId, setRetryingTimetableCleanupId] = useState<string | null>(null);
  const [timetablePendingDelete, setTimetablePendingDelete] = useState<UploadedTimetableCard | null>(null);
  const [isDeletingTimetable, setIsDeletingTimetable] = useState(false);
  const [timetableDeleteError, setTimetableDeleteError] = useState('');
  const [timetableDeleteToast, setTimetableDeleteToast] = useState('');
  const [timetableDeleteErrorToast, setTimetableDeleteErrorToast] = useState('');
  const deletingTimetableRef = useRef(false);

  const [examPendingDelete, setExamPendingDelete] = useState<Exam | null>(null);
  const [isDeletingExam, setIsDeletingExam] = useState(false);
  const [examDeleteError, setExamDeleteError] = useState('');
  const [reviewRowPendingDelete, setReviewRowPendingDelete] = useState<ExtractedExamRow | null>(null);

  const archiveBelongsToCurrentUser = !!user?.id && uploadedTimetablesOwnerId === user.id;
  const visibleUploadedTimetables = archiveBelongsToCurrentUser ? uploadedTimetables : [];
  const visiblePendingTimetableCleanups = archiveBelongsToCurrentUser ? pendingTimetableCleanups : [];
  const refreshUploadedTimetables = async (): Promise<UploadedTimetableCard[] | null> => {
    if (authLoading) return null;
    if (!user?.id) {
      setUploadedTimetables([]);
      setPendingTimetableCleanups([]);
      setUploadedTimetablesOwnerId(null);
      return null;
    }
    setIsLoadingUploadedTimetables(true);
    setUploadedTimetableError('');
    try {
      const cards = await fetchUploadedTimetableCards(user.id);
      const { uploaded, pendingCleanup } = partitionTimetableCards(cards);
      setUploadedTimetables(uploaded);
      setPendingTimetableCleanups(pendingCleanup);
      setUploadedTimetablesOwnerId(user.id);
      return cards;
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError & {
        operation?: string;
        documentId?: string;
        bucket?: string;
        storagePath?: string;
      } : {};
      console.error('[exam-timetable] Uploaded timetable archive load failed', {
        operation: details.operation,
        documentId: details.documentId,
        bucket: details.bucket,
        storagePath: details.storagePath,
        code: details.code,
        message: details.message || String(error),
        status: details.status || details.statusCode,
        details: details.details,
        hint: details.hint,
      });
      setUploadedTimetableError('Previously uploaded timetables could not be loaded. Please try again.');
      return null;
    } finally {
      setIsLoadingUploadedTimetables(false);
    }
  };

  const updateSubjectStudyPreference = (subjectKey: string, field: 'difficulty' | 'preparationLevel', value: ExamDifficulty | PreparationLevel) => {
    setPlannerNotice('');
    if (field === 'difficulty') {
      if (!user?.id) {
        setPlannerNotice('Please sign in again before saving a difficulty change.');
        return;
      }
      if (isGeneratingPlanner || isSavingStudyPreference) {
        setPlannerNotice('Wait for the current study-plan update to finish before changing difficulty.');
        return;
      }
      const currentDifficulty = exams.find((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey)?.difficulty;
      if (currentDifficulty === value) return;
      const selectedTimetablePlanExists = visibleUploadedTimetables.some((timetable) =>
        timetable.hasStudyPlan
        && timetable.timetableId === (selectedDocumentId || activeTimetableId));
      const hasExistingPlan = studyPlan.length > 0
        || exams.some((exam) => (exam.savedStudyPlan?.length || 0) > 0)
        || selectedTimetablePlanExists;
      if (hasExistingPlan) {
        difficultyPlanDirtyRef.current = true;

      }
      const matchingRecords = exams.filter((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey);
      setIsSavingStudyPreference(true);
      void Promise.all(matchingRecords.map((exam) => supabase.from('exam_timetable_exams')
        .update({ difficulty: value })
        .eq('id', exam.id)
        .eq('user_id', user.id)
        .select('id, difficulty')))
        .then((results) => {
          const failedIndex = results.findIndex(({ data, error }, index) => error
            || data?.length !== 1
            || data[0].difficulty !== value
            || data[0].id !== matchingRecords[index].id);
          if (failedIndex >= 0) {
            const failed = results[failedIndex];
            const message = failed.error?.message || `Difficulty update returned no verified record for ${matchingRecords[failedIndex].subject}.`;
            setPlannerFailure({ operation: 'save_subject_difficulty', code: failed.error?.code, message });
            setPlannerNotice('The selected difficulty could not be saved. Please retry.');
          } else {
            setExams((current) => current.map((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey
              ? { ...exam, difficulty: value as ExamDifficulty }
              : exam));
            setPlannerFailure(null);
            void refreshUploadedTimetables();
          }
        })
        .catch((error: unknown) => {
          const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
          setPlannerFailure({ operation: 'save_subject_difficulty', code: details.code, message: details.message || String(error) });
          setPlannerNotice('The selected difficulty could not be saved. Please retry.');
        })
        .finally(() => setIsSavingStudyPreference(false));
      return;
    }
    if (!user?.id) {
      setPlannerNotice('Please sign in again before saving a preparation-level change.');
      return;
    }
    if (isGeneratingPlanner || isSavingStudyPreference) {
      setPlannerNotice('Wait for the current study-plan update to finish before changing a preference.');
      return;
    }
    const selectedTimetablePlanExists = visibleUploadedTimetables.some((timetable) =>
      timetable.hasStudyPlan
      && timetable.timetableId === (selectedDocumentId || activeTimetableId));
    const hasExistingPlan = studyPlan.length > 0
      || exams.some((exam) => (exam.savedStudyPlan?.length || 0) > 0)
      || selectedTimetablePlanExists;
    if (hasExistingPlan) {
      difficultyPlanDirtyRef.current = true;

    }
    const currentPreparationLevel = exams.find((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey)?.preparationLevel;
    if (currentPreparationLevel === value) return;
    const matchingRecords = exams.filter((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey);
    setIsSavingStudyPreference(true);
    void Promise.all(matchingRecords.map((exam) => supabase.from('exam_timetable_exams')
      .update({ preparation_level: value })
      .eq('id', exam.id)
      .eq('user_id', user.id)
      .select('id, preparation_level')))
      .then((results) => {
        const failedIndex = results.findIndex(({ data, error }, index) => error
          || data?.length !== 1
          || data[0].preparation_level !== value
          || data[0].id !== matchingRecords[index].id);
        if (failedIndex >= 0) {
          const failed = results[failedIndex];
          const message = failed.error?.message || `Preparation update returned no verified record for ${matchingRecords[failedIndex].subject}.`;
          setPlannerFailure({ operation: 'save_subject_preparation_level', code: failed.error?.code, message });
          setPlannerNotice('The selected preparation level could not be saved. Please retry.');
        } else {
          setExams((current) => current.map((exam) => normalizeExamSubjectKey(exam.subject) === subjectKey
            ? { ...exam, preparationLevel: value as PreparationLevel }
            : exam));
          setPlannerFailure(null);
          void refreshUploadedTimetables();
        }
      })
      .catch((error: unknown) => {
        const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
        setPlannerFailure({ operation: 'save_subject_preparation_level', code: details.code, message: details.message || String(error) });
        setPlannerNotice('The selected preparation level could not be saved. Please retry.');
      })
      .finally(() => setIsSavingStudyPreference(false));
  };

  const renderConfirmedTimetableTable = (rows: Exam[], ariaLabel: string) => (
    <section aria-label={ariaLabel} className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
            <tr><th className="px-4 py-3">Subject</th><th className="px-4 py-3">Exam Date</th><th className="px-4 py-3">Difficulty Level</th><th className="px-4 py-3">Preparation Level</th><th className="px-4 py-3">Actions</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((exam) => <tr key={exam.id} className="text-slate-700 dark:text-slate-300">
              {(() => {
                const isPersistedExam = !exam.id.startsWith('extracted:');
                return <>
              <td className="break-words px-4 py-3 font-medium text-slate-900 dark:text-white">{exam.subject}</td>
              <td className="whitespace-nowrap px-4 py-3">{exam.date ? formatDate(exam.date) : 'â€"'}</td>
              <td className="px-4 py-3">
                <select required aria-label={`Difficulty for ${exam.subject}`} value={exam.difficulty || ''} disabled={!isPersistedExam || isSavingStudyPreference || isGeneratingPlanner} onChange={(event) => {
                  if (event.target.value) updateSubjectStudyPreference(normalizeExamSubjectKey(exam.subject), 'difficulty', event.target.value as ExamDifficulty);
                }} className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800">
                  <option value="">Select difficulty</option><option value="Easy">Easy</option><option value="Medium">Medium</option><option value="Difficult">Difficult</option>
                </select>
              </td>
              <td className="px-4 py-3">
                <select required aria-label={`Preparation level for ${exam.subject}`} value={exam.preparationLevel || ''} disabled={!isPersistedExam || isSavingStudyPreference || isGeneratingPlanner} onChange={(event) => {
                  if (event.target.value) updateSubjectStudyPreference(normalizeExamSubjectKey(exam.subject), 'preparationLevel', event.target.value as PreparationLevel);
                }} className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800">
                  <option value="">Select preparation level</option><option value="Beginner">Beginner</option><option value="Intermediate">Intermediate</option><option value="Well Prepared">Well Prepared</option>
                </select>
              </td>
              <td className="px-4 py-3 text-right">{isPersistedExam && <button type="button" title={`Delete ${exam.subject}`} aria-label={`Delete examination: ${exam.subject}`} onClick={() => { setExamDeleteError(''); setExamPendingDelete(exam); }} className="rounded-lg p-2 text-rose-600 transition-colors hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-500 dark:text-rose-400 dark:hover:bg-rose-950/40"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>}</td>
                </>;
              })()}
            </tr>)}
          </tbody>
        </table>
      </div>
    </section>
  );

  useEffect(() => {
    const savedSemester = normalizeSemester(profile?.semester);
    if (savedSemester) setPlanSemester((current) => current || savedSemester);
  }, [profile?.semester]);

  useEffect(() => {
    let isCurrentUser = true;
    const activeUserId = user?.id || null;
    const saved = readExamPreparationState(activeUserId);
    const shouldLoadSelectedTimetable = view === 'study-plan' || view === 'timetable'
      || (view === 'planner' && !!selectedDocumentId);
    setCompletionFeedbackTaskId(null);
    setStateOwnerId(activeUserId);
    setEditingPreferences(null);
    setAnalysisNotice('');
    if (!skipNextDocumentResetRef.current && Date.now() > emergencyNoticeLockUntilRef.current) {
      if (import.meta.env.DEV) {
        console.debug('[exam-planner] Reloading the selected timetable.');
      }
      setPlannerNotice('');
      setPlannerFailure(null);
    }
    difficultyPlanDirtyRef.current = false;
    setStudyPlanDownloadError('');
    // Exam Timeline rows must come from the authenticated student's confirmed
    // Supabase timetable, never from unverified browser-local fallback data.
    setExams([]);
    setShowPreferences(false);
    setOpenSubjectSchedules(new Set());
    setSelectedSubjectKey('');
    setActiveTimetableId(null);
    if (skipNextDocumentResetRef.current) {
      skipNextDocumentResetRef.current = false;
    } else {
      setPendingRenderExpectation(null);
      setStudyPlan([]);
    }
    setQuestionPapers(saved.questionPapers);
    setIsLoadingTimetableData(shouldLoadSelectedTimetable && !!user?.id);

    if (user?.id && shouldLoadSelectedTimetable && selectedDocumentId) {
      let documentRequest = supabase.from('exam_timetable_documents')
        .select('id, uploaded_at, extracted_rows, confirmation_status, deletion_requested_at, storage_delete_completed_at')
        .eq('user_id', user.id)
        .is('deletion_requested_at', null)
        .is('storage_delete_completed_at', null)
        .eq('id', selectedDocumentId);
      if (view === 'study-plan' || view === 'planner') documentRequest = documentRequest.eq('confirmation_status', 'confirmed');
      void (async () => {
        try {
          const { data: confirmedDocuments, error: documentsError } = await documentRequest;
          if (documentsError) throw documentsError;
          const cardForSelection = (visibleUploadedTimetables || []).find((t: any) =>
            [t.id, t.timetableId, t.documentId].filter(Boolean).includes(selectedDocumentId)
          ) as any;
          const matchedDocId = (confirmedDocuments || []).find((document) =>
            document.id === selectedDocumentId || (cardForSelection && document.id === cardForSelection.id)
          )?.id;
          const selectedTimetableId = matchedDocId
            || (view === 'timetable' ? (cardForSelection?.timetableId || cardForSelection?.id || selectedDocumentId) : null);
          if (!isCurrentUser) return;
          if (!selectedTimetableId) {
            setActiveTimetableId(null);
            setShowPreferences(false);
            setAnalysisNotice(view === 'study-plan'
              ? 'This uploaded timetable is unavailable or has not been confirmed.'
              : 'This uploaded timetable is unavailable.');
            return;
          }
          const { data, error } = await supabase.from('exam_timetable_exams')
            .select('id, subject, subject_code, exam_date, exam_time, venue, semester, exam_type, timetable_id, source_file_name, difficulty, preparation_level, study_plan, created_at')
            .eq('user_id', user.id)
            .eq('timetable_id', selectedTimetableId)
            .order('exam_date', { ascending: true });
          if (error) {
            console.error('[exam-timetable] Saved timetable load failed', {
              code: error.code, message: error.message, details: error.details, hint: error.hint,
            });
            if (!isCurrentUser) return;
            setAnalysisNotice('Saved timetable data could not be loaded. Please refresh the page and try again.');
            return;
          }
          let optionalTopicsById = new Map<string, Pick<PersistedExamRow, 'syllabus_topics' | 'selected_topics' | 'topic_progress'>>();
          try {
            let topicRequest = supabase.from('exam_timetable_exams')
              .select('id, syllabus_topics, selected_topics, topic_progress')
              .eq('user_id', user.id)
              .eq('timetable_id', selectedTimetableId);
            const { data: topicRows, error: topicError } = await topicRequest;
            if (topicError) {
              console.warn('[exam-planner] Optional saved course topics were unavailable; using general subject sessions.', {
                code: topicError.code, message: topicError.message, details: topicError.details, hint: topicError.hint,
              });
            } else {
              optionalTopicsById = new Map((topicRows || []).map((row) => [row.id, row as Pick<PersistedExamRow, 'syllabus_topics' | 'selected_topics' | 'topic_progress'>]));
            }
          } catch (topicError) {
            console.warn('[exam-planner] Optional saved course topics could not be loaded; using general subject sessions.', topicError);
          }
          if (!isCurrentUser) return;
          const reviewed=confirmedDocuments?.find(doc=>doc.id===selectedTimetableId)?.extracted_rows;
          const mappedExamRows: Exam[] = (data || []).map((row) => mapPersistedExam({
            ...(row as PersistedExamRow),
            exam_time:savedExamTime(row,reviewed),
            ...(optionalTopicsById.get(row.id) || {}),
          }));
          const storedExamRows = mappedExamRows.filter((exam) => exam.timetableId === selectedTimetableId);
          const storedExams: Exam[] = deduplicateExamRecords(storedExamRows);
          const activeExamIds = new Set(storedExams.map((exam) => exam.id));
          const duplicateExamRows = storedExamRows.filter((exam, index) => storedExamRows.some((candidate, candidateIndex) => {
            if (candidateIndex >= index) return false;
            const sameId = candidate.id === exam.id;
            const sameSubjectDate = normalizeExamSubjectKey(candidate.subject) === normalizeExamSubjectKey(exam.subject)
              && candidate.date === exam.date
              && candidate.timetableId === exam.timetableId;
            return sameId || sameSubjectDate;
          }));
          if (duplicateExamRows.length) {
            console.warn('[exam-planner] Duplicate confirmed examination records were deduplicated; their JSONB task rows are included in reconciliation.', {
              duplicates: duplicateExamRows.map((exam) => ({
                examId: exam.id,
                subject: exam.subject,
                examDate: exam.date,
                timetableId: exam.timetableId,
                sessions: (exam.savedStudyPlan || []).map((task) => ({
                  subject: task.subject,
                  examId: task.examId,
                  taskId: task.id,
                  date: task.date,
                  status: task.status,
                  scheduled: task.scheduled,
                })),
              })),
            });
          }
          if (!isCurrentUser) return;
          setActiveTimetableId(selectedTimetableId);
          const timestamp = confirmedDocuments?.find(doc => doc.id === selectedTimetableId)?.uploaded_at;
          setLoadedUpload(timestamp ? {id: selectedTimetableId, timestamp} : null);
          const windowInfo = getPlannerWindow(timestamp, storedExams);
          if (!windowInfo || windowInfo.emergency || windowInfo.remaining === 0) {
            setExams(storedExams);
            setStudyPlan(storedExamRows.flatMap(e => e.savedStudyPlan || []));
            setShowPreferences(false);
            return;
          }
          let normalizedTasks: StudyTask[] | null = null;
          if (view === 'study-plan' && selectedTimetableId) {
            try {
              normalizedTasks = await loadExamStudyPlanTasks(user.id, selectedTimetableId);
            } catch (planError) {
              console.warn('[exam-planner] Normalized study plan could not be loaded; falling back to the existing exam-row JSONB plans.', planError);
            }
          }
          if (!isCurrentUser) return;
          const jsonTasks = storedExamRows.flatMap((exam) => exam.savedStudyPlan || []);
           const normalizedRows = normalizedTasks || [];
           const duplicateJsonTaskIds = getDuplicateStudyPlanTaskIdDiagnostics(jsonTasks);
           if (duplicateJsonTaskIds.length) {
             console.error('[exam-planner] Duplicate task IDs exist in saved examination JSONB plans; each conflicting session is listed for reconciliation.', duplicateJsonTaskIds);
           }
           const jsonDateDiagnostics = getInvalidStudyPlanDateDiagnostics(jsonTasks);
           const normalizedDateDiagnostics = getInvalidStudyPlanDateDiagnostics(normalizedRows);
           if (jsonDateDiagnostics.length || normalizedDateDiagnostics.length) {
             console.error('[exam-planner] Invalid saved date groups before JSONB/normalized merge', {
               jsonb: jsonDateDiagnostics,
               normalizedSupabase: normalizedDateDiagnostics,
             });
           }
          const taskById = new Map(jsonTasks.map((task) => [task.id, task]));
           const originsByTaskId = new Map<string, Set<string>>();
           jsonTasks.forEach((task) => originsByTaskId.set(task.id, new Set([...(originsByTaskId.get(task.id) || []), 'exam-row-jsonb'])));
           for (const normalizedTask of normalizedRows) {
            const jsonTask = taskById.get(normalizedTask.id);
            if (normalizedTask.unscheduledReason === 'superseded_by_regeneration' || jsonTask?.status === 'completed' || (normalizedTask.status === 'pending' && (jsonTask?.status === 'missed' || jsonTasks.some(t => t.preparationLevel)))) continue;
             originsByTaskId.set(normalizedTask.id, new Set([...(originsByTaskId.get(normalizedTask.id) || []), 'normalized-exam-study-tasks']));
            taskById.set(normalizedTask.id, {
              ...jsonTask,
              ...normalizedTask,
              completedAt: normalizedTask.completedAt || jsonTask?.completedAt,
              understandingFeedback: normalizedTask.understandingFeedback || jsonTask?.understandingFeedback,
            });
          }
           const mergedTasks = [...taskById.values()];
           const mergedDateDiagnostics = getInvalidStudyPlanDateDiagnostics(mergedTasks);
           if (mergedDateDiagnostics.length) {
             console.error('[exam-planner] Invalid saved date groups after JSONB/normalized merge', {
               invalidDates: mergedDateDiagnostics.map((diagnostic) => ({
                 ...diagnostic,
                 sessions: diagnostic.sessions.map((session) => ({
                   ...session,
                   sources: [...(originsByTaskId.get(session.taskId) || new Set(['unknown']))],
                 })),
               })),
             });
           }
           const currentDateKey = getDateKey();
           const baseLoadedPlan = mergedTasks;
           const loadReconciliation = reconcileScheduledStudyPlan(baseLoadedPlan, storedExams, currentDateKey);
           let loadedStudyPlan = loadReconciliation.tasks;
           if (loadReconciliation.changedTaskIds.length) {
             console.warn('[exam-planner] Reconciled obsolete or over-capacity saved sessions; task progress remains intact.', {
               changedTaskIds: loadReconciliation.changedTaskIds,
               invalidDates: mergedDateDiagnostics,
             });
             try {
               // Clear duplicate exam-row JSONB schedules as well as repairing the
               // canonical rows, otherwise a duplicate record could reintroduce
               // obsolete tasks on the next load.
               const repairPlanByExam = new Map<string, StudyTask[]>(storedExamRows.map((exam) => [exam.id, []]));
               loadedStudyPlan.filter((task) => activeExamIds.has(task.examId)).forEach((task) =>
                 repairPlanByExam.set(task.examId, [...(repairPlanByExam.get(task.examId) || []), task]));
               const repairedJsonRows = await Promise.all(storedExamRows.map((exam) => supabase.from('exam_timetable_exams')
                 .update({ study_plan: repairPlanByExam.get(exam.id) || [] })
                 .eq('id', exam.id).eq('user_id', user.id)
                 .select('id, study_plan')));
               const failedRepairWriteIndex = repairedJsonRows.findIndex(({ data: repairedRows, error }, index) => error
                 || repairedRows?.length !== 1
                 || !Array.isArray(repairedRows?.[0]?.study_plan)
                 || repairedRows[0].study_plan.length !== (repairPlanByExam.get(storedExamRows[index].id) || []).length);
               if (failedRepairWriteIndex >= 0) {
                 const failedRepair = repairedJsonRows[failedRepairWriteIndex];
                 if (failedRepair.error) throw failedRepair.error;
                 throw new Error(`JSONB repair read-back failed for examination ${storedExamRows[failedRepairWriteIndex].id}.`);
               }
               await saveExamStudyPlan({
                 userId: user.id,
                 timetableId: selectedTimetableId,
                 exams: storedExams,
                 tasks: loadedStudyPlan,
                 touchGeneratedAt: false,
               });
               const repairedNormalizedTasks = await loadExamStudyPlanTasks(user.id, selectedTimetableId);
               if (!repairedNormalizedTasks) throw new Error('The repaired normalized study plan could not be read back.');
               const repairedById = new Map(loadedStudyPlan.map((task) => [task.id, task]));
               repairedNormalizedTasks.forEach((task) => repairedById.set(task.id, {
                 ...repairedById.get(task.id),
                 ...task,
               }));
               const verifiedRepair = reconcileScheduledStudyPlan(
                 [...repairedById.values()],
                 storedExams,
                 currentDateKey,
               );
               const repairValidationErrors = validateSavedStudyPlan(verifiedRepair.tasks, storedExams);
               if (verifiedRepair.changedTaskIds.length || repairValidationErrors.length) {
                 console.error('[exam-planner] Repaired Supabase study plan failed final validation', {
                   changedTaskIds: verifiedRepair.changedTaskIds,
                   validationErrors: repairValidationErrors,
                   invalidDates: getInvalidStudyPlanDateDiagnostics(verifiedRepair.tasks),
                 });
                 throw new Error(repairValidationErrors[0] || 'The saved study plan still contains an invalid scheduled date group.');
               }
               loadedStudyPlan = verifiedRepair.tasks;
               console.info('[exam-planner] Obsolete saved sessions were marked unscheduled and both stores were verified.', {
                 repairedTaskCount: loadReconciliation.changedTaskIds.length,
                 verifiedScheduledTaskCount: loadedStudyPlan.filter((task) => task.scheduled !== false).length,
               });
             } catch (repairError) {
               loadedStudyPlan = baseLoadedPlan;
               const details = repairError && typeof repairError === 'object' ? repairError as TimetableDatabaseError : {};
               console.error('[exam-planner] Saved study-plan repair failed; invalid records remain blocked from display.', {
                 code: details.code,
                 message: details.message || String(repairError),
                 invalidDates: getInvalidStudyPlanDateDiagnostics(baseLoadedPlan),
                 error: repairError,
               });
               setPlannerFailure({
                 operation: 'repair_saved_study_plan',
                 code: details.code,
                 message: details.message || String(repairError),
                 retryAction: 'generate',
               });
               setPlannerNotice('The saved study plan contained obsolete or over-capacity sessions. Automatic repair could not be verified; regenerate the plan to retry.');
             }
           }
          setStudyPlan(loadedStudyPlan);
          setExams(storedExams.map((exam) => ({
            ...exam,
            savedStudyPlan: loadedStudyPlan.filter((task) => task.examId === exam.id),
          })));
          const loadedSubjectGroups = groupExamsBySubject(storedExams);
          const hasSavedPlan = loadedStudyPlan.some((task) =>
            task.status === 'pending' || task.status === 'completed' || task.status === 'missed');
          const hasSavedTasksForGroup = ({ records }: typeof loadedSubjectGroups[number]) => records.some((record) =>
            loadedStudyPlan.some((task) => task.examId === record.id
              && (task.status === 'pending' || task.status === 'completed' || task.status === 'missed')));
          const firstSavedSubject = loadedSubjectGroups.find((group) => getDaysRemaining(group.exam.date) >= 0 && hasSavedTasksForGroup(group))
            || loadedSubjectGroups.find(hasSavedTasksForGroup);
          if (firstSavedSubject) {
            setSelectedSubjectKey(firstSavedSubject.key);
            setOpenSubjectSchedules(new Set([firstSavedSubject.key]));
          } else if (loadedSubjectGroups.length) {
            setSelectedSubjectKey(loadedSubjectGroups[0].key);
            setOpenSubjectSchedules(new Set([loadedSubjectGroups[0].key]));
          }
          if (storedExams.length) {
            if (hasSavedPlan) {
              setShowPreferences(false);
            } else if (view === 'study-plan') {
              // Opening a timetable to generate its first plan is an explicit
              // action; saved plans stay collapsed on load.
              setPlannerNotice('');
      setShowPreferences(true);
            }
          }
          if (view === 'study-plan' && !storedExams.length) {
            setAnalysisNotice('No confirmed examinations are available for this uploaded timetable.');
          }
        } catch (error: unknown) {
          if (!isCurrentUser) return;
          const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
          console.error('[exam-timetable] Saved timetable request failed', {
            code: details.code, message: details.message || String(error), details: details.details, hint: details.hint,
          });
          setAnalysisNotice('Saved timetable data could not be loaded. Please refresh the page and try again.');
        } finally {
          if (isCurrentUser) setIsLoadingTimetableData(false);
        }
      })();
    } else {
      if (shouldLoadSelectedTimetable && !selectedDocumentId) {
        setAnalysisNotice('The selected timetable ID is missing.');
      }
      setIsLoadingTimetableData(false);
    }
    return () => { isCurrentUser = false; };
  }, [user?.id, view, selectedDocumentId]);

  useEffect(() => {
    if (!user?.id || stateOwnerId !== user.id) return;
    const result = saveExamPreparationState(user.id, { exams, studyPlan, questionPapers });
    if (result.ok === false) setLocalCacheWarning(result.reason);
    else if (!result.skipped) setLocalCacheWarning(null);
  }, [exams, studyPlan, questionPapers, stateOwnerId, user?.id]);

  useEffect(() => {
    let active = true;
    setUploadedTimetables([]);
    setPendingTimetableCleanups([]);
    setUploadedTimetablesOwnerId(null);
    setUploadedTimetableError('');
    if (authLoading) {
      setIsLoadingUploadedTimetables(true);
      return () => { active = false; };
    }
    if (!user?.id) {
      setIsLoadingUploadedTimetables(false);
      return () => { active = false; };
    }
    setIsLoadingUploadedTimetables(true);
    void fetchUploadedTimetableCards(user.id).then((cards) => {
      if (!active) return;
      const { uploaded, pendingCleanup } = partitionTimetableCards(cards);
      setUploadedTimetables(uploaded);
      setPendingTimetableCleanups(pendingCleanup);
      setUploadedTimetablesOwnerId(user.id);
    }).catch((error: unknown) => {
      if (!active) return;
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError & {
        operation?: string;
        documentId?: string;
        bucket?: string;
        storagePath?: string;
      } : {};
      console.error('[exam-timetable] Uploaded timetable archive load failed', {
        operation: details.operation,
        documentId: details.documentId,
        bucket: details.bucket,
        storagePath: details.storagePath,
        code: details.code,
        message: details.message || String(error),
        status: details.status || details.statusCode,
        details: details.details,
        hint: details.hint,
      });
      setUploadedTimetableError('Previously uploaded timetables could not be loaded. Please try again.');
    }).finally(() => {
      if (active) setIsLoadingUploadedTimetables(false);
    });
    return () => { active = false; };
  }, [authLoading, user?.id]);

  const retryLocalCacheSave = () => {
    if (!user?.id) return;
    const result = saveExamPreparationState(user.id, { questionPapers });
    if (result.ok === false) setLocalCacheWarning(result.reason);
    else setLocalCacheWarning(null);
  };

  const documentId = selectedDocumentId || activeTimetableId;
  const uploadTimestamp = loadedUpload && loadedUpload.id === documentId ? loadedUpload.timestamp
    : visibleUploadedTimetables.find(t => t.timetableId === documentId)?.uploadedAt;
  const todayKey = getDateKey();
  const plannerWindow = getPlannerWindow(uploadTimestamp, exams, todayKey);
  const period=examPeriod(exams,todayKey);
  const blocked=!!period && period.status!=='open';
  const plannerUpcomingExams = useMemo(()=>plannerWindow?.remaining ? exams.filter(e=>!e.completed) : [],[exams,plannerWindow?.remaining]);

  const plannerSubjectGroups = useMemo(() => groupExamsBySubject(plannerUpcomingExams), [plannerUpcomingExams]);
  const rhythmSubjectGroups = useMemo(() => plannerSubjectGroups
    .filter((group) => !group.exam.completed && getDaysRemaining(group.exam.date) >= 0), [plannerSubjectGroups, todayKey]);

  const hasGeneratedStudyPlan = studyPlan.some(t=>t.date>=todayKey && t.scheduled!==false && plannerUpcomingExams.some(e=>e.id===t.examId));
  const studyPlanValidationErrors = useMemo(
    () => plannerWindow?.mode !== 'normal' ? [] : validateSavedStudyPlan(studyPlan, exams),
    [studyPlan, exams, plannerWindow?.mode],
  );
  const visiblePlan = useMemo(() => applicableTasks(studyPlan, todayKey), [studyPlan,todayKey]);
  useEffect(() => {
    if (!studyPlanValidationErrors.length) return;
    console.error('[exam-planner] Saved plan is blocked by invalid scheduled date groups.', {
      validationErrors: studyPlanValidationErrors,
      invalidDates: getInvalidStudyPlanDateDiagnostics(studyPlan),
    });
  }, [studyPlan, studyPlanValidationErrors]);
  const studyPlanSubjectGroups = plannerWindow?.mode === 'normal' && hasGeneratedStudyPlan
    ? plannerSubjectGroups
    : [];
  const studyPlanOverviewRows = useMemo(() => {
    if (studyPlanValidationErrors.length) return [];
    const byDate = new Map<string, StudyTask[]>();
    const seenTasks = new Set<string>();
    for (const { records } of studyPlanSubjectGroups) {
      for (const task of getRenderableSubjectTasks(visiblePlan, records, plannerWindow?.firstOpenDate || todayKey, exams)) {
        if (seenTasks.has(task.id)) continue;
        seenTasks.add(task.id);
        byDate.set(task.date, [...(byDate.get(task.date) || []), task]);
      }
    }
    return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, tasks]) => ({
      date,
      tasks: tasks.sort((a, b) => a.subject.localeCompare(b.subject)),

    }));
  }, [exams, visiblePlan, studyPlanValidationErrors, studyPlanSubjectGroups, todayKey, plannerWindow?.start]);

  const allocationSummary = summarizeAssignments(plannerUpcomingExams, studyPlanOverviewRows);
  const isTriageLocked = !!plannerWindow?.emergency;
  const studyPlanDateRange = plannerWindow
    ? [plannerWindow.firstOpenDate, plannerWindow.end].map(formatDate).join(' - ') : '';
  const subjectsMissingStudyPreferences = plannerSubjectGroups.filter(({ exam }) =>
    !['Easy', 'Medium', 'Difficult'].includes(exam.difficulty || '')
      || !['Beginner', 'Intermediate', 'Well Prepared'].includes(exam.preparationLevel || ''));
  const subjectsPastStudyWindow = rhythmSubjectGroups.filter(({ records }) =>
    !getRenderableSubjectTasks(visiblePlan, records, plannerWindow?.firstOpenDate || todayKey, exams).length
    && !records.some((record) => !record.completed && record.date >= todayKey
      && (plannerWindow?.end || '') >= todayKey));

  const selectedSubjectGroup = plannerSubjectGroups.find(({ key }) => key === selectedSubjectKey) || plannerSubjectGroups[0] || null;

  useEffect(() => {
    if (view !== 'study-plan') return;
    if (!plannerSubjectGroups.length) {
      if (selectedSubjectKey) setSelectedSubjectKey('');
      return;
    }
    if (!plannerSubjectGroups.some(({ key }) => key === selectedSubjectKey)) {
      const nextKey = plannerSubjectGroups[0].key;
      setSelectedSubjectKey(nextKey);
      setOpenSubjectSchedules(new Set([nextKey]));
    }
  }, [plannerSubjectGroups, selectedSubjectKey, view]);

  useEffect(() => {
    const refreshLocalClock = () => setPlannerClockNow(new Date());
    const tomorrow = new Date(plannerClockNow.getFullYear(), plannerClockNow.getMonth(), plannerClockNow.getDate() + 1);
    const timeoutId = window.setTimeout(refreshLocalClock, Math.max(1, tomorrow.getTime() - Date.now() + 5));
    window.addEventListener('focus', refreshLocalClock);
    document.addEventListener('visibilitychange', refreshLocalClock);
    return () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      window.removeEventListener('focus', refreshLocalClock);
      document.removeEventListener('visibilitychange', refreshLocalClock);
    };
  }, [plannerClockNow, view]);

  useEffect(() => {
    if (view !== 'study-plan' || plannerWindow?.mode !== 'normal') return;
    if (!plannerSubjectGroups.length) return;
    const root = studyPlanRootRef.current;
    const cardElements = Array.from(root?.querySelectorAll<HTMLElement>('[data-study-subject-key]') || []);
    console.info('[exam-planner] loaded plan final rendering snapshot', {
      confirmedSubjectCount: plannerSubjectGroups.length,
      upcomingSubjectCount: rhythmSubjectGroups.length,
      renderedSubjectCardCount: cardElements.length,
      selectedSubjectKey: selectedSubjectGroup?.key || null,
      visibleSubjects: plannerSubjectGroups.map(({ key, exam, records }) => {
        const tasks = getRenderableSubjectTasks(visiblePlan, records, plannerWindow?.firstOpenDate || todayKey, exams);
        const scheduledDates = tasks.filter((task) => task.status === 'pending' && task.scheduled !== false)
          .map((task) => task.date).sort();
        const recordIds = new Set(records.map((record) => record.id));
        const subjectStateTasks = studyPlan.filter((task) => recordIds.has(task.examId));
        const card = cardElements.find((element) => element.dataset.studySubjectKey === key) || null;
        const schedule = card?.querySelector<HTMLElement>('[data-study-schedule]') || null;
        const domSessionElements = Array.from(schedule?.querySelectorAll<HTMLElement>('[data-study-session-id]') || []);
        const domSessionIds = domSessionElements.map((element) => element.dataset.studySessionId || '');
        return {
          subjectId: exam.id,
          subject: exam.subject,
          examDate: exam.date,
          upcoming: rhythmSubjectGroups.some((group) => group.key === key),
          subjectCardPresent: !!card,
          cardMountedAndVisible: isElementVisiblyMounted(card),
          dropdownExpanded: openSubjectSchedules.has(key),
          scheduleMountedAndVisible: isElementVisiblyMounted(schedule),
          stateSessionCount: subjectStateTasks.length,
          renderedSessionCount: tasks.length,
          firstScheduledDate: scheduledDates[0] || null,
          lastScheduledDate: scheduledDates.at(-1) || null,
          domSessionCount: domSessionIds.length,
          missingDomSessionIds: tasks.map((task) => task.id).filter((id) => !domSessionIds.includes(id)),
          hiddenDomSessionIds: domSessionElements.filter((element) => !isElementVisiblyMounted(element)).map((element) => element.dataset.studySessionId || ''),
          sessionIds: tasks.map((task) => task.id),
          sessions: tasks.map((task) => ({
            id: task.id,
            examId: task.examId,
            date: task.date,
            topic: task.topic,
            status: task.status,
            type: task.type,
            difficulty: task.difficulty,
          })),
        };
      }),
    });
  }, [exams, openSubjectSchedules, plannerSubjectGroups, rhythmSubjectGroups, selectedSubjectGroup, selectedSubjectKey, studyPlan, todayKey, view]);

  useEffect(() => {
    if (!pendingRenderExpectation) return;
    const root = studyPlanRootRef.current;
    if (!root && studyPlan.length > 0) {
      if (returnToPlannerAfterGeneration && navigatedForGenerationTokenRef.current !== pendingRenderExpectation.token) {
        navigatedForGenerationTokenRef.current = pendingRenderExpectation.token;
        setShowPreferences(false);
        setView('planner');
      }
      return;
    }
    navigatedForGenerationTokenRef.current = null;
    const renderedIds = Array.from(root?.querySelectorAll<HTMLElement>('[data-study-session-id]') || [])
      .map((element) => element.dataset.studySessionId || '');
    const expectedIds = [...new Set(pendingRenderExpectation.subjects.flatMap((subject) => subject.sessionIds))];
    const renderedIdSet = new Set(renderedIds);
    const missingIds = expectedIds.filter((id) => !renderedIdSet.has(id));
    const duplicates = renderedIds.filter((id, index) => renderedIds.indexOf(id) !== index);
    const allRendered = expectedIds.length > 0 && missingIds.length === 0 && duplicates.length === 0;
    setPendingRenderExpectation(null);
    setIsGeneratingPlanner(false);
    if (allRendered || studyPlan.length > 0) {
      if (pendingRenderExpectation.coverageNotice) {
        setPlannerNotice(pendingRenderExpectation.coverageNotice);
      }
      if (returnToPlannerAfterGeneration) {
        setShowPreferences(false);
        setView('planner');
      }
    } else {
      console.error('[exam-planner] Subject-wise plan rendering verification failed', { missingIds, duplicates });
      setPlannerNotice('Your study plan was saved, but its subject schedules could not be displayed completely. Please refresh and try again.');
    }
    setReturnToPlannerAfterGeneration(false);
  }, [pendingRenderExpectation, returnToPlannerAfterGeneration, studyPlan]);
  const duplicateRowIds = useMemo(() => {
    const counts = new Map<string, number>();
    reviewRows.forEach((row) => {
      const key = `${normalizeExamSubjectName(row.subject).toLowerCase()}|${normalizeDateValue(row.date)}`;
      if (isVisibleExamSubject(row.subject) && normalizeDateValue(row.date)) counts.set(key, (counts.get(key) || 0) + 1);
    });
    return new Set(reviewRows.filter((row) => {
      const key = `${normalizeExamSubjectName(row.subject).toLowerCase()}|${normalizeDateValue(row.date)}`;
      return isVisibleExamSubject(row.subject) && !!normalizeDateValue(row.date) && (counts.get(key) || 0) > 1;
    }).map((row) => row.id));
  }, [reviewRows]);

  const handleFileSelection = async (files: FileList | File[] | null) => {
    if (isAnalyzing || analysisLock.current) return;
    setManual(false);
    setRestoreNeeded(false);
    const fileList = files ? Array.from(files) : [];
    if (!fileList.length) return;
    setAnalysisNotice('');
    setShowExtractionHelp(false);

    if (!isSupabaseConfigured()) {
      setAnalysisNotice('Supabase is not configured for this app. Please contact the app administrator before uploading.');
      setShowExtractionHelp(false);
      return;
    }

    for (const file of fileList) {
      if (file.size === 0) {
        setAnalysisNotice(`"${file.name}" is empty. Please choose a valid timetable file.`);
        setShowExtractionHelp(false);
        continue;
      }
      if (file.size > MAX_TIMETABLE_UPLOAD_SIZE) {
        setAnalysisNotice(`"${file.name}" is too large to process. Please upload one smaller than 12 MB.`);
        setShowExtractionHelp(false);
        continue;
      }
      if (!/\.(doc|docx)$/i.test(file.name) || !await validateTimetableUploadFile(file)) {
        setAnalysisNotice('Please upload a valid Word document (.doc or .docx) up to 12 MB.');
        setShowExtractionHelp(false);
        continue;
      }

      if (analysisLock.current) return;
      const samePendingFile = pendingFile === file;
      const documentId = samePendingFile && pendingDocumentId ? pendingDocumentId : crypto.randomUUID();
      setPendingFile(file);
      setPendingDocumentId(documentId);
      if (!samePendingFile) setPendingStorageReference(null);

      await analyzeTimetable(file, documentId, false, samePendingFile ? pendingStorageReference : null);
    }
  };

  const analyzeTimetable = async (
    file: File,
    requestedDocumentId = pendingDocumentId || crypto.randomUUID(),
    alreadyProcessing = false,
    recoveryReference = pendingStorageReference,
    savedDocumentRetry = false,
    correct = false,
  ) => {
    if (analysisLock.current || (isAnalyzing && !alreadyProcessing)) return;
    analysisLock.current = true;
    setIsAnalyzing(true);
    setAnalysisNotice('');
    setShowExtractionHelp(false);
    setPendingFile(file);
    let documentId = requestedDocumentId;
    let documentCanBeMarkedExtractionFailed = false;
    let uploadedReference: { bucket: string; path: string } | null = null;

    try {
      if (!user?.id) throw new Error('AUTH_REQUIRED');
      if (file.size > MAX_TIMETABLE_UPLOAD_SIZE) throw new Error('FILE_TOO_LARGE');
      if (!await validateTimetableUploadFile(file)) throw new Error('UNSUPPORTED_FILE');
      const savedDocument = savedDocumentRetry && recoveryReference
        ? {
          documentId: requestedDocumentId,
          bucket: recoveryReference.bucket,
          path: recoveryReference.path,
          document: await getSavedDocumentForAnalysisRetry(file, user.id, requestedDocumentId, recoveryReference),
        }
        : await ensureTimetableDocumentSaved(
          file, user.id, requestedDocumentId, planSemester, recoveryReference,
        );
      documentId = savedDocument.documentId;
      documentCanBeMarkedExtractionFailed = savedDocument.document.extraction_status === 'pending'
        || savedDocument.document.extraction_status === 'failed';
      uploadedReference = { bucket: savedDocument.bucket, path: savedDocument.path };
      setPendingDocumentId(documentId);
      setPendingStorageReference(uploadedReference);
      void refreshUploadedTimetables();

      const saved = savedDocument.document;
      if (saved.confirmation_status === 'confirmed') {
        setShowReviewPanel(false);
        setPendingFile(null);
        setPendingDocumentId(null);
        setPendingStorageReference(null);
        setSelectedDocumentId(documentId);
        setView('timetable');
        return;
      }
      if (!correct && saved.extraction_status === 'extracted' && Array.isArray(saved.extracted_rows)) {
        if (!saved.extracted_rows.length) {
          setAnalysisNotice('No eligible subjects were found in this saved upload.');
          return;
        }
        setReviewRows(extractRowsFromAnalysis({ exams: saved.extracted_rows }));
        setPlanSemester(saved.semester || '');
        setShowReviewPanel(true);
        return;
      }
      const extracted = await extractTimetableRows(file, uploadedReference, documentId, correct);
      const rows = extracted.map((row) => ({
        ...row,
        subject: normalizeExamSubjectName(row.subject),
        date: normalizeDateValue(row.date),
      }));
      const includedRows = rows.filter((row) => !isExcludedTimetableSubject(row.subject));
      const extractedSubjectCount = new Set(includedRows.map((row) => normalizeExamSubjectKey(row.subject)).filter(Boolean)).size;
      let metadataStatusFailure: string | null = null;

      if (!rows.length) {
        if (documentCanBeMarkedExtractionFailed) {
          try {
            await updateTimetableDocument(user.id, documentId, {
              extraction_status: 'failed',
              extraction_error: 'NO_TIMETABLE_ENTRIES: No valid subject and examination date rows could be extracted.',
              extracted_subject_count: 0,
              extracted_rows: [],
              semester: planSemester || null,
            });
          } catch (metadataError) {
            console.error('[exam-timetable] Extraction failure status update failed', metadataError);
            const statusError = metadataError as TimetableDatabaseError;
            metadataStatusFailure = `Document extraction status could not be saved${statusError.code ? ` (${statusError.code})` : ''}: ${statusError.message || 'Supabase did not verify the document update.'}`;
          }
        }
        setAnalysisNotice([
          'The original document is stored, but no examination rows were extracted. You can download it from Uploaded Timetables and retry with a clearer document.',
          metadataStatusFailure,
        ].filter(Boolean).join(' '));
        setShowExtractionHelp(true);
        setShowReviewPanel(false);
        setReviewRows([]);
        void refreshUploadedTimetables();
        return;
      }

      if (!includedRows.length) {
        try {
          await updateTimetableDocument(user.id, documentId, {
            extraction_status: 'extracted',
            extraction_error: null,
            extracted_subject_count: 0,
            extracted_rows: [],
            semester: planSemester || null,
          });
        } catch (metadataError) {
          console.error('[exam-timetable] Filtered extraction metadata update failed', metadataError);
          const statusError = metadataError as TimetableDatabaseError;
          metadataStatusFailure = `Document extraction status could not be saved${statusError.code ? ` (${statusError.code})` : ''}: ${statusError.message || 'Supabase did not verify the document update.'}`;
        }
        setAnalysisNotice([
          'No valid examination subjects were found in this document. The original upload remains saved.',
          metadataStatusFailure,
        ].filter(Boolean).join(' '));
        setShowExtractionHelp(false);
        setShowReviewPanel(false);
        setReviewRows([]);
        void refreshUploadedTimetables();
        return;
      }

      try {
        await updateTimetableDocument(user.id, documentId, {
          extraction_status: 'extracted',
          extraction_error: null,
          extracted_subject_count: extractedSubjectCount,
          extracted_rows: includedRows.map((row) => ({
            subject: normalizeExamSubjectName(row.subject),
            exam_date: normalizeDateValue(row.date),
            subject_code: row.subjectCode?.trim() || null,
            exam_time: row.examTime || null,
            confidence: row.confidence, validationIssues: row.validationIssues,
            venue: row.venue.trim() || null,
          })),
          semester: planSemester || null,
        });
      } catch (metadataError) {
        console.error('[exam-timetable] Extracted document status update failed', metadataError);
        const statusError = metadataError as TimetableDatabaseError;
        metadataStatusFailure = `Document extraction status could not be saved${statusError.code ? ` (${statusError.code})` : ''}: ${statusError.message || 'Supabase did not verify the document update.'}`;
      }

      setReviewRows(includedRows);
      setShowReviewPanel(true);
      void refreshUploadedTimetables();
      setAnalysisNotice(metadataStatusFailure ?? '');
    } catch (error) {
      const details = error && typeof error === 'object'
        ? error as TimetableDatabaseError & {
          serverMessage?: string;
          operation?: string;
          requestId?: string;
          bucket?: string;
          storagePath?: string;
          storageReference?: { bucket: string; path: string };
          documentId?: string;
        }
        : {};
      const errorMessage = details.code || details.message || '';
      const diagnosticMessage = typeof details.serverMessage === 'string'
        ? details.serverMessage.slice(0, 300)
        : '';
      if (details.storageReference) {
        setPendingDocumentId(details.documentId || documentId);
        setPendingStorageReference(details.storageReference);
      }
      if (user?.id && documentCanBeMarkedExtractionFailed) {
        try {
          await updateTimetableDocument(user.id, documentId, {
            extraction_status: 'failed',
            extraction_error: (diagnosticMessage || errorMessage || 'ANALYSIS_FAILED').slice(0, 1000),
            semester: planSemester || null,
          });
        } catch (metadataError) {
          if (import.meta.env.DEV) console.error('[exam-timetable] Extraction error status could not be saved', metadataError);
        }
      }
      logTimetableUploadFailure(
        'extract_uploaded_timetable',
        error,
        file,
        {
          bucket: details.bucket,
          storagePath: details.storagePath,
          storageReference: details.storageReference || uploadedReference || undefined,
        },
      );
      if (errorMessage === 'TIMETABLE_UPLOAD_FAILED') {
        setAnalysisNotice('The timetable could not be uploaded. Please try again.');
      } else if (errorMessage === 'AUTH_REQUIRED') {
        setAnalysisNotice('Please sign in again before analyzing a timetable.');
      } else if (errorMessage === 'FILE_TOO_LARGE') {
        setAnalysisNotice('This file is too large to analyze. Please upload a smaller file.');
      } else if (errorMessage === 'DOCX_TOO_LARGE') {
        setAnalysisNotice('The Word document contains an unusually large text section. Please save a smaller .docx copy and try again.');
      } else if (errorMessage === 'DOCX_CORRUPTED') {
        setAnalysisNotice('This Word document is empty, invalid, or corrupted. Please upload a valid .docx document.');
      } else if (errorMessage === 'DOCX_UNSUPPORTED_COMPRESSION') {
        setAnalysisNotice('This Word document uses an unsupported compression format. Save it again as a standard .docx file.');
      } else if (errorMessage === 'DOCX_EMPTY') {
        setAnalysisNotice('No readable text or table was found in this Word document. Please choose another .docx file.');
      } else if (errorMessage === 'DOCX_EXTRACTION_FAILED') {
        setAnalysisNotice('Text could not be extracted from this Word document. Please upload another .docx file.');
      } else if (errorMessage === 'DOC_EXTRACTION_FAILED') {
        setAnalysisNotice('Text could not be extracted from this .doc file. Please save it as .docx and retry.');
      } else if (errorMessage === 'DOCUMENT_DOWNLOAD_FAILED') {
        setAnalysisNotice('The uploaded .doc file could not be read from private Storage. Please retry the upload.');
      } else if (errorMessage === 'DOCUMENT_STORAGE_REFERENCE_MISSING') {
        setAnalysisNotice('The uploaded document could not be linked to its saved file. Please retry the upload.');
      } else if (errorMessage === 'NO_TIMETABLE_ENTRIES') {
        setAnalysisNotice('No exam entries were detected. Please review the document or upload another timetable.');
      } else if (errorMessage === 'UNSUPPORTED_FILE') {
        setAnalysisNotice('Please upload a valid Word document (.doc or .docx) up to 12 MB.');
      } else if (errorMessage === 'DOCUMENT_TOO_MANY_PAGES') {
        setAnalysisNotice('This PDF has too many pages to extract safely. Upload a shorter timetable document.');
      } else if (errorMessage === 'DOCUMENT_EMPTY') {
        setAnalysisNotice('The original file is saved, but no readable timetable text was found. Try a clearer scan or a text-based PDF.');
      } else if (errorMessage === 'OCR_INITIALIZATION_FAILED') {
        setAnalysisNotice('OCR could not start for this scanned document. The original remains saved; retry analysis later without uploading it again.');
      } else if (errorMessage === 'OCR_RECOGNITION_FAILED') {
        setAnalysisNotice('OCR could not read one or more scanned pages. The original remains saved; retry analysis later without uploading it again.');
      } else if (errorMessage === 'OCR_NO_TEXT') {
        setAnalysisNotice('OCR completed, but could not read text from the scanned pages. Please check the scan quality and orientation.');
      } else if (errorMessage === 'PDF_NO_TEXT') {
        setAnalysisNotice('This PDF contains scanned pages or no readable exam text. Upload a text-based PDF or choose Enter Timetable Manually.');
      } else if (errorMessage === 'PDF_PASSWORD') {
        setAnalysisNotice('This PDF requires a password. Upload an unlocked copy or choose Enter Timetable Manually.');
      } else if (errorMessage === 'PDF_PARSE_FAILED') {
        setAnalysisNotice('The PDF is damaged or unreadable. Upload a new copy or choose Enter Timetable Manually.');
      } else if (errorMessage === 'DOCUMENT_RENDER_FAILED') {
        setAnalysisNotice('A PDF page could not be converted to an image for OCR. The original remains saved; retry analysis later.');
      } else if (errorMessage === 'DOCUMENT_EXTRACTION_FAILED') {
        setAnalysisNotice('The original file is saved, but text extraction failed. You can download it from Uploaded Timetables and retry.');
      } else if (details.operation === 'upload_original_timetable_file') {
        setAnalysisNotice('Supabase Storage could not save this document. Please check your connection and try again.');
      } else if (details.operation === 'verify_timetable_storage_object'
        && (details as { verificationState?: string }).verificationState === 'permission_denied') {
        setAnalysisNotice('Storage permissions prevented verification of the uploaded document. Please contact the app administrator.');
      } else if (details.operation === 'verify_timetable_storage_object') {
        setAnalysisNotice('The file may be stored, but Storage could not verify it. Retry this same file to safely finish the upload.');
      } else if (errorMessage === 'STORAGE_CONTENT_MISMATCH' || errorMessage === 'STORAGE_OBJECT_MISSING') {
        setAnalysisNotice('The saved file is missing or damaged. Select the same original file again to restore it.');
      } else if (errorMessage === 'STORAGE_OWNER_MISMATCH' || errorMessage === 'DOCUMENT_OWNER_MISMATCH') {
        setAnalysisNotice('The saved document does not belong to this account. Please sign in again and retry.');
      } else if (errorMessage === 'DOCUMENT_DELETE_IN_PROGRESS') {
        setAnalysisNotice('This document is already being removed. Finish or retry its deletion from Uploaded Timetables before uploading it again.');
      } else if (details.code === 'PGRST205') {
        setAnalysisNotice(details.storageReference
          ? 'The Supabase timetable document table is unavailable. The file is in Storage, but its metadata could not be saved; apply the timetable document migration, then retry this upload.'
          : 'The Supabase timetable document table is unavailable. The file was not uploaded; apply the timetable document migration, then retry.');
      } else if (details.operation === 'save_timetable_document_metadata'
        || details.operation === 'repair_timetable_document_storage_reference'
        || details.operation === 'verify_timetable_document_metadata') {
        setAnalysisNotice('The file upload may have completed, but its document record could not be verified. Your current timetable is unchanged; retry this upload to safely continue.');
      } else if (errorMessage === 'TIMETABLE_PARSE_FAILED') {
        setAnalysisNotice("The timetable text could not be interpreted. Retry analysis or review the saved document's formatting.");
      } else if (errorMessage === 'INVALID_FILE') {
        setAnalysisNotice('The uploaded document is invalid or corrupted. Please upload a valid .docx file.');
      } else if (errorMessage === 'SUPABASE_AUTH_FAILED') {
        setAnalysisNotice('Your session could not be verified. Please sign in again and retry.');
      } else if (errorMessage === 'AUTH_UNAVAILABLE') {
        setAnalysisNotice('Server authentication is not configured. Please contact the app administrator.');
      } else if (errorMessage === 'ANALYSIS_UNAVAILABLE') {
        setAnalysisNotice('The timetable analysis service could not be reached. Check your connection and try again.');
      } else if (errorMessage === 'ANALYSIS_TIMEOUT') {
        setAnalysisNotice('Timetable analysis took too long. Retry analysis of the saved document; you do not need to upload it again.');
      } else if (errorMessage === 'INVALID_ANALYSIS_REQUEST') {
        setAnalysisNotice('The extracted timetable could not be sent for analysis. Your uploaded document is preserved; retry analysis or choose another readable copy.');
      } else if (errorMessage === 'ANALYSIS_INVALID_RESPONSE') {
        setAnalysisNotice('The analysis service returned an unreadable timetable result. Retry analysis of the saved document; you do not need to upload it again.');
      } else if (errorMessage === 'AI_INVALID_RESPONSE') {
        setAnalysisNotice('The analysis service returned invalid timetable data. The saved document is unchanged; retry analysis later.');
      } else if (errorMessage === 'AI_MODEL_UNAVAILABLE') {
        setAnalysisNotice('The timetable analysis service is not configured. The saved document is unchanged; contact the app administrator.');
      } else if (errorMessage === 'AI_ANALYSIS_FAILED') {
        setAnalysisNotice('The AI timetable analysis request failed. The saved document is unchanged; retry analysis later.');
      } else if (errorMessage === 'AI_PROVIDER_UNAVAILABLE') {
        setAnalysisNotice('The AI service is temporarily unavailable. Your saved document is unchanged; retry analysis later.');
      } else if (errorMessage === 'AI_RATE_LIMITED') {
        setAnalysisNotice('The AI service is temporarily rate-limiting analysis. Your saved document is unchanged; retry later.');
      } else if (errorMessage === 'AI_ANALYSIS_TIMEOUT') {
        setAnalysisNotice('AI timetable analysis timed out. Your saved document is unchanged; retry analysis later.');
      } else if (errorMessage === 'TIMETABLE_DOCUMENT_NOT_FOUND') {
        setAnalysisNotice('The original file exists in Storage, but its saved document record is missing. Re-upload the timetable to create a verified document record before retrying analysis.');
      } else if (errorMessage === 'DOCUMENT_STORAGE_VERIFICATION_FAILED'
        || errorMessage === 'DOCUMENT_METADATA_LOOKUP_FAILED') {
        setAnalysisNotice('The saved timetable could not be verified in Storage. No new upload was created; retry analysis later.');
      } else if (errorMessage === 'TIMETABLE_DOCUMENT_REFERENCE_MISMATCH') {
        setAnalysisNotice('The saved document reference does not match the timetable record. The original was not changed; contact the app administrator.');
      } else {
        setAnalysisNotice('Timetable analysis failed. Please try again.');
      }
      if (details.requestId) {
        setAnalysisNotice(current => current + ' Reference: ' + details.requestId?.slice(0,8) + '.');
      }
      setShowExtractionHelp(true);
      if (user?.id && documentCanBeMarkedExtractionFailed) {
        void refreshUploadedTimetables();
      }
    } finally {
      analysisLock.current = false;
      setIsAnalyzing(false);
    }
  };

  const handleReviewChange = (rowId: string, field: keyof ExtractedExamRow, value: string) => {
    setAnalysisNotice('');
    setReviewRows((current) => current.map((row) => {
      if (row.id !== rowId) return row;
      const updated = { ...row, [field]: value };
      const confidenceField: Record<string, string> = {
        subject: 'subject',
        date: 'date',
      };
      const confidenceKey = confidenceField[field];
      if (confidenceKey) updated.confidence = { ...row.confidence, [confidenceKey]: 1 };
      updated.validationIssues = [
        ...(!isVisibleExamSubject(updated.subject) ? ['missing_subject'] : []),
        ...(!normalizeDateValue(updated.date) ? ['missing_or_invalid_exam_date'] : []),
      ];
      return updated;
    }));
  };


  const [reviewedDates,setReviewedDates]=useState('');
  const reviewKey=JSON.stringify([todayKey,pendingDocumentId,reviewRows.map(r=>[r.id,r.date])]);
  const [dismissedExpiry,setDismissedExpiry]=useState('');
  const reviewPeriod=examPeriod(reviewRows,todayKey);
  const blockedReview=!!reviewPeriod && reviewPeriod.status!=='open';
  const needsReview=!manual || reviewRows.some(r=>Number(r.date.slice(0,4))>Number(todayKey.slice(0,4))+1);
  const confirming = useRef(false);
  const [restoreNeeded,setRestoreNeeded] = useState(false);
  const handleConfirmTimetable = async () => {
    if (confirming.current || isAnalyzing) return;
    const localDay=getDateKey();
    if(localDay!==todayKey || blockedReview || (needsReview && reviewedDates!==reviewKey)){
      setPlannerClockNow(new Date());setAnalysisNotice('Review the examination dates and years before confirming.');return;
    }
    if (manual) {
      const problem = manualError(reviewRows,getDateKey());
      if (problem) { setAnalysisNotice(problem); return; }
    }
    const validRows = reviewRows.filter((row) => isVisibleExamSubject(row.subject) && normalizeDateValue(row.date));
    if (validRows.length === 0 || reviewRows.some((row) => (!isVisibleExamSubject(row.subject) || !normalizeDateValue(row.date)))) {
      setAnalysisNotice('Correct or confirm the subject and exam date in every highlighted row, or remove that row.');
      return;
    }
    if(examPeriod(validRows,localDay)?.status!=='open')return;
    if (validRows.some(row=>!row.difficulty || !row.preparationLevel)) {
      setAnalysisNotice('Select a difficulty level and preparation level for every upcoming subject before confirming.');
      return;
    }
    if (!validRows.length) {
      setAnalysisNotice('No valid exam rows are ready to save.');
      return;
    }
    if (!planSemester) { const msg = 'Select the semester for this exam plan.'; setSemesterError(msg); setAnalysisNotice(msg); return; }
    if (!user?.id) { setAnalysisNotice('Please sign in again before saving your timetable.'); return; }

    const reviewedUniqueRows: ExtractedExamRow[] = [];
    const reviewedKeys = new Set<string>();
    validRows.forEach((row) => {
      const identity = timetableRowIdentity({
        subject: row.subject,
        date: normalizeDateValue(row.date),
        semester: planSemester,
      });
      if (!reviewedKeys.has(identity)) {
        reviewedKeys.add(identity);
        reviewedUniqueRows.push(row);
      }
    });

    const columns = 'id, user_id, subject, subject_code, exam_date, exam_time, venue, semester, exam_type, timetable_id, syllabus_topics, selected_topics, topic_progress, difficulty, preparation_level, study_plan, created_at';
    let targetId = pendingDocumentId || crypto.randomUUID();
    let uploadedStorageReference: { bucket: string; path: string } | null = pendingStorageReference;
    let finalRows: PersistedExamRow[] = [];
    let saveOperation = 'verify_uploaded_document_before_confirmation';
    confirming.current = true;
    setIsAnalyzing(true);
    setAnalysisNotice('');
    setRestoreNeeded(false);
    try {
      if (manual && !uploadedStorageReference) {
        const source = await manualDocument(reviewedUniqueRows,targetId);
        const saved = await ensureTimetableDocumentSaved(source,user.id,targetId,planSemester);
        targetId = saved.documentId;
        setPendingDocumentId(targetId);
        setPendingStorageReference({bucket:saved.bucket,path:saved.path});
      } else if (!pendingDocumentId) {
        throw new Error('DOCUMENT_CHANGED');
      }
      const verified = await verifyOriginal(supabase,user.id,targetId,pendingFile);
      uploadedStorageReference = {bucket:verified.bucket,path:verified.path};
      setPendingStorageReference(uploadedStorageReference);

      if(examPeriod(reviewedUniqueRows,getDateKey())?.status!=='open'){
        setPlannerClockNow(new Date());return;
      }
      saveOperation = 'confirm_exam_timetable_owned_rpc';
      const reviewedPayload = reviewedUniqueRows.map((row) => ({
        subject: normalizeExamSubjectName(row.subject),
        exam_date: normalizeDateValue(row.date),
        difficulty:row.difficulty,preparation_level:row.preparationLevel,
        subject_code: row.subjectCode?.trim() || null,
        exam_time: row.examTime || null,
        venue: row.venue.trim() || null,
      }));
      const { data: saveData, error: saveError } = await supabase.rpc('confirm_exam_timetable_owned', {
        p_timetable_id: targetId,
        p_semester: planSemester,
        p_reviewed_rows: reviewedPayload,
        p_source_file_name: verified.name,
        p_source_file_bucket: uploadedStorageReference?.bucket || null,
        p_source_file_path: uploadedStorageReference?.path || null,
      });
      if (saveError) throw saveError;
      const saveResult = (Array.isArray(saveData) ? saveData[0] : saveData) as {
        saved_ids?: string[];
        inserted_count?: number;
        updated_count?: number;
      } | null;
      const savedIds = saveResult?.saved_ids || [];
      if (savedIds.length !== reviewedUniqueRows.length || new Set(savedIds).size !== savedIds.length) {
        throw new Error(`Timetable confirmation saved ${savedIds.length} unique row IDs; ${reviewedUniqueRows.length} reviewed rows were expected.`);
      }

      // The confirmation RPC sanitizes timing fields. Keep them in document metadata only.
      if (reviewedPayload.some(row => row.exam_time)) {
        await updateTimetableDocument(user.id, targetId, { extracted_rows: reviewedPayload });
      }
      saveOperation = 'save_subject_study_preferences';
      if(examPeriod(reviewedUniqueRows,getDateKey())?.status!=='open'){
        setPlannerClockNow(new Date());return;
      }
      const upcomingPreferences=reviewedUniqueRows.map((row,index)=>({
        id: savedIds[index],
        difficulty: row.difficulty as Exclude<ExamDifficulty, 'Hard'>,
        preparationLevel: row.preparationLevel as PreparationLevel,
      }));
      if(upcomingPreferences.length)await saveConfirmedExamSubjectPreferences(user.id,targetId,upcomingPreferences);

      saveOperation = 'confirmed_timetable_readback';
      const { data: savedRows, error: readbackError } = await supabase.from('exam_timetable_exams')
        .select(columns).eq('user_id', user.id).eq('timetable_id', targetId).in('id', savedIds)
        .order('exam_date', { ascending: true });
      if (readbackError) throw readbackError;
      if (!savedRows || savedRows.length !== savedIds.length) {
        throw new Error(`Timetable read-back returned ${savedRows?.length || 0} of ${savedIds.length} saved examination records.`);
      }
      finalRows = savedRows as unknown as PersistedExamRow[];
      const savedByIdentity = new Map(finalRows.map((row) => [timetableRowIdentity({
        subject: row.subject,
        date: row.exam_date,
        semester: row.semester,
      }), row]));
      const mismatches = reviewedUniqueRows.flatMap((row) => {
        const identity = timetableRowIdentity({
          subject: row.subject,
          date: normalizeDateValue(row.date),
          semester: planSemester,
        });
        const saved = savedByIdentity.get(identity);
        if (!saved) return [{ subject: row.subject, field: 'missing_saved_record' }];
        const fields: string[] = [];
        if (saved.user_id !== user.id) fields.push('user_id');
        if (saved.timetable_id !== targetId) fields.push('timetable_id');
        if (normalizeExamSubjectName(saved.subject) !== normalizeExamSubjectName(row.subject)) fields.push('subject');
        if (normalizeDateValue(saved.exam_date) !== normalizeDateValue(row.date)) fields.push('exam_date');
        if (saved.difficulty !== row.difficulty) fields.push('difficulty');
        if (saved.preparation_level !== row.preparationLevel) fields.push('preparation_level');
        if (saved.semester !== planSemester) fields.push('semester');
        return fields.length ? [{ subject: row.subject, field: fields.join(',') }] : [];
      });
      if (mismatches.length) {
        throw new Error(`Timetable read-back did not match ${mismatches.length} reviewed examination row(s).`);
      }
      saveOperation = 'uploaded_document_metadata_verification';
      const { data: savedDocument, error: documentError } = await supabase.from('exam_timetable_documents')
        .select('id, user_id, original_filename, content_type, storage_bucket, storage_path, confirmation_status, uploaded_at')
        .eq('id', targetId).eq('user_id', user.id).is('deletion_requested_at',null).is('storage_delete_completed_at',null).maybeSingle();
      if (documentError) throw documentError;
      if (!savedDocument
        || savedDocument.id !== targetId
        || savedDocument.user_id !== user.id
        || savedDocument.confirmation_status !== 'confirmed'
        || (uploadedStorageReference && (savedDocument.storage_bucket !== uploadedStorageReference.bucket
          || savedDocument.storage_path !== uploadedStorageReference.path))) {
        throw new Error('Timetable document metadata did not match the authenticated owner or saved file reference.');
      }
      setLoadedUpload({id: targetId, timestamp: savedDocument.uploaded_at});
      const verifiedStorageReference = uploadedStorageReference || (savedDocument.storage_bucket && savedDocument.storage_path
        ? { bucket: savedDocument.storage_bucket, path: savedDocument.storage_path }
        : null);
      if (!verifiedStorageReference || !await storageObjectExists(verifiedStorageReference.bucket, user.id, verifiedStorageReference.path)) {
        throw Object.assign(new Error('The confirmed timetable document reference is not present in private Storage.'), {
          operation: 'verify_timetable_storage_object',
          code: 'STORAGE_OBJECT_MISSING',
          verificationState: 'missing',
          bucket: verifiedStorageReference?.bucket,
          storagePath: verifiedStorageReference?.path,
        });
      }
    } catch (error) {
      const databaseError = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
      const code = databaseError.code || databaseError.message || '';
      console.error('[exam-timetable] Confirmation failed', {operation:saveOperation,code:databaseError.code,status:databaseError.status});
      const recoverable = ['STORAGE_CONTENT_MISMATCH','STORAGE_OBJECT_MISSING','ORIGINAL_HASH_REQUIRED','WRONG_ORIGINAL'].includes(code);
      setRestoreNeeded(recoverable);
      if (code === 'DOCUMENT_DELETE_IN_PROGRESS' || code === '55000') setAnalysisNotice('Deletion has started. Finish cleanup in Uploaded Timetables.');
      else if (code === 'STORAGE_OWNER_MISMATCH' || code === '42501' || [401,403].includes(Number(databaseError.status)))
        setAnalysisNotice('Cannot verify document ownership. Sign in with the account that uploaded this timetable.');
      else if (code === 'STORAGE_PATH_INVALID' || code === 'STORAGE_METADATA_MISMATCH') setAnalysisNotice('The saved file location is invalid. Contact support before retrying.');
      else if (recoverable) setAnalysisNotice(code === 'STORAGE_OBJECT_MISSING'
        ? 'The original file is missing. Select the original upload below to restore it.'
        : 'The original file could not be matched to its fingerprint. Select the original upload below.');
      else if (saveOperation === 'verify_uploaded_document_before_confirmation')
        setAnalysisNotice('Original file verification is temporarily unavailable. Check your connection and retry confirmation. Your review is retained.');
      else setAnalysisNotice('Examination confirmation could not be verified. Your review is retained. Retry confirmation.');
      return;
    } finally { confirming.current = false; setIsAnalyzing(false); }

    const confirmed = deduplicateExamRecords(finalRows.map(mapPersistedExam));
    const confirmedSubjectGroups = groupExamsBySubject(confirmed);
    const firstConfirmedSubject = confirmedSubjectGroups.find((group) => getDaysRemaining(group.exam.date) >= 0)
      || confirmedSubjectGroups[0];
    const confirmedTasksById = new Map<string, StudyTask>(confirmed.flatMap((exam) => exam.savedStudyPlan || [])
      .map((task): [string, StudyTask] => [task.id, task]));
    setActiveTimetableId(targetId);
    setSelectedDocumentId(targetId);
    setExams(confirmed);
    setStudyPlan(keepCurrentAndHistoricalTasks([...confirmedTasksById.values()], confirmed));
    setSelectedSubjectKey(firstConfirmedSubject?.key || '');
    setOpenSubjectSchedules(new Set(firstConfirmedSubject ? [firstConfirmedSubject.key] : []));
    setShowReviewPanel(false); setReviewRows([]); setShowPreferences(examPeriod(confirmed,getDateKey())?.status==='open');
    setAnalysisNotice('');
    setPlannerNotice('');
    setPlannerFailure(null);
    setManual(false);
    setView('study-plan');
    setPendingFile(null);
    setPendingStorageReference(null);
    setPendingDocumentId(null);
    await refreshUploadedTimetables();
  };

  const resumeReview = async (card:UploadedTimetableCard) => {
    if (!user?.id || !card.timetableId) return;
    setIsAnalyzing(true);
    try {
      const {data,error}=await supabase.from('exam_timetable_documents')
        .select('id,semester,extracted_rows,storage_bucket,storage_path')
        .eq('id',card.timetableId).eq('user_id',user.id).eq('confirmation_status','pending')
        .eq('extraction_status','extracted').is('deletion_requested_at',null).is('storage_delete_completed_at',null).maybeSingle();
      if (error || !data || !Array.isArray(data.extracted_rows) || !data.extracted_rows.length) {
        setUploadedTimetableError('No pending review is available. Refresh Uploaded Timetables.');
        return;
      }
      setPendingFile(null);
      setPendingDocumentId(data.id);
      setPendingStorageReference({bucket:data.storage_bucket,path:data.storage_path});
      setPlanSemester(data.semester || '');
      setManual(false);
      setRestoreNeeded(false);
      setReviewRows(extractRowsFromAnalysis({exams:data.extracted_rows}));
      setAnalysisNotice('');
      setShowReviewPanel(true);
      setSelectedDocumentId(null);
      setView('planner');
    } catch { setUploadedTimetableError('Could not load the saved review. Check your connection and retry.'); }
    finally { setIsAnalyzing(false); }
  };

  const handleRetrySavedTimetableAnalysis = async (timetable: UploadedTimetableCard) => {
    if (!user?.id || !timetable.filePath) return;
    const documentId = timetable.timetableId || timetable.id;
    const bucket = timetable.fileBucket || 'exam-timetables';
    try {
      if (!timetable.filePath.startsWith(`${user.id}/`)) throw new Error('DOCUMENT_OWNER_MISMATCH');
      if (!await storageObjectExists(bucket, user.id, timetable.filePath)) {
        throw Object.assign(new Error('The saved document path does not exist in Storage.'), {
          operation: 'verify_saved_timetable_for_analysis_retry',
          code: 'STORAGE_OBJECT_MISSING',
          bucket,
          storagePath: timetable.filePath,
          documentId,
        });
      }
      const { data: storedFile, error: downloadError } = await supabase.storage.from(bucket).download(timetable.filePath);
      if (downloadError) throw Object.assign(downloadError, {
        operation: 'download_document_for_analysis_retry',
        bucket,
        storagePath: timetable.filePath,
        documentId,
      });
      if (!storedFile) throw Object.assign(new Error('Storage returned no file data for the saved timetable.'), {
        operation: 'download_document_for_analysis_retry',
        code: 'STORAGE_DOWNLOAD_EMPTY',
        bucket,
        storagePath: timetable.filePath,
        documentId,
      });
      const detectedType = identifyTimetableDocument(new File([], timetable.fileName));
      if (!detectedType) throw new Error('UNSUPPORTED_FILE');
      const retryFile = new File([storedFile], timetable.fileName, { type: storedFile.type || detectedType.contentType });
      const storageReference = { bucket, path: timetable.filePath };
      setPendingFile(retryFile);
      setPendingDocumentId(documentId);
      setPendingStorageReference(storageReference);
      setPlanSemester(timetable.semester);
      await analyzeTimetable(retryFile, documentId, true, storageReference, true);
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError & {
        operation?: string;
        bucket?: string;
        storagePath?: string;
      } : {};
      console.error('[exam-timetable] Saved timetable analysis retry failed', {
        operation: details.operation || 'download_document_for_analysis_retry',
        documentId,
        bucket: details.bucket || bucket,
        storagePath: details.storagePath || timetable.filePath,
        code: details.code,
        message: details.message || String(error),
        status: details.status || details.statusCode,
        details: details.details,
        hint: details.hint,
        error,
      });
      setAnalysisNotice(details.code === 'STORAGE_OBJECT_MISSING' || isMissingStorageObjectError(error)
        ? 'The saved document is missing from private Storage. The existing timetable record was not changed.'
        : details.code === 'DOCUMENT_OWNER_MISMATCH'
          ? 'The saved document could not be verified for this account. Please sign in again and retry.'
          : 'The saved document could not be retrieved for analysis. Retry analysis again later; no new upload was created.');
    }
  };

  const handleSelectUploadedTimetable = async (timetable: UploadedTimetableCard) => {
    if (!user?.id) return;
    setIsAnalyzing(true);
    setUploadedTimetableError('');
    try {
      const columns = 'id, user_id, subject, subject_code, exam_date, exam_time, venue, semester, exam_type, timetable_id, source_file_name, study_plan, difficulty, preparation_level, created_at';
      let request = supabase.from('exam_timetable_exams').select(columns).eq('user_id', user.id);
      if (timetable.timetableId && !timetable.timetableId.startsWith('legacy:')) {
        request = request.eq('timetable_id', timetable.timetableId);
      } else {
        const recordIds = timetable.exams.map((exam) => exam.id).filter((id) => !id.startsWith('extracted:'));
        if (!recordIds.length) {
          setExpandedUploadedTimetableId(timetable.id);
          setAnalysisNotice(timetable.extractionStatus === 'failed'
            ? 'This original timetable is saved, but its examination details were not extracted. Download it from this list to review the source document.'
            : 'This original timetable is saved. Its extracted rows are available in the document card; no examination records have been confirmed yet.');
          return;
        }
        request = request.in('id', recordIds);
      }
      const { data, error } = await request.order('exam_date', { ascending: true });
      if (error) throw error;
      const rows = (data || []) as unknown as PersistedExamRow[];
      if (!rows.length) {
        setExpandedUploadedTimetableId(timetable.id);
        if (timetable.filePath && timetable.confirmationStatus !== 'confirmed') {
          if (timetable.extractionStatus === 'extracted') await resumeReview(timetable);
          else setAnalysisNotice('Use Retry analysis to reprocess this document.');
          return;
        }
        setAnalysisNotice('This original timetable is saved, but it has no confirmed examination records. Its extracted rows remain available in the document card.');
        return;
      }
      const selectedExams = deduplicateExamRecords(rows.map(mapPersistedExam)
        );
      if (!selectedExams.length) {
        setExpandedUploadedTimetableId(timetable.id);
        setShowPreferences(false);
        setAnalysisNotice('No valid examination subjects were found in this saved timetable; no existing records were changed.');
        return;
      }
      const savedTasksById = new Map<string, StudyTask>(rows.flatMap((row) => Array.isArray(row.study_plan) ? row.study_plan : [])
        .map((task): [string, StudyTask] => [task.id, task]));
      const selectedTasks = keepCurrentAndHistoricalTasks([...savedTasksById.values()], selectedExams);
      let normalizedTasks: StudyTask[] | null = null;
      if (timetable.timetableId) {
        try {
          normalizedTasks = await loadExamStudyPlanTasks(user.id, timetable.timetableId);
        } catch (planError) {
          console.warn('[exam-planner] Selected timetable normalized plan unavailable; using its existing saved study_plan values.', planError);
        }
      }
      const merged = new Map(selectedTasks.map(t => [t.id,t]));
      const hasSnapshot = selectedTasks.some(t => t.preparationLevel);
      for (const task of normalizedTasks || []) {
        const previous = merged.get(task.id);
        if (task.unscheduledReason === 'superseded_by_regeneration' || previous?.status === 'completed' || (task.status === 'pending' && (previous?.status === 'missed' || hasSnapshot))) continue;
        merged.set(task.id, {...previous, ...task});
      }
      const selectedPlanTasks = [...merged.values()];
      const firstGroup = groupExamsBySubject(selectedExams).find((group) => getDaysRemaining(group.exam.date) >= 0)
        || groupExamsBySubject(selectedExams)[0];
      setActiveTimetableId(timetable.timetableId);
      if (timetable.timetableId) setLoadedUpload({id:timetable.timetableId, timestamp:timetable.uploadedAt});
      const normalizedSelectedPlan = keepCurrentAndHistoricalTasks(selectedPlanTasks, selectedExams);
      const hasSelectedStudyPlan = normalizedSelectedPlan.some((task) =>
        selectedExams.some((exam) => exam.id === task.examId)
        && (task.status === 'pending' || task.status === 'completed' || task.status === 'missed'));
      setExams(selectedExams.map((exam) => ({
        ...exam,
        savedStudyPlan: normalizedSelectedPlan.filter((task) => task.examId === exam.id),
      })));
      setStudyPlan(normalizedSelectedPlan);
      setSelectedSubjectKey(firstGroup?.key || '');
      setOpenSubjectSchedules(new Set(firstGroup ? [firstGroup.key] : []));
      setShowPreferences(selectedExams.length > 0 && !hasSelectedStudyPlan);
      setExpandedUploadedTimetableId(timetable.id);
      setAnalysisNotice('');
      setPlannerNotice('');
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
      console.error('[exam-timetable] Existing timetable selection failed', {
        timetableId: timetable.timetableId,
        code: details.code,
        message: details.message || String(error),
        details: details.details,
        hint: details.hint,
      });
      setUploadedTimetableError(details.code === 'STORAGE_OBJECT_MISSING' || isMissingStorageObjectError(error)
        ? 'The saved document is missing from private Storage. Re-upload the original timetable to restore it.'
        : "This timetable's saved examination details could not be loaded. Please try again.");
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleDownloadUploadedTimetable = async (timetable: UploadedTimetableCard) => {
    if (!timetable.filePath) return;
    try {
      const bucket = timetable.fileBucket || 'exam-timetables';
      if (!timetable.filePath.startsWith(`${user?.id}/`)) throw new Error('The selected file is outside the authenticated user folder.');
      if (!user?.id || !await storageObjectExists(bucket, user.id, timetable.filePath)) {
        throw Object.assign(new Error('The saved timetable object does not exist in private Storage.'), {
          operation: 'verify_timetable_storage_object',
          code: 'STORAGE_OBJECT_MISSING',
          bucket,
          storagePath: timetable.filePath,
        });
      }
      const { data, error } = await supabase.storage.from(bucket)
        .createSignedUrl(timetable.filePath, 60);
      if (error) throw error;
      if (!data?.signedUrl) throw new Error('A download link was not returned.');
      const anchor = document.createElement('a');
      anchor.href = data.signedUrl;
      anchor.download = timetable.fileName;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
      console.error('[exam-timetable] Private timetable download failed', {
        code: details.code,
        message: details.message || String(error),
        details: details.details,
        hint: details.hint,
      });
      setUploadedTimetableError(details.code === 'STORAGE_OBJECT_MISSING' || isMissingStorageObjectError(error)
        ? 'The original timetable file is missing from private Storage. Re-upload it to restore the saved document.'
        : 'The original timetable file could not be downloaded.');
    }
  };

  const handleDownloadPendingDocument = async () => {
    if (!user?.id || !pendingStorageReference) return;
    try {
      if (!pendingStorageReference.path.startsWith(`${user.id}/`)) throw new Error('The pending file is outside the authenticated user folder.');
      if (!await storageObjectExists(pendingStorageReference.bucket, user.id, pendingStorageReference.path)) {
        throw Object.assign(new Error('The pending timetable object does not exist in private Storage.'), {
          operation: 'verify_pending_timetable_storage_object',
          code: 'STORAGE_OBJECT_MISSING',
          bucket: pendingStorageReference.bucket,
          storagePath: pendingStorageReference.path,
        });
      }
      const { data, error } = await supabase.storage.from(pendingStorageReference.bucket)
        .createSignedUrl(pendingStorageReference.path, 60);
      if (error) throw error;
      if (!data?.signedUrl) throw new Error('Storage did not return a download link.');
      const anchor = window.document.createElement('a');
      anchor.href = data.signedUrl;
      anchor.download = pendingFile?.name || 'timetable-document';
      anchor.rel = 'noopener';
      window.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
      console.error('[exam-timetable] Pending original document download failed', {
        operation: 'download_pending_uploaded_document',
        code: details.code,
        message: details.message || String(error),
        details: details.details,
        hint: details.hint,
        status: details.status,
        error,
      });
      setAnalysisNotice(details.code === 'STORAGE_OBJECT_MISSING' || isMissingStorageObjectError(error)
        ? 'The original file is missing from private Storage. Select the local timetable again to upload a replacement.'
        : 'The original file is stored, but its download could not be opened. Please retry from Uploaded Timetables.');
    }
  };

  const removeTimetableFromPlanner = (timetable: UploadedTimetableCard) => {
    const timetableId = timetable.timetableId && !timetable.timetableId.startsWith('legacy:')
      ? timetable.timetableId
      : null;
    const removedIds = new Set([
      ...timetable.examIds,
      ...exams.filter((exam) => timetableId && exam.timetableId === timetableId).map((exam) => exam.id),
    ]);
    setExams((current) => current.filter((exam) => !removedIds.has(exam.id)));
    setStudyPlan((current) => current.filter((task) => !removedIds.has(task.examId)));
    if (activeTimetableId && timetableId && activeTimetableId === timetableId) setActiveTimetableId(null);
  };

  const handleDeleteTimetable = async () => {
    const timetable = timetablePendingDelete;
    if (!timetable || !user?.id || deletingTimetableRef.current) return;
    deletingTimetableRef.current = true;
    setIsDeletingTimetable(true);
    setTimetableDeleteError('');
    setTimetableDeleteErrorToast('');
    const timetableId = timetable.timetableId && !timetable.timetableId.startsWith('legacy:')
      ? timetable.timetableId
      : null;
    try {
      if (timetableId) cleanupRetry(user.id,timetableId).schedule();
      const result = await requestTimetableDeletion(timetableId, timetable.examIds);
      if (result.complete && timetableId) cleanupRetry(user.id,timetableId).clear();
      if (!result.complete) removeTimetableFromPlanner(timetable);
      setUploadedTimetables((current) => current.filter((item) => item.id !== timetable.id));
      setTimetableCleanupRetryError('');
      if (result.complete) {
        removeTimetableFromPlanner(timetable);
        setPendingTimetableCleanups((current) => current.filter((item) => item.id !== timetable.id));
        setTimetableDeleteToast('Timetable deleted successfully.');
        window.setTimeout(() => setTimetableDeleteToast(''), 3500);
      } else {
        setPendingTimetableCleanups((current) => [
          timetable.deletionRequestedAt
            ? timetable
            : { ...timetable, deletionRequestedAt: new Date().toISOString(), status: 'Cleanup pending' },
          ...current.filter((item) => item.id !== timetable.id),
        ]);
        const pendingMessage = result.message || 'Related data cleanup is still pending.';
        setTimetableCleanupRetryError(`The timetable was removed from Uploaded Timetables. ${pendingMessage}`);
        if (result.message) {
          setTimetableDeleteErrorToast(`Timetable deletion is incomplete: ${result.message}`);
          window.setTimeout(() => setTimetableDeleteErrorToast(''), 6000);
        }
      }
      setTimetablePendingDelete(null);
      await refreshUploadedTimetables();
    } catch (error) {
      const details = error && typeof error === 'object'
        ? error as TimetableDatabaseError & { operation?: string; requestId?: string; serverMessage?: string }
        : {};
      const status = details.status || (error && typeof error === 'object'
        ? (error as { statusCode?: number | string }).statusCode
        : undefined);
      console.error('[exam-timetable] Timetable delete failed', {
        operation: details.operation || 'request_server_timetable_deletion',
        code: details.code,
        status,
        requestId: details.requestId,
        timetableId: timetable.timetableId,
        selectedExamCount: timetable.examIds.length,
        storageDeletionPreviouslyVerified: Boolean(timetable.storageDeleteCompletedAt),
      });
      const requestReference = details.requestId || '';
      const failureMessage = status===401 ? 'Please sign in again.' : 'Check your connection and retry.';
      const referenceText = requestReference ? ` Reference: ${requestReference.slice(0, 8)}.` : '';
      setTimetableDeleteError(`Could not delete this timetable. ${failureMessage}${referenceText}`);
      setTimetableDeleteErrorToast(`Timetable deletion failed. ${failureMessage}${referenceText}`);
      window.setTimeout(() => setTimetableDeleteErrorToast(''), 6000);
      const cards = await refreshUploadedTimetables();
      if (cards?.some((card) => card.id === timetable.id && card.deletionRequestedAt)) {
        removeTimetableFromPlanner(timetable);
        setTimetablePendingDelete(null);
        setTimetableCleanupRetryError('The timetable is hidden while its cleanup is pending. Retry it below.');
      }
    } finally {
      deletingTimetableRef.current = false;
      setIsDeletingTimetable(false);
    }
  };

  const handleRetryTimetableCleanup = async (timetable: UploadedTimetableCard, automatic=false) => {
    if (!user?.id || deletingTimetableRef.current) return;
    deletingTimetableRef.current = true;
    setIsDeletingTimetable(true);
    if (!automatic && timetable.timetableId) cleanupRetry(user.id,timetable.timetableId).schedule();
    setRetryingTimetableCleanupId(timetable.id);
    setTimetableCleanupRetryError('');
    setTimetableDeleteErrorToast('');
    try {
      const result = await requestTimetableDeletion(
        timetable.timetableId,
        timetable.timetableId ? [] : timetable.examIds, true,
      );
      if (result.complete) {
        if (timetable.timetableId) cleanupRetry(user.id,timetable.timetableId).clear();
        removeTimetableFromPlanner(timetable);
        setPendingTimetableCleanups((current) => current.filter((item) => item.id !== timetable.id));
        setTimetableDeleteToast('Timetable and associated data deleted.');
        window.setTimeout(() => setTimetableDeleteToast(''), 3500);
      } else {
        setTimetableCleanupRetryError(result.message || 'Cleanup is still pending. You can retry again.');
        if (result.message) {
          setTimetableDeleteErrorToast(`Timetable deletion is incomplete: ${result.message}`);
          window.setTimeout(() => setTimetableDeleteErrorToast(''), 6000);
        }
      }
      await refreshUploadedTimetables();
    } catch (error) {
      const details = error && typeof error === 'object'
        ? error as TimetableDatabaseError & { operation?: string; requestId?: string }
        : {};
      console.error('[exam-timetable] Timetable cleanup retry failed', {
        operation: details.operation,
        code: details.code,
        status: details.status,
        requestId: details.requestId,
        timetableId: timetable.timetableId,
      });
      setTimetableCleanupRetryError(`Cleanup could not be completed. Retry again later.${details.requestId ? ` Reference: ${details.requestId.slice(0, 8)}.` : ''}`);
      await refreshUploadedTimetables();
    } finally {
      deletingTimetableRef.current = false;
      setIsDeletingTimetable(false);
      setRetryingTimetableCleanupId(null);
    }
  };

  useEffect(()=>{
    if (!user?.id || isDeletingTimetable || !archiveBelongsToCurrentUser) return;
    const next = pendingTimetableCleanups.flatMap(card=>{
      if (!card.timetableId) return [];
      const retry=cleanupRetry(user.id,card.timetableId);
      const item=retry.read();
      return item ? [{card,retry,due:item.due}] : [];
    }).sort((a,b)=>a.due-b.due)[0];
    if (!next) return;
    let active=true;
    const timer=window.setTimeout(()=>void next.retry.run(async()=>{
      if (active) await handleRetryTimetableCleanup(next.card,true);
    }),Math.max(0,next.due-Date.now()));
    return ()=>{active=false;window.clearTimeout(timer);};
  },[user?.id,isDeletingTimetable,archiveBelongsToCurrentUser,pendingTimetableCleanups]);

  const confirmDeleteReviewRow = () => {
    if (!reviewRowPendingDelete) return;
    const targetId = reviewRowPendingDelete.id;
    setReviewRows((current) => current.filter((item) => item.id !== targetId));
    setReviewRowPendingDelete(null);
  };

  const handleDeleteSingleExam = async () => {
    if (!examPendingDelete || !user?.id) return;
    const targetExam = examPendingDelete;
    setIsDeletingExam(true);
    setExamDeleteError('');
    try {
      let rpcSucceeded = false;
      try {
        const { data, error } = await supabase.rpc('delete_single_exam_entry_owned', {
          p_exam_id: targetExam.id,
        });
        if (!error && data) {
          rpcSucceeded = true;
        }
      } catch (rpcErr) {
        console.warn('[exam-timetable] RPC delete_single_exam_entry_owned fallback', rpcErr);
      }

      if (!rpcSucceeded) {
        const { data: deletedRows, error: directErr } = await supabase
          .from('exam_timetable_exams')
          .delete()
          .eq('id', targetExam.id)
          .eq('user_id', user.id)
          .select('id');
        if (directErr) throw directErr;
        if (!deletedRows?.some((row: { id: string }) => row.id === targetExam.id)) {
          throw new Error('The selected examination record was not deleted. Refresh the timetable and retry.');
        }
      }

      const { data: remainingExam, error: verifyDeleteError } = await supabase.from('exam_timetable_exams')
        .select('id').eq('id', targetExam.id).eq('user_id', user.id).maybeSingle();
      if (verifyDeleteError) throw verifyDeleteError;
      if (remainingExam) throw new Error('The selected examination record still exists in Supabase.');

      // Reflect the verified database deletion immediately. If the subsequent
      // document count update fails, the student still sees the actual row state.
      const updatedExams = exams.filter((exam) => exam.id !== targetExam.id);
      setExams(updatedExams);
      setStudyPlan((current) => current.filter((task) => task.examId !== targetExam.id));

      if (targetExam.timetableId) {
        const { count, error: countError } = await supabase
          .from('exam_timetable_exams')
          .select('id', { count: 'exact', head: true })
          .eq('timetable_id', targetExam.timetableId)
          .eq('user_id', user.id);
        if (countError) throw countError;
        const { data: updatedDocument, error: updateDocumentError } = await supabase
          .from('exam_timetable_documents')
          .update({ extracted_subject_count: count ?? 0, updated_at: new Date().toISOString() })
          .eq('id', targetExam.timetableId)
          .eq('user_id', user.id)
          .select('id').maybeSingle();
        if (updateDocumentError) throw updateDocumentError;
        if (!updatedDocument?.id) throw new Error('The exam was deleted, but its timetable document count could not be updated.');
      }

      if (!updatedExams.length) {
        setShowPreferences(false);
        setActiveTimetableId(null);
      }
      setExamPendingDelete(null);
      setTimetableDeleteToast(`Removed "${targetExam.subject}" from examination timetable.`);
      window.setTimeout(() => setTimetableDeleteToast(''), 4000);
      await refreshUploadedTimetables();
    } catch (err: unknown) {
      console.error('[exam-timetable] Failed to delete examination entry:', err);
      const msg = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : 'Failed to delete examination entry.';
      setExamDeleteError(msg);
      void refreshUploadedTimetables();
    } finally {
      setIsDeletingExam(false);
    }
  };

  const handleRetryPlanSynchronization = async () => {
    if (!user?.id || !exams.length) {
      setPlannerNotice('Please sign in again before synchronizing your study plan.');
      return;
    }
    const timetableId = activeTimetableId || exams[0]?.timetableId || '';
    if (!timetableId || exams.some((exam) => exam.timetableId !== timetableId)) {
      setPlannerNotice('The confirmed timetable could not be identified for synchronization.');
      return;
    }
    setIsRetryingPlanSync(true);
    setPlannerNotice('');
    setPlannerFailure(null);
    try {
      await saveExamStudyPlan({ userId: user.id, timetableId, exams, tasks: studyPlan, touchGeneratedAt: false });
      setPlannerFailure(null);
      setPlannerNotice('');
    } catch (error) {
      const caught = error && typeof error === 'object'
        ? error as TimetableDatabaseError & { cause?: TimetableDatabaseError; plannerOperation?: string }
        : {};
      const details = caught.cause || caught;
      console.error('[exam-planner] Study-plan synchronization retry failed', {
        operation: caught.plannerOperation || 'normalized_study_plan_persistence',
        code: details.code,
        message: details.message || String(error),
        details: details.details,
        hint: details.hint,
        error,
      });
      setPlannerFailure({
        operation: caught.plannerOperation || 'normalized_study_plan_persistence',
        code: details.code,
        message: details.message || String(error),
        retryAction: 'sync',
      });
      setPlannerNotice('Study-plan tasks could not be saved. Please retry.');
    } finally {
      setIsRetryingPlanSync(false);
    }
  };

  const triageItems = plannerSubjectGroups.map(({exam}) => ({...exam, examDate: exam.date}));
  const handleDownloadStudyPlan = async () => {
    setStudyPlanDownloadError('');
    if (!plannerWindow || (plannerWindow.emergency ? !plannerWindow.remaining : !studyPlanOverviewRows.length)) {
      setStudyPlanDownloadError('There are no scheduled study dates to download.');
      return;
    }
    setIsDownloadingStudyPlan(true);
    try {
      const blob = await createStudyPlanPdfBlob({
        triage: plannerWindow.emergency ? allocateTriageDays(triageItems, plannerWindow.remaining, plannerWindow.firstOpenDate) : undefined,
        window: {...plannerWindow,start:plannerWindow.firstOpenDate,days:plannerWindow.remaining}, student: profile?.name || user?.user_metadata?.full_name || '', rows: studyPlanOverviewRows, summary: allocationSummary,
      });
      if (blob.type !== 'application/pdf' || blob.size < 100) {
        throw new Error('The generated PDF was empty or invalid.');
      }
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = studyPlanFilename(plannerWindow.firstOpenDate);
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      console.error('[exam-planner] Study-plan PDF download failed', error);
      setStudyPlanDownloadError(error instanceof Error
        ? `The PDF could not be created: ${error.message}`
        : 'The PDF could not be created. Please try again.');
    } finally {
      setIsDownloadingStudyPlan(false);
    }
  };

  const handleGeneratePlanner = async () => {
    if(examPeriod(exams,getDateKey())?.status!=='open'){setPlannerClockNow(new Date());return;}
    if (savingOutcome || generating.current || isGeneratingPlanner || isSavingStudyPreference) return;
    generating.current = true;
    setStudyPlanDownloadError('');
    try { await generateFromSavedTimetable(); }
    finally { generating.current = false; }
  };

  const generateFromSavedTimetable = async () => {
    setPlannerNotice('');
    setPlannerFailure(null);
    if (isAnalyzing || showReviewPanel) {
      setPlannerNotice(showReviewPanel
        ? 'Confirm the newly uploaded timetable before generating its study plan.'
        : 'Wait for timetable processing to finish before generating a study plan.');
      return;
    }
    if (import.meta.env.DEV) {
      console.debug('[exam-planner] Generate action invoked', {
        authenticatedUserPresent: Boolean(user?.id),
        loadedExamCount: exams.length,
        upcomingExamCount: plannerUpcomingExams.length,
        uniqueUpcomingSubjectCount: rhythmSubjectGroups.length,
      });
    }
    if (!user?.id) { setPlannerNotice('Please sign in again before saving this study plan.'); return; }
    if (isGeneratingPlanner || isSavingStudyPreference) return;
    generationRunIdRef.current += 1;
    const generationId = createStudyPlanTraceId();
    const generationStartedAt = Date.now();
    console.info('[study-plan-generation]', { generationId, stage: 'LOCAL_GENERATION', requestStartedAt: new Date(generationStartedAt).toISOString() });
    setIsGeneratingPlanner(true);
    const generationAbortController = new AbortController();
    generationAbortControllerRef.current = generationAbortController;
    setIsSavingGeneratedPlan(false);
    let renderVerificationPending = false;

    setPlannerNotice('Preparing your study timetable from saved preferences.');
    const confirmedExamIds = exams.map((exam) => exam.id);
    let inputs: Awaited<ReturnType<typeof readPlannerInputs>>;
    try {
      if (!documentId) throw new Error('Missing timetable identifier.');
      inputs = await readPlannerInputs(user.id, documentId);
    } catch (error) {
      const details = error && typeof error === 'object' ? error as TimetableDatabaseError : {};
      setPlannerFailure({
        operation: 'retrieve_latest_subject_preferences',
        code: details.code,
        message: details.message || String(error),
      });
      setPlannerNotice('Could not verify saved subjects, dates and progress. Reopen the timetable and retry.');
      setIsGeneratingPlanner(false);
      return;
    }
    const generationTodayKey = getDateKey();
    const plannerWindow = getPlannerWindow(inputs.uploadDate, inputs.exams, generationTodayKey);
    if (!plannerWindow) {
      setPlannerNotice('Reopen the timetable to verify its dates.');
      setIsGeneratingPlanner(false);
      return;
    }
    if(!plannerWindow.remaining){
      setExams(inputs.exams);
      setStudyPlan(inputs.progress);
      setShowPreferences(false);
      setPlannerNotice('');
      setIsGeneratingPlanner(false);
      return;
    }
    const firstStudyDateKey = plannerWindow.firstOpenDate;
    const savedExams = inputs.exams;
    const savedIds = new Set(savedExams.map(e => e.id));
    if (savedIds.size !== confirmedExamIds.length || confirmedExamIds.some(id => !savedIds.has(id))
      || savedExams.some(e => !e.completed && e.date>generationTodayKey && (!e.difficulty || !e.preparationLevel))) {
      setPlannerNotice('The saved subjects or preferences changed. Reopen the timetable to verify them.');
      setIsGeneratingPlanner(false);
      return;
    }
    if (generationAbortController.signal.aborted) {
      setIsGeneratingPlanner(false);
      return;
    }
    setLoadedUpload({id: documentId, timestamp: inputs.uploadDate});
    if (plannerWindow.emergency || !plannerWindow.remaining) {
      setExams(savedExams);
      setStudyPlan(inputs.progress);
      setShowPreferences(false);
      setPlannerNotice('Timetable refreshed using saved preferences.');
      setIsGeneratingPlanner(false);
      setView('study-plan');
      return;
    }
    const futureExams=savedExams.filter(e=>!e.completed);
    const savedSubjectGroups = groupExamsBySubject(futureExams);
    const savedLastPairableStudyDate = getPlannerLastPairedStudyDateKey(savedExams);
    const savedExamById = new Map(savedExams.map((exam) => [exam.id, exam]));
    const limitedPreparationSubjects = [...new Set(savedExams
      .filter((exam) => !exam.completed && exam.date > generationTodayKey)
      .filter(() => plannerWindow.end < firstStudyDateKey)
      .map((exam) => exam.subject))];
    let generatedPlan: StudyTask[];
    try {
      generatedPlan = generateSavedPlanner(inputs, generationTodayKey).tasks;
      if (!generatedPlan.length) throw new Error('No regular study days remain.');
      if (generationAbortController.signal.aborted) throw new DOMException('Study-plan generation was cancelled.', 'AbortError');
      setPlannerNotice('The locally generated timetable passed validation and is being saved.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Study-plan generation failed.';
      console.error('[exam-planner] Deterministic study-plan generation failed validation.', error);
      setPlannerNotice(`${message} Your existing saved timetable and study progress have not been changed.`);
      setIsGeneratingPlanner(false);
      return;
    }

    const invalidGeneratedSessions = findInvalidScheduledStudySessions(
      generatedPlan,
      savedExams,
      firstStudyDateKey,
    );
    if (invalidGeneratedSessions.length) {
      console.error('[exam-planner] Generated sessions failed validation.', {
        invalidCount: invalidGeneratedSessions.length,
        firstStudyDate: firstStudyDateKey,
        lastPairableStudyDate: savedLastPairableStudyDate,
        sample: invalidGeneratedSessions.slice(0, 5),
      });
      setPlannerNotice('The generated schedule contains a session outside its common preparation window. No invalid sessions were saved; please regenerate the plan.');
      setIsGeneratingPlanner(false);
      return;
    }
    const generatedIds = new Set(generatedPlan
      .filter((task) => {
        return task.status !== 'missed'
          && task.scheduled !== false
          && task.date >= generationTodayKey
          && !!plannerWindow.end
          && task.date <= plannerWindow.end!;
      })
      .map((task) => task.examId));
    const schedulableSubjectGroups = savedSubjectGroups.filter(({ records }) => records.some((record) => {
      return !record.completed && record.date > generationTodayKey
        && plannerWindow.end >= firstStudyDateKey
        ;
    }));
    if (!schedulableSubjectGroups.length) {
      setPlannerNotice('The study-planning window has passed for these examinations. No past or invalid tasks were generated.');
      setIsGeneratingPlanner(false);
      return;
    }
    const schedulableDifficultyGroups = schedulableSubjectGroups.filter(({ exam }) =>
      exam.difficulty === 'Difficult' || exam.difficulty === 'Hard'
      || exam.difficulty === 'Medium' || exam.difficulty === 'Easy');
    const subjectsLimitedByDailyCapacity = schedulableDifficultyGroups
      .filter(({ records }) => !records.some((record) => generatedIds.has(record.id)))
      .map(({ exam }) => exam.subject);

    if (import.meta.env.DEV) {
      console.debug('[exam-planner] Sessions generated and validated', {
        confirmedExamCount: plannerUpcomingExams.length,
        uniqueSubjectCount: savedSubjectGroups.length,
        generatedSessionCount: generatedPlan.length,
        scheduledSessionCount: generatedPlan.filter((task) => task.status === 'pending' && task.scheduled !== false).length,
      });
    }

    // Leave historical exam records untouched when writing a new schedule.
    const planByExam = new Map<string, StudyTask[]>(savedExams.map((exam) => [exam.id, []]));
    generatedPlan.forEach((task) => planByExam.set(task.examId, [...(planByExam.get(task.examId) || []), task]));
    let operation = 'study_plan_update_returning';
    try {
      generationAbortControllerRef.current = null;
      setIsSavingGeneratedPlan(true);
      console.info('[study-plan-generation]', { generationId, stage: 'SUPABASE_SAVE', savingAttempted: true, taskCount: generatedPlan.length });
      if(examPeriod(savedExams,getDateKey())?.status!=='open')throw Error('The examination period has started.');
      const updates = await Promise.all(futureExams.map((exam) => supabase.from('exam_timetable_exams')
        .update({ study_plan: planByExam.get(exam.id) || [] })
        .eq('id', exam.id).eq('user_id', user.id)
        .select('id, study_plan')));
      const failedWriteIndex = updates.findIndex(({ data, error }, index) => error
        || data?.length !== 1
        || !Array.isArray(data?.[0]?.study_plan)
        || data?.[0]?.study_plan.length !== (planByExam.get(futureExams[index].id) || []).length);
      if (failedWriteIndex >= 0) {
        const failed = updates[failedWriteIndex];
        if (failed.error) throw Object.assign(new Error(failed.error.message), { cause: failed.error, plannerOperation: operation });
        throw new Error(`Study-plan update returned ${failed.data?.length || 0} rows for exam ${savedExams[failedWriteIndex].id}.`);
      }
      if (import.meta.env.DEV) console.debug('[exam-planner] Study-plan update returned rows', { updatedExamCount: updates.length });

      operation = 'study_plan_readback';
      const examIds = futureExams.map((exam) => exam.id);
      const { data: rows, error: readError } = await supabase.from('exam_timetable_exams')
        .select('id, subject, exam_date, study_plan, difficulty, preparation_level')
        .eq('user_id', user.id)
        .in('id', examIds);
      if (readError) throw readError;
      if ((rows || []).length !== examIds.length) {
        throw new Error(`Study plan verification returned ${rows?.length || 0} of ${examIds.length} examination records.`);
      }
      if (import.meta.env.DEV) {
        console.debug('[exam-planner] Study-plan read-back returned rows', {
          retrievedExamCount: rows?.length || 0,
          retrievedSessionCount: (rows || []).reduce((count, row) => count + (Array.isArray(row.study_plan) ? row.study_plan.length : 0), 0),
        });
      }

      operation = 'study_plan_record_verification';
      const storedById = new Map((rows || []).map((row) => [row.id, row.study_plan]));
      const verifiedRowsById = new Map((rows || []).map((row) => [row.id, row]));
      const storedPlan: StudyTask[] = [];
      for (const exam of futureExams) {
        const row = verifiedRowsById.get(exam.id);
        if (savedDifficulty(row?.difficulty) !== exam.difficulty || savedPreparation(row?.preparation_level) !== exam.preparationLevel || row?.exam_date !== exam.date) {
          throw new Error('The timetable changed while saving. Reload and regenerate the plan.');
        }
        const storedTasks = storedById.get(exam.id);
        if (!Array.isArray(storedTasks)) {
          throw new Error(`Study schedule verification returned no plan for exam record ${exam.id}.`);
        }
        const expectedTasks = planByExam.get(exam.id) || [];
        if (storedTasks.length !== expectedTasks.length) {
          throw new Error(`Study plan verification returned ${storedTasks.length} of ${expectedTasks.length} sessions for ${exam.subject}.`);
        }
        storedPlan.push(...(storedTasks as StudyTask[]));
      }
      const storedTasksById = new Map(storedPlan.map((task) => [task.id, task]));
      // Build the examination lookup before any cutoff or coverage validation
      // reads it. These IDs come from the confirmed records returned by the
      // authenticated Supabase read above.
      const examByRecordId = savedExamById;
      const sessionFields: Array<keyof StudyTask> = ['examId', 'subject', 'topic', 'description', 'date', 'priority', 'status', 'type', 'scheduled', 'difficulty', 'preparationLevel', 'durationMinutes', 'startTime', 'endTime', 'completedAt', 'actualDurationMinutes'];
      const savedExamIds = new Set(futureExams.map((exam) => exam.id));
      // The scheduler preserves completed/missed history from
      // older timetables. Those tasks belong to older exam rows and are not part
      // of this write/read-back batch, so compare only sessions attached to rows
      // that were actually updated here.
      const generatedSavedTasks = generatedPlan.filter((task) => savedExamIds.has(task.examId));
      const generatedUniqueIds = new Set(generatedSavedTasks.map((task) => task.id));
      const retrievedSavedTasks = storedPlan.filter((task) => savedExamIds.has(task.examId));
      const retrievedUniqueIds = new Set(retrievedSavedTasks.map((task) => task.id));
      const missingSessions = generatedSavedTasks.filter((task) => !storedTasksById.has(task.id));
      const mismatchedSessions = generatedSavedTasks.flatMap((task) => {
        const storedTask = storedTasksById.get(task.id);
        if (!storedTask) return [];
        const mismatchedFields = sessionFields.filter((field) => storedTask[field] !== task[field]);
        return mismatchedFields.length ? [{
          id: task.id,
          examId: task.examId,
          fields: mismatchedFields,
          expected: Object.fromEntries(mismatchedFields.map((field) => [field, task[field]])),
          retrieved: Object.fromEntries(mismatchedFields.map((field) => [field, storedTask[field]])),
        }] : [];
      });
      const duplicateGeneratedIds = generatedSavedTasks.length - generatedUniqueIds.size;
      const duplicateRetrievedIds = retrievedSavedTasks.length - retrievedUniqueIds.size;
      if (generatedSavedTasks.length !== retrievedSavedTasks.length
        || generatedUniqueIds.size !== generatedSavedTasks.length
        || retrievedUniqueIds.size !== retrievedSavedTasks.length
        || missingSessions.length
        || mismatchedSessions.length
        || duplicateGeneratedIds
        || duplicateRetrievedIds) {
        console.error('[exam-planner] Generated and retrieved session comparison failed', {
          generatedSessionCount: generatedSavedTasks.length,
          generatedUniqueSessionCount: generatedUniqueIds.size,
          retrievedSessionCount: retrievedSavedTasks.length,
          retrievedUniqueSessionCount: retrievedUniqueIds.size,
          missingSessionIds: missingSessions.slice(0, 10).map((task) => task.id),
          mismatchedSessions: mismatchedSessions.slice(0, 10),
          duplicateGeneratedIds,
          duplicateRetrievedIds,
        });
        throw new Error(`Session verification mismatch: generated ${generatedSavedTasks.length} (${generatedUniqueIds.size} unique), retrieved ${retrievedSavedTasks.length} (${retrievedUniqueIds.size} unique).`);
      }
      // The per-exam JSONB remains for compatibility; the authenticated plan and
      // task rows are persisted and verified in the normalized study-plan tables.
      const generatedTasksByExamId = new Map<string, StudyTask[]>();
      generatedSavedTasks.forEach((task) => generatedTasksByExamId.set(
        task.examId,
        [...(generatedTasksByExamId.get(task.examId) || []), task],
      ));
      const retrievedTasksByExamId = new Map<string, StudyTask[]>();
      storedPlan.forEach((task) => retrievedTasksByExamId.set(
        task.examId,
        [...(retrievedTasksByExamId.get(task.examId) || []), task],
      ));
      const upcomingCoverage = savedSubjectGroups.map(({ key, exam: subjectExam, records }) => {
        const upcomingRecords = records.filter((record) => savedExamIds.has(record.id)
          && !record.completed && record.date > generationTodayKey);
        const recordIds = new Set(upcomingRecords.map((record) => record.id));
        const expected = [...recordIds].flatMap((id) => generatedTasksByExamId.get(id) || []);
        const retrieved = [...recordIds].flatMap((id) => retrievedTasksByExamId.get(id) || []);
        const pending = retrieved.filter((task) => task.status === 'pending');
        const subjectHasStudyWindow = upcomingRecords.some((record) => {
          const subjectLastDate = plannerWindow?.end;
          return !!subjectLastDate && subjectLastDate >= firstStudyDateKey
            ;
        });
        const scheduledTodayOrLater = pending.filter((task) => task.scheduled !== false
          && task.date >= generationTodayKey
          && !!examByRecordId.get(task.examId)
          && task.date <= (plannerWindow.end || '')
          && task.date < examByRecordId.get(task.examId)!.date);
        const lastPermittedStudyDate = plannerWindow.end;
        return {
          subjectKey: key,
          subjectId: subjectExam.id,
          subject: subjectExam.subject,
          examDate: subjectExam.date,
          lastPermittedStudyDate,
          studyWindowAvailable: subjectHasStudyWindow,
          examRecords: upcomingRecords.map((record) => ({ subjectId: record.id, subject: record.subject, examDate: record.date })),
          expectedSessionCount: expected.length,
          retrievedSessionCount: retrieved.length,
          pendingSessionCount: pending.length,
          scheduledTodayOrFutureSessionCount: scheduledTodayOrLater.length,
          expectedSessionIds: expected.map((task) => task.id),
          retrievedSessionIds: retrieved.map((task) => task.id),
          missingSessionIds: expected.filter((task) => !retrieved.some((stored) => stored.id === task.id)).map((task) => task.id),
          dateMismatches: expected.flatMap((task) => {
            const stored = retrieved.find((candidate) => candidate.id === task.id);
            return stored && stored.date !== task.date ? [{ id: task.id, expectedDate: task.date, retrievedDate: stored.date }] : [];
          }),
          expectedSessionDatesAndStatuses: expected.map((task) => ({ id: task.id, examId: task.examId, date: task.date, status: task.status, topic: task.topic, type: task.type })),
          retrievedSessionDatesAndStatuses: retrieved.map((task) => ({ id: task.id, examId: task.examId, date: task.date, status: task.status, topic: task.topic, type: task.type })),
          covered: !subjectHasStudyWindow || (expected.length === retrieved.length
            && expected.every((task) => retrieved.some((stored) => stored.id === task.id && stored.date === task.date))),
        };
      });
      const retrievedPlanDiagnostics = futureExams.map((exam) => {
        const row = verifiedRowsById.get(exam.id);
        const sessions = storedById.get(exam.id);
        return {
          planId: exam.id,
          subjectId: exam.id,
          subject: exam.subject,
          examDate: exam.date,
          retrievedSubject: row?.subject,
          retrievedExamDate: row?.exam_date,
          sessionCount: Array.isArray(sessions) ? sessions.length : null,
          sessions: Array.isArray(sessions)
            ? (sessions as StudyTask[]).map((task) => ({ id: task.id, subjectId: task.examId, date: task.date, status: task.status, scheduled: task.scheduled !== false }))
            : null,
        };
      });
      console.info('[exam-planner] confirmed upcoming subject coverage', upcomingCoverage);
      console.info('[exam-planner] retrieved study plans', retrievedPlanDiagnostics);
      const uncoveredCoverage = upcomingCoverage.filter((subject) => !subject.covered);
      if (uncoveredCoverage.length) {
        console.error('[exam-planner] upcoming subject coverage failed', {
          today: todayKey,
          generatedSessionCount: generatedSavedTasks.length,
          updatedExamRowCount: updates.length,
          persistedPlanSessionEntryCount: updates.reduce((count, result) => count
            + (Array.isArray(result.data?.[0]?.study_plan) ? result.data[0].study_plan.length : 0), 0),
          retrievedSessionCount: retrievedSavedTasks.length,
          uniqueRetrievedSessionIdCount: retrievedUniqueIds.size,
          failingSubjects: uncoveredCoverage,
        });
        throw new Error('Study schedule verification did not return sessions for every upcoming subject.');
      }

      operation = 'normalized_study_plan_persistence';
      const studyPlanTimetableId = documentId;
      if (!studyPlanTimetableId) throw new Error('The confirmed timetable document ID is missing; the study plan was not marked saved.');
      await saveExamStudyPlan({
        userId: user.id,
        timetableId: studyPlanTimetableId,
        exams: savedExams,
        tasks: generatedPlan,
      });
      const normalizedSavedPlan = await loadExamStudyPlanTasks(user.id, studyPlanTimetableId);
      if (!normalizedSavedPlan) throw new Error('The normalized study plan was not available after its save/read-back step.');
      console.info('[study-plan-generation]', { generationId, stage: 'SUPABASE_SAVE_VERIFIED', savingAttempted: true, verifiedTaskCount: normalizedSavedPlan.length });
      const persistedTasksById = new Map(storedPlan.map((task) => [task.id, task]));
      normalizedSavedPlan.filter(task=>task.unscheduledReason !== 'superseded_by_regeneration').forEach((task) => persistedTasksById.set(task.id, {
        ...persistedTasksById.get(task.id),
        ...task,
      }));
      const persistedReconciliation = reconcileScheduledStudyPlan(
        keepCurrentAndHistoricalTasks([...persistedTasksById.values()], savedExams, firstStudyDateKey),
        savedExams,
        firstStudyDateKey,
      );
      const persistedValidationErrors = validateSavedStudyPlan(persistedReconciliation.tasks, savedExams);
      const expectedScheduledIds = new Set(generatedSavedTasks
        .filter((task) => task.scheduled !== false)
        .map((task) => `${task.id}|${task.examId}|${task.date}|${task.durationMinutes}|${task.startTime}|${task.endTime}|${task.status}|${normalizeExamSubjectKey(task.subject)}`));
      const actualScheduledTasks = persistedReconciliation.tasks.filter((task) =>
        savedExamIds.has(task.examId) && task.scheduled !== false);
      const actualScheduledIds = new Set(actualScheduledTasks
        .map((task) => `${task.id}|${task.examId}|${task.date}|${task.durationMinutes}|${task.startTime}|${task.endTime}|${task.status}|${normalizeExamSubjectKey(task.subject)}`));
      const savedPlanDiffers = expectedScheduledIds.size !== actualScheduledIds.size
        || [...expectedScheduledIds].some((signature) => !actualScheduledIds.has(signature));
      if (persistedValidationErrors.length || persistedReconciliation.changedTaskIds.length || savedPlanDiffers) {
        console.error('[exam-planner] Normalized Supabase read-back does not match the valid generated schedule.', {
          validationErrors: persistedValidationErrors,
          repairedTaskIds: persistedReconciliation.changedTaskIds,
          expectedScheduledIds: [...expectedScheduledIds],
          actualScheduledIds: [...actualScheduledIds],
          invalidDates: getInvalidStudyPlanDateDiagnostics(persistedReconciliation.tasks),
        });
        throw new Error(persistedValidationErrors[0]
          || 'The normalized Supabase read-back did not match the generated subject/date assignments.');
      }
      const verifiedCurrentPlan = persistedReconciliation.tasks;
      setUploadedTimetables((current) => current.map((timetable) =>
        timetable.timetableId === studyPlanTimetableId ? { ...timetable, hasStudyPlan: true } : timetable));
      void refreshUploadedTimetables();

      const olderHistory = generatedPlan.filter((task) => !savedExamIds.has(task.examId)
        && (task.status === 'completed' || task.status === 'missed'));
      const verifiedTasksById = new Map(olderHistory.map((task) => [task.id, task]));
      verifiedCurrentPlan.forEach((task) => verifiedTasksById.set(task.id, task));
      const verifiedPlan = keepCurrentAndHistoricalTasks([...verifiedTasksById.values()], savedExams, firstStudyDateKey);
      const selectedGenerationGroup = savedSubjectGroups.find(({ key }) => key === selectedSubjectKey)
        || savedSubjectGroups[0];
      if (!selectedGenerationGroup) throw new Error('No upcoming subject was available for the selected study plan.');
      const renderExpectation: PlannerRenderExpectation = {
        token: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        selectedSubjectKey: selectedGenerationGroup.key,
        coverageNotice: [


            subjectsLimitedByDailyCapacity.length
              ? `The two-subject daily limit left no available study dates for ${subjectsLimitedByDailyCapacity.join(', ')}.`
              : '',
            limitedPreparationSubjects.length
              ? `Limited preparation time for ${limitedPreparationSubjects.join(', ')}. The timetable uses the remaining eligible study dates.`
              : '',
          ].filter(Boolean).join(' ') || 'Study plan regenerated using the latest saved subject difficulties.',
          subjectsWithoutStudyWindow: savedSubjectGroups
          .filter(({ records }) => !records.some((record) => !record.completed
            && record.date > generationTodayKey
            && plannerWindow.end >= firstStudyDateKey))
          .map(({ exam }) => exam.subject),
        subjects: savedSubjectGroups.map(({ key, exam, records }) => ({
          key,
          subject: exam.subject,
          examRecordIds: records.map((record) => record.id),
          sessionIds: getRenderableSubjectTasks(verifiedPlan, records, plannerWindow.firstOpenDate, savedExams).map((task) => task.id),
        })),
      };
      difficultyPlanDirtyRef.current = false;
      operation = 'frontend_state_update';
      const verifiedExams = savedExams.map((exam) => ({
        ...exam,
        savedStudyPlan: (storedById.get(exam.id) ?? exam.savedStudyPlan ?? []) as StudyTask[],
      }));
      setExams(verifiedExams);
      setStudyPlan(verifiedPlan);
      setShowPreferences(false);
      setSelectedSubjectKey(renderExpectation.selectedSubjectKey);
      setOpenSubjectSchedules(new Set([renderExpectation.selectedSubjectKey]));
      setPendingRenderExpectation(renderExpectation);
      setReturnToPlannerAfterGeneration(view !== 'study-plan');
      skipNextDocumentResetRef.current = view !== 'study-plan';
      setSelectedDocumentId(studyPlanTimetableId);
      setStudyPlanDownloadError('');
      setPlannerNotice(renderExpectation.coverageNotice);
      console.info('[study-plan-generation]', { generationId, stage: 'COMPLETED', totalDurationMs: Date.now() - generationStartedAt, savingAttempted: true, validationSucceeded: true });
      renderVerificationPending = true;
      if (renderVerificationPending) {
        console.info('[exam-planner] Verified records queued for My Study Plan rendering', {
          token: renderExpectation.token,
          subjectCount: renderExpectation.subjects.length,
          expectedRenderedSessionCount: renderExpectation.subjects.reduce((count, subject) => count + subject.sessionIds.length, 0),
        });
      }
    } catch (error) {
      const caught = error && typeof error === 'object' ? error as TimetableDatabaseError & { cause?: TimetableDatabaseError; plannerOperation?: string } : {};
      const details = caught.cause || caught;
      console.error('[exam-planner] Study schedule save or verification failed', {
        operation: caught.plannerOperation || operation,
        code: details.code,
        message: details.message || String(error),
        details: details.details,
        hint: details.hint,
        error,
      });
      setPlannerFailure({
        operation: caught.plannerOperation || operation,
        code: details.code,
        message: details.message || String(error),
      });
      setPlannerNotice('Your study plan could not be saved. Please try again.');
    } finally {
      if (!renderVerificationPending) setIsGeneratingPlanner(false);
    }
  };

  const handleOutcome = async (task:StudyTask, feedback?:StudyUnderstanding) => {
    if (outcomeLock.current || !user?.id || !documentId || isGeneratingPlanner
      || getPlannerWindow(uploadTimestamp,exams)?.mode !== 'normal') return;
    outcomeLock.current = true;
    setSavingOutcome(true);
    setOutcomeError('');
    try {
      const result = await recordOutcome(user.id,documentId,task,feedback);
      setStudyPlan(current => current.map(t=>t.id===task.id ? result.task : t));
      setExams(current=>current.map(e=>e.id===task.examId
        ? {...e,preparationLevel:result.level || e.preparationLevel,savedStudyPlan:result.plan} : e));
      setCompletionFeedbackTaskId(null);
      setPlannerNotice('Study progress saved.');
    } catch (error) {
      const message=error instanceof Error ? error.message : 'Could not save study progress. Please retry.';
      setOutcomeError(message);
      setPlannerNotice(message);
    } finally {
      outcomeLock.current=false;
      setSavingOutcome(false);
    }
  };
  const assignmentActions = (task:StudyTask) => task.status!=='completed' && task.date<=todayKey && (
    <span className="mt-1 inline-flex flex-wrap gap-2">
      <Button size="sm" disabled={savingOutcome || isGeneratingPlanner} onClick={()=>{
        setOutcomeError(''); setCompletionFeedbackTaskId(task.id);
      }}>Complete</Button>
      {task.status==='pending' && <Button size="sm" variant="outline" disabled={savingOutcome || isGeneratingPlanner}
        onClick={()=>void handleOutcome(task)}>Missed</Button>}
    </span>
  );

  const renderDocumentSubjects = (timetable: UploadedTimetableCard) => {
    if (timetable.exams.length > 0) {
      return (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed text-left text-xs">
            <colgroup>
              <col className="w-[42%]" />
              <col className="w-[42%]" />
              <col className="w-[16%]" />
            </colgroup>
            <thead className="border-b border-slate-200 font-semibold uppercase text-slate-500 dark:border-slate-700">
              <tr>
                <th className="py-2 pr-2">Subject</th>
                <th className="py-2 px-2">Exam Date</th>
                <th className="py-2 pl-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {timetable.exams.map((exam) => (
                <tr key={exam.id} className="text-slate-700 dark:text-slate-300">
                  <td className="py-2 pr-2 font-medium text-slate-900 dark:text-white">
                    <p className="break-words">{exam.subject}</p>
                  </td>
                  <td className="py-2 px-2 whitespace-nowrap">
                    {exam.date ? formatDate(exam.date) : 'â€"'}
                  </td>
                  <td className="py-2 pl-2 text-right">
                    <button type="button" title={`Delete ${exam.subject}`} aria-label={`Delete examination: ${exam.subject}`} onClick={() => { setExamDeleteError(''); setExamPendingDelete(exam); }} className="rounded-lg p-2 text-rose-600 transition-colors hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-500 dark:text-rose-400 dark:hover:bg-rose-950/40">
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (timetable.subjects.length > 0) {
      return (
        <ul className="space-y-2">
          {timetable.subjects.map((subject, index) => (
            <li key={`${normalizeExamSubjectKey(subject.subject)}-${index}`} className="text-sm font-medium text-slate-800 dark:text-slate-100">
              {subject.subject}
            </li>
          ))}
        </ul>
      );
    }
    return (
      <p className="text-sm text-slate-500">
        {timetable.extractionStatus === 'failed'
          ? `Analysis failed: ${timetable.extractionError || 'No examination rows were extracted.'}`
          : 'No subject names were extracted from this document.'}
      </p>
    );
  };

  const renderStudyPlanLink = (timetable: UploadedTimetableCard) => {
    if (!timetable.timetableId || timetable.confirmationStatus !== 'confirmed' || !timetable.confirmedCount) return null;
    const dates=getPlannerWindow(timetable.uploadedAt,timetable.exams,todayKey);
    if(!dates?.remaining){
      return <div className="space-y-2">
        <ExamDateNotice rows={timetable.exams} today={todayKey}/>
        {dates && dates.status!=='expired' && dates.start<dates.firstExam &&
          <Button variant="outline" onClick={()=>{setSelectedDocumentId(timetable.timetableId);setView('study-plan')}}>View examination period</Button>}
      </div>;
    }
    return <button
      type="button"
      onClick={() => {
        setSelectedDocumentId(timetable.timetableId);
        setView('study-plan');
      }}
      aria-label={`${timetable.hasStudyPlan ? 'Open' : 'Generate'} study plan for ${timetable.fileName}`}
      className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-md shadow-indigo-600/20 transition-colors hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
    >
      <CalendarDays aria-hidden="true" className="h-4 w-4" />
      {timetable.hasStudyPlan ? 'Generated Study Plan' : 'Generate Study Plan'}
    </button>;
  };

  const editablePreferences=editingPreferences && examPeriod(editingPreferences,todayKey)?.status==='open'?editingPreferences:[];
  const plannerActions = <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto [&>button]:grow sm:[&>button]:grow-0">
    <Button variant="outline" disabled={savingOutcome || isGeneratingPlanner || isSavingStudyPreference || isDownloadingStudyPlan}
      onClick={async () => {
        if (!user?.id || !documentId) return;
        setIsSavingStudyPreference(true);
        setStudyPlanDownloadError('');
        try {
          const latest = await readPlannerInputs(user.id, documentId);
          const upcoming=examPeriod(latest.exams,getDateKey())?.status==='open'?latest.exams.filter(e=>!e.completed):[];
          if (!upcoming.length) throw new Error('No upcoming subjects.');
          setEditingPreferences(upcoming);
        } catch {
          setPlannerNotice('Could not load saved preferences. Please retry.');
        } finally {
          setIsSavingStudyPreference(false);
        }
      }}>Change Difficulty</Button>
    {isGeneratingPlanner ? <Button variant="outline" disabled={isSavingGeneratedPlan}
      onClick={() => generationAbortControllerRef.current?.abort()}>
      {isSavingGeneratedPlan ? 'Saving Study Plan...' : 'Cancel generation'}
    </Button> : <Button disabled={savingOutcome || isSavingStudyPreference || isDownloadingStudyPlan}
      onClick={() => void handleGeneratePlanner()} leftIcon={<RefreshCw className="h-4 w-4" />}>
      Regenerate Timetable
    </Button>}
    <Button disabled={savingOutcome || isGeneratingPlanner || isSavingStudyPreference || (isTriageLocked ? !plannerWindow?.remaining : !studyPlanOverviewRows.length)}
      onClick={() => void handleDownloadStudyPlan()} isLoading={isDownloadingStudyPlan}
      leftIcon={<FileText className="h-4 w-4" />}>Download PDF</Button>
    {editablePreferences.length>0 && editablePreferences[0].timetableId === documentId && <PreferenceDialog key={todayKey} exams={editablePreferences} onCancel={() => setEditingPreferences(null)}
      onSave={async rows => {
        if (!user?.id || !documentId) throw new Error('Missing timetable.');
        if(examPeriod(editablePreferences,getDateKey())?.status!=='open')throw new Error('The examination dates have changed. Reopen preferences.');
        const preferences = rows.map(({id,difficulty,preparationLevel}) => {
          if (!difficulty || !preparationLevel) throw new Error('Missing preference.');
          return {id,difficulty,preparationLevel};
        });
        const changes = preferences.filter((p,index) => p.difficulty !== editablePreferences[index].difficulty
          || p.preparationLevel !== editablePreferences[index].preparationLevel);
        if (changes.length) await saveConfirmedExamSubjectPreferences(user.id, documentId, changes);
        const byId = new Map(preferences.map(p => [p.id,p]));
        setExams(current => current.map(e => ({...e,...byId.get(e.id)})));
        setEditingPreferences(null);
        setStudyPlanDownloadError('');
        setPlannerNotice('Preferences saved successfully. Regenerate Timetable to refresh your plan.');
      }} />}
  </div>;

  const currentAssignments = studyPlanOverviewRows.flatMap(row=>row.tasks);
  const countdownSection = <Countdown exams={exams} today={todayKey}/>;
  const uploadedBeforeExams=!!plannerWindow && plannerWindow.start<plannerWindow.firstExam;
  const reminders = user?.id && documentId && plannerWindow && uploadedBeforeExams
    ? <Reminders key={user.id+documentId} user={user.id} timetable={documentId} exams={exams}
        existingOnly={blocked} tasks={currentAssignments} openedKey={openedReminder?.target===documentId?openedReminder.key:undefined}/> : null;
  const savedDates=<ExamDateNotice rows={exams} today={todayKey}/>;
  const generatedStudyPlanSection = !plannerWindow
    ? (exams.length ? <p role="alert">The saved upload date or exam dates could not be verified. Reopen the timetable.</p> : null)
    : plannerWindow.mode==='ended' ? reminders
    : isTriageLocked ? <><EmergencyModePanel forceEmergency daysRemaining={plannerWindow.remaining}
        preparationDays={plannerWindow.remaining} firstStudyDate={plannerWindow.firstOpenDate}
        items={triageItems} actions={plannerActions} notice={studyPlanDownloadError || plannerNotice} />{countdownSection}{reminders}</>
    : studyPlanSubjectGroups.length > 0 && (
    <section aria-labelledby="generated-study-plan-title">
      <div className="rounded-2xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-sky-50 p-4 shadow-sm dark:border-slate-700 dark:from-slate-800 dark:via-slate-900 dark:to-slate-900 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 rounded-xl bg-indigo-100 p-2.5 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <CalendarDays aria-hidden="true" className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-700 dark:text-indigo-300">Your daily schedule</p>
              <h2 id="generated-study-plan-title" className="mt-1 text-xl font-bold text-slate-900 dark:text-white">My Study Plan</h2>
              {studyPlanOverviewRows.length > 0 && <p className="mt-1 break-words text-sm text-slate-600 dark:text-slate-300">
                {!isTriageLocked && (<>Study plan date range: <span className="font-medium text-slate-800 dark:text-slate-100">{studyPlanDateRange}</span></>)}

              </p>}
            </div>
          </div>
          {plannerActions}
        </div>
        {studyPlanDownloadError && <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300" role="alert">{studyPlanDownloadError}</p>}

      </div>

      {!showPreferences && plannerNotice && <p role="status" className="mt-3 text-sm text-slate-600 dark:text-slate-300">{plannerNotice}</p>}
      {studyPlanValidationErrors.length > 0 && <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200" role="alert">
        <p>Regenerate the study plan to refresh its schedule.</p>
        <p className="mt-1">{studyPlanValidationErrors[0]}</p>
      </div>}

      {allocationSummary.some(s=>!s.count) && <p role="status" className="mt-3 text-amber-700 dark:text-amber-300">The available dates and daily limit leave some subjects without assignments. See the allocation summary below.</p>}
      <DailyProgress tasks={visiblePlan.filter(t=>t.date<todayKey).concat(currentAssignments)} exams={plannerSubjectGroups.map(g=>g.exam)} today={todayKey} actions={assignmentActions}/>
      {countdownSection}
      {studyPlanOverviewRows.length > 0 && <DayAssignments rows={studyPlanOverviewRows} actions={assignmentActions}/>}

      {studyPlanOverviewRows.length > 0 && <AllocationSummary rows={allocationSummary} />}
      <div className="mt-4 space-y-3">
        {studyPlanValidationErrors.length === 0 && studyPlanSubjectGroups.map(({ key, exam, records }) => {
          const tasks = getRenderableSubjectTasks(visiblePlan, records, plannerWindow?.firstOpenDate || todayKey, exams);

          return <details
            key={key}
            data-study-subject-key={key}
            open={openSubjectSchedules.has(key)}
            onToggle={(event) => {
              const isOpen = (event.currentTarget as HTMLDetailsElement).open;
              setOpenSubjectSchedules((current) => {
                const next = new Set(current);
                if (isOpen) next.add(key);
                else next.delete(key);
                return next;
              });
            }}
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900"
          >
            <StudySubjectSummary exam={exam} />
            <ol data-study-schedule="true" aria-label={`Daily study schedule for ${exam.subject}`} className="space-y-3 p-4 sm:p-5">
              {tasks.length === 0 && <li className="text-sm text-slate-500 dark:text-slate-400">No preparation time fits before this exam within the daily limits.</li>}
              {tasks.map((task) => {
                const StatusIcon = task.status === 'completed'
                  ? CircleCheck
                  : task.status === 'missed'
                    ? CircleX
                    : Clock3;
                const statusStyle = task.status === 'completed'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : task.status === 'missed'
                    ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                    : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300';
                const statusLabel = task.status[0].toUpperCase() + task.status.slice(1);
                return <li key={task.id} data-study-session-id={task.id} className="rounded-xl border border-slate-200 p-3.5 transition-colors hover:border-indigo-200 dark:border-slate-700 dark:hover:border-indigo-800 sm:p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
                      <span className="shrink-0 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">
                        {formatStudyPlanDateLabel(task.date)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm font-semibold leading-relaxed text-slate-900 dark:text-white sm:text-base">{task.subject}</p>

                      </div>
                      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${statusStyle}`} aria-label={`Status: ${statusLabel}`}>
                        <StatusIcon aria-hidden="true" className="h-4 w-4" />
                        {statusLabel}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      {assignmentActions(task)}
                    </div>
                  </div>
                </li>;
              })}
            </ol>
          </details>;
        })}
      </div>
      {reminders}
    </section>
  );

  const pendingCleanupPanel = visiblePendingTimetableCleanups.length > 0 && (
    <section aria-label="Timetable cleanup queue" className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/20">
      <div>
        <h3 className="font-semibold text-amber-900 dark:text-amber-100">Pending timetable cleanup</h3>
        <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">Retry Cleanup resumes unfinished deletion. This browser retries up to three times while Exam Preparation is open.</p>
      </div>
      {timetableCleanupRetryError && <p role="status" className="mt-3 text-sm text-amber-900 dark:text-amber-100">{timetableCleanupRetryError}</p>}
      <ul className="mt-3 space-y-3">
        {visiblePendingTimetableCleanups.map((timetable) => (
          <li key={timetable.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white p-3 dark:border-amber-800 dark:bg-slate-900">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold text-slate-900 dark:text-white">{timetable.fileName}</p>
              <p className="text-xs text-slate-500">Cleanup pending · Uploaded {formatDateTime(timetable.uploadedAt)}</p>
            </div>
            <Button
              variant="outline"
              disabled={isDeletingTimetable}
              isLoading={retryingTimetableCleanupId === timetable.id}
              onClick={() => void handleRetryTimetableCleanup(timetable)}
            >
              Retry Cleanup
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );

  const savedTimetablesPanel = (
    <section aria-label="Uploaded examination timetables" className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-500">Your files</p><h2 className="text-xl font-bold text-slate-900 dark:text-white">Uploaded Timetables</h2></div>
        <Button variant="outline" onClick={() => void refreshUploadedTimetables()} isLoading={isLoadingUploadedTimetables}>Refresh list</Button>
      </div>
      {uploadedTimetableError && <p role="status" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{uploadedTimetableError}</p>}
      {isLoadingUploadedTimetables && <p role="status" className="mt-3 text-sm text-slate-500">Loading saved documents...</p>}
      {!isLoadingUploadedTimetables && !visibleUploadedTimetables.length && !visiblePendingTimetableCleanups.length && !uploadedTimetableError && <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-600 dark:bg-slate-800/60"><p className="font-semibold">No timetables uploaded yet.</p><p className="mt-1">Upload your examination timetable to get started.</p><button type="button" onClick={() => { setSelectedDocumentId(null); setView('planner'); }} className="mt-3 inline-flex rounded-xl bg-indigo-600 px-4 py-2.5 font-medium text-white hover:bg-indigo-700">Upload Timetable</button></div>}
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        {visibleUploadedTimetables.map((timetable) => <article key={timetable.id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50">
          <div className="flex items-start gap-3"><div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-300"><FileText className="h-5 w-5" /></div><div className="min-w-0 flex-1">
            <h3 className="break-words font-semibold text-slate-900 dark:text-white">{timetable.fileName}</h3>
            <p className="mt-1 text-xs text-slate-500">{timetable.documentType} · Uploaded {formatDateTime(timetable.uploadedAt)}</p>
            <p className="mt-1 text-xs text-slate-500">{timetable.semester || 'Semester not recorded'} · {timetable.exams.length} examinations · {timetable.subjects.length} subjects · {timetable.confirmedCount} confirmed</p>
            <p className={`mt-2 inline-flex rounded-full px-2 py-1 text-xs font-semibold ${timetable.confirmationStatus === 'confirmed' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200'}`}>{timetable.status}</p>
          </div><button type="button" title="Delete Timetable" aria-label={`Delete Timetable: ${timetable.fileName}`} onClick={() => { setTimetableDeleteError(''); setTimetablePendingDelete(timetable); }} className="shrink-0 rounded-lg p-2 text-rose-600 transition-colors hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-500 dark:text-rose-400 dark:hover:bg-rose-950/40"><Trash2 aria-hidden="true" className="h-5 w-5" /></button></div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const docId = timetable.timetableId || timetable.id || (timetable as any).documentId;
                setAnalysisNotice('');
                setSelectedDocumentId(docId);
                setView('timetable');
                if (typeof refreshUploadedTimetables === 'function' && (!timetable.exams || !timetable.exams.length)) { void refreshUploadedTimetables(); }
              }}
              className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-md transition-colors hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
            >
              View Original Timetable
            </button>
            {renderStudyPlanLink(timetable)}
            {timetable.confirmationStatus === 'pending' && timetable.extractionStatus === 'extracted' && <Button variant="outline" disabled={isAnalyzing} onClick={()=>void resumeReview(timetable)}>Resume review</Button>}
            {timetable.filePath && timetable.confirmationStatus !== 'confirmed' && timetable.extractionStatus === 'failed' && <Button variant="outline" disabled={isAnalyzing} onClick={() => void handleRetrySavedTimetableAnalysis(timetable)}>Retry analysis of saved document</Button>}
            <Button variant="outline" onClick={() => setExpandedUploadedTimetableId((current) => current === timetable.id ? null : timetable.id)}>{expandedUploadedTimetableId === timetable.id ? 'Hide subjects' : 'View subjects'}</Button>
            <Button variant="outline" disabled={!timetable.filePath} onClick={() => void handleDownloadUploadedTimetable(timetable)}>Download Original Document</Button>
          </div>
          {expandedUploadedTimetableId === timetable.id && <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">{renderDocumentSubjects(timetable)}</div>}
        </article>)}
      </div>
      {pendingCleanupPanel}
    </section>
  );

  const studyPlanPreferences = (showPreferences || !hasGeneratedStudyPlan) && (
    <details
      open={showPreferences || !hasGeneratedStudyPlan}
      className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900 sm:p-5"
    >
      <summary className="cursor-pointer font-semibold text-slate-900 dark:text-white">Study preferences and plan generation</summary>
      <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700">
        <table className="w-full min-w-[600px] table-fixed text-left text-sm">
          <colgroup><col className="w-[40%]" /><col className="w-[30%]" /><col className="w-[30%]" /></colgroup>
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
            <tr><th className="px-3 py-2">Subject</th><th className="px-3 py-2">Difficulty Level</th><th className="px-3 py-2">Preparation Level</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {plannerSubjectGroups.map(({ key, exam }) => <tr key={key} className="text-slate-700 dark:text-slate-300">
              <td className="break-words px-3 py-3 font-medium text-slate-900 dark:text-white">{exam.subject}</td>
              <td className="px-3 py-3"><select required aria-required="true" aria-invalid={!exam.difficulty} aria-label={`Difficulty for ${exam.subject}`} disabled={isGeneratingPlanner || isSavingStudyPreference} value={exam.difficulty || ''} onChange={(event) => updateSubjectStudyPreference(key, 'difficulty', event.target.value as ExamDifficulty)} className={`w-full rounded-xl border bg-slate-50 px-2 py-2 disabled:opacity-60 dark:bg-slate-800 ${exam.difficulty ? 'border-indigo-400 ring-1 ring-indigo-200 dark:border-indigo-500 dark:ring-indigo-950' : 'border-amber-300 dark:border-amber-700'}`}><option value="">Select difficulty</option><option value="Easy">Easy</option><option value="Medium">Medium</option><option value="Difficult">Difficult</option></select></td>
              <td className="px-3 py-3"><select required aria-required="true" aria-invalid={!exam.preparationLevel} aria-label={`Preparation level for ${exam.subject}`} value={exam.preparationLevel || ''} onChange={(event) => updateSubjectStudyPreference(key, 'preparationLevel', event.target.value as PreparationLevel)} className={`w-full rounded-xl border bg-slate-50 px-2 py-2 dark:bg-slate-800 ${exam.preparationLevel ? 'border-indigo-400 ring-1 ring-indigo-200 dark:border-indigo-500 dark:ring-indigo-950' : 'border-amber-300 dark:border-amber-700'}`}><option value="">Select preparation</option><option value="Beginner">Beginner</option><option value="Intermediate">Intermediate</option><option value="Well Prepared">Well Prepared</option></select></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {isGeneratingPlanner ? <Button variant="outline" disabled={isSavingGeneratedPlan} onClick={() => generationAbortControllerRef.current?.abort(new DOMException('Cancelled by student', 'AbortError'))}>
          {isSavingGeneratedPlan ? 'Saving Study Plan...' : 'Cancel generation'}
        </Button> : <Button variant="primary" disabled={isSavingStudyPreference || !!pendingRenderExpectation || subjectsMissingStudyPreferences.length > 0}
          onClick={() => void handleGeneratePlanner()} isLoading={!!pendingRenderExpectation}
          leftIcon={!pendingRenderExpectation ? <Sparkles className="h-4 w-4" /> : undefined}>
          {pendingRenderExpectation ? 'Generating Study Plan...'
            : hasGeneratedStudyPlan || difficultyPlanDirtyRef.current
              || visibleUploadedTimetables.some((timetable) => timetable.hasStudyPlan
                && timetable.timetableId === (selectedDocumentId || activeTimetableId))
              ? 'Regenerate Timetable'
              : 'Generate Study Plan'}
        </Button>}
      </div>
      {plannerNotice && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100" role="alert">
          <p>{plannerNotice}</p>
        {plannerFailure && <button type="button" onClick={() => void (plannerFailure.retryAction === 'sync' ? handleRetryPlanSynchronization() : handleGeneratePlanner())} disabled={isGeneratingPlanner || isRetryingPlanSync} className="rounded-lg border border-amber-300 px-3 py-1.5 font-semibold hover:bg-white disabled:opacity-50 dark:border-amber-700 dark:hover:bg-slate-800">
          {isRetryingPlanSync ? 'Retrying...' : 'Retry'}
        </button>}

        </div>
      )}
    </details>
  );

  const assessmentTask=visiblePlan.find(t=>t.id===completionFeedbackTaskId);
  const completionFeedbackDialog = plannerWindow?.mode==='normal' && assessmentTask &&
    <Assessment key={assessmentTask.id} task={assessmentTask} error={outcomeError} busy={savingOutcome}
      cancel={()=>setCompletionFeedbackTaskId(null)} confirm={value=>void handleOutcome(assessmentTask,value)}/>;

  const selectedTimetableFileName = visibleUploadedTimetables.find((timetable) =>
    timetable.timetableId === selectedDocumentId)?.fileName || '';

  if (view === 'study-plan') {
    if(!isLoadingTimetableData && blocked)return <div className="space-y-4">
      <button type="button" aria-label="Back to Uploaded Timetables" onClick={()=>setView('saved-timetables')}><Archive className="h-5 w-5"/></button>
      {savedDates}
      {reminders}
    </div>;
    return <div className="space-y-6">
      <header className="rounded-3xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-sky-50 p-5 dark:border-slate-700 dark:from-slate-800 dark:via-slate-900 dark:to-slate-900 sm:p-6">
        <button type="button" onClick={() => setView('saved-timetables')} className="inline-flex items-center gap-2 rounded-lg text-sm font-semibold text-indigo-700 hover:text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:text-indigo-300 dark:hover:text-indigo-100">
          <Archive aria-hidden="true" className="h-4 w-4" />
          Back to Uploaded Timetables
        </button>
        <p className="mt-4 text-xs font-bold uppercase tracking-[0.16em] text-indigo-700 dark:text-indigo-300">Generated Study Plan</p>
        <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white sm:text-3xl">{isTriageLocked ? selectedTimetableFileName || 'Exam preparation' : 'My Study Plan'}</h1>
        {!isTriageLocked && selectedTimetableFileName && <p className="mt-1 break-words text-sm text-slate-600 dark:text-slate-300">Timetable: {selectedTimetableFileName}</p>}
      </header>

      {isLoadingTimetableData && <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">Loading the study plan for this timetable...</p>}
      {analysisNotice && !isLoadingTimetableData && <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{analysisNotice}</p>}
      {!isLoadingTimetableData && exams.length === 0 && !analysisNotice && <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">This timetable has no confirmed examinations to include in a study plan.</p>}

      {!isLoadingTimetableData && exams.length > 0 && <>
        <div ref={studyPlanRootRef} data-study-plan-root="true" className="space-y-4">
          {savedDates}
          {generatedStudyPlanSection || <section className="rounded-2xl border border-dashed border-indigo-200 bg-white p-6 text-center dark:border-indigo-900 dark:bg-slate-900 sm:p-8">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">
              <CalendarDays aria-hidden="true" className="h-6 w-6" />
            </span>
            <h2 className="mt-3 text-lg font-bold text-slate-900 dark:text-white">Study plan not generated yet</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Set study preferences below, then generate a plan for this timetable.</p>
          </section>}
          {!generatedStudyPlanSection && reminders}
        </div>
        {!showReviewPanel && !isTriageLocked && !!plannerWindow?.remaining && (showPreferences || !hasGeneratedStudyPlan) && exams.length > 0 && <div ref={preferencesFormRef}>{studyPlanPreferences}</div>}
        {!!plannerWindow?.remaining && !isTriageLocked && subjectsPastStudyWindow.length > 0 && <div role="status" className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
          The preparation window has passed for {subjectsPastStudyWindow.map(({ exam }) => exam.subject).join(', ')}. No sessions were scheduled outside the allowed dates.
        </div>}
      </>}
      {completionFeedbackDialog}
    </div>;
  }

  if (view === 'saved-timetables') {
    return <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-[11px] font-bold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">Exam preparation</p><h1 className="text-2xl font-extrabold text-slate-900 dark:text-white">Uploaded Timetables</h1></div>
        <Button variant="outline" onClick={() => { setSelectedDocumentId(null); setView('planner'); }}>Back to Exam Preparation</Button>
      </div>
      {savedTimetablesPanel}
      {timetableDeleteToast && <div role="status" className="fixed bottom-5 right-5 z-[70] rounded-xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white shadow-lg">{timetableDeleteToast}</div>}
      {timetableDeleteErrorToast && <div role="alert" className="fixed bottom-5 right-5 z-[70] rounded-xl bg-rose-700 px-4 py-3 text-sm font-semibold text-white shadow-lg">{timetableDeleteErrorToast}</div>}
      {timetablePendingDelete && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !isDeletingTimetable) setTimetablePendingDelete(null); }}>
        <section role="alertdialog" aria-modal="true" aria-labelledby="delete-timetable-title" aria-describedby="delete-timetable-message" className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-start gap-3"><div className="rounded-xl bg-rose-100 p-2 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300"><Trash2 className="h-5 w-5" /></div><div><h2 id="delete-timetable-title" className="text-lg font-bold text-slate-900 dark:text-white">Delete Timetable?</h2><p id="delete-timetable-message" className="mt-2 text-sm text-slate-600 dark:text-slate-300">Are you sure you want to permanently delete this uploaded timetable and its associated examination records and study plans? This action cannot be undone.</p><p className="mt-2 break-words text-sm font-semibold text-slate-800 dark:text-slate-100">{timetablePendingDelete.fileName}</p></div></div>
          {timetableDeleteError && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{timetableDeleteError}</p>}
          <div className="mt-6 flex justify-end gap-3"><Button variant="outline" disabled={isDeletingTimetable} onClick={() => { setTimetablePendingDelete(null); setTimetableDeleteError(''); }}>Cancel</Button><Button variant="danger" isLoading={isDeletingTimetable} onClick={() => void handleDeleteTimetable()}>{isDeletingTimetable ? 'Deleting...' : 'Delete Timetable'}</Button></div>
        </section>
      </div>}
      {examPendingDelete && <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !isDeletingExam) setExamPendingDelete(null); }}>
        <section role="alertdialog" aria-modal="true" aria-labelledby="delete-exam-title-saved" className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
          <h2 id="delete-exam-title-saved" className="text-lg font-bold text-slate-900 dark:text-white">Delete examination?</h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">This removes only this examination and its study tasks. The uploaded timetable document stays in your account.</p>
          <p className="mt-2 font-semibold text-slate-800 dark:text-slate-100">{examPendingDelete.subject}</p>
          {examDeleteError && <p role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">{examDeleteError}</p>}
          <div className="mt-5 flex justify-end gap-3"><Button variant="outline" disabled={isDeletingExam} onClick={() => { setExamPendingDelete(null); setExamDeleteError(''); }}>Cancel</Button><Button variant="danger" isLoading={isDeletingExam} onClick={() => void handleDeleteSingleExam()}>{isDeletingExam ? 'Deleting...' : 'Delete examination'}</Button></div>
        </section>
      </div>}
    </div>;
  }

  const selectedTimetableCard = visibleUploadedTimetables.find((timetable: any) =>
    [timetable.timetableId, timetable.id, timetable.documentId].filter(Boolean).includes(selectedDocumentId)
  );
  const cardRows = (selectedTimetableCard as any)?.exams
    || (selectedTimetableCard as any)?.rows
    || (selectedTimetableCard as any)?.items
    || (selectedTimetableCard as any)?.subjects
    || [];
  const timetableDetailExams = Array.isArray(cardRows) && cardRows.length
    ? cardRows
    : exams;
  const isTimetableDetailLoading = isLoadingTimetableData || isLoadingUploadedTimetables;

  if (view === 'timetable') {
    return <div className="space-y-6">
      <header className="rounded-3xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-sky-50 p-5 dark:border-slate-700 dark:from-slate-800 dark:via-slate-900 dark:to-slate-900 sm:p-6">
        <button type="button" onClick={() => setView('saved-timetables')} className="inline-flex items-center gap-2 rounded-lg text-sm font-semibold text-indigo-700 hover:text-indigo-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:text-indigo-300 dark:hover:text-indigo-100">
          <Archive aria-hidden="true" className="h-4 w-4" />
          Back to Uploaded Timetables
        </button>
        <h1 className="mt-4 break-words text-2xl font-extrabold text-slate-900 dark:text-white">
          {selectedTimetableCard?.fileName || 'Examination Timetable'}
        </h1>
        {selectedTimetableCard && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
          Uploaded {formatDateTime(selectedTimetableCard.uploadedAt)}
        </p>}
      </header>
      {isTimetableDetailLoading && <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">Loading this examination timetable...</p>}
      {analysisNotice && !isTimetableDetailLoading && timetableDetailExams.length === 0 && <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{analysisNotice}</p>}
      {!isTimetableDetailLoading && !analysisNotice && timetableDetailExams.length === 0 && <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">No examination details are available for this uploaded document.</p>}
      {!isTimetableDetailLoading && timetableDetailExams.length > 0
        && renderConfirmedTimetableTable(
          timetableDetailExams.map((row: any) => ({
            ...row,
            examDate: row.examDate ?? row.exam_date ?? row.date ?? '',
            subjectCode: row.subjectCode ?? row.subject_code ?? '',
            preparationLevel: row.preparationLevel ?? row.preparation_level ?? '',
            sourceFileName: row.sourceFileName ?? row.source_file_name ?? selectedTimetableCard?.fileName ?? '',
          })),
          'Uploaded examination timetable'
        )}
      {selectedTimetableCard?.filePath && <div>
        <Button variant="outline" onClick={() => void handleDownloadUploadedTimetable(selectedTimetableCard)}>Download Original Document</Button>
      </div>}
    </div>;
  }

  if (view === 'planner') {
    if(showReviewPanel && blockedReview && dismissedExpiry!==reviewKey)return <div role="dialog" aria-modal="true" aria-label="Examination dates" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4">
          <div className="relative max-w-lg rounded-2xl bg-white p-4 dark:bg-slate-900">
            <button type="button" autoFocus aria-label="Return to date editing" className="absolute right-6 top-5 p-2 text-xl dark:text-white"
              onClick={()=>setDismissedExpiry(reviewKey)}>&times;</button>
            <ExamDateNotice rows={reviewRows} today={todayKey}/>
          </div>
        </div>;
    return <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white sm:text-3xl">Exam Preparation</h1>
        <button
          type="button"
          onClick={() => setView('saved-timetables')}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:border-indigo-300 hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-700 dark:hover:bg-slate-800"
          aria-label="Open Uploaded Timetables"
        >
          <Archive aria-hidden="true" className="h-4 w-4 text-indigo-600 dark:text-indigo-300" />
          Uploaded Timetables
        </button>
      </header>

      <section aria-label="Upload examination timetable" className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900 sm:p-7">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold dark:text-white">Upload Examination Timetable</h2>
          <Button variant="outline" disabled={isAnalyzing} onClick={()=>{
            setPendingFile(null); setPendingStorageReference(null); setPendingDocumentId(crypto.randomUUID());
            setRestoreNeeded(false); setManual(true); setReviewRows([buildBlankRow()]); setAnalysisNotice(''); setShowReviewPanel(true);
          }}>Enter Timetable Manually</Button>
        </div>
        <div
          onDrop={(event) => {
            event.preventDefault();
            void handleFileSelection(event.dataTransfer.files);
          }}
          onDragOver={(event) => event.preventDefault()}
          className="rounded-3xl border-2 border-dashed border-slate-300 bg-slate-50 p-8 text-center transition-colors hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800/40 sm:p-10"
        >
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 dark:bg-indigo-950/30 dark:text-indigo-300">
            <FileText aria-hidden="true" className="h-8 w-8" />
          </div>
          <p className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">Drop your timetable here</p>
          <div className="mt-5 flex justify-center">
            <label className="exam-file-picker cursor-pointer rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20">
              Choose File
              <input ref={fileInputRef} type="file" disabled={isAnalyzing} accept=".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(event) => {
                void handleFileSelection(event.target.files);
                event.target.value = '';
              }} />
            </label>
          </div>
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">Supported formats: Word (DOC, DOCX) (maximum 12 MB)</p>
          {isAnalyzing && <p role="status" className="mt-3 text-sm font-medium text-indigo-700 dark:text-indigo-300">Processing timetable...</p>}
          {analysisNotice && <div role="alert" className="mx-auto mt-4 max-w-2xl rounded-xl border border-amber-200 bg-amber-50 p-3 text-left text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            <p>{analysisNotice}</p>
            {pendingFile && pendingDocumentId && !replacePrompt && !showReviewPanel && <button type="button" disabled={isAnalyzing} onClick={() => void analyzeTimetable(pendingFile, pendingDocumentId, false, pendingStorageReference, false, true)} className="mt-2 font-semibold underline underline-offset-2 disabled:opacity-50">
              Retry analysis of saved document
            </button>}
          </div>}
          {showExtractionHelp && <button type="button" onClick={() => fileInputRef.current?.click()} className="mt-3 text-sm font-semibold text-indigo-700 underline dark:text-indigo-300">
            Choose another timetable
          </button>}
        </div>
      </section>

      {selectedDocumentId && isLoadingTimetableData && <p role="status" className="rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">Loading the saved timetable...</p>}
      {selectedDocumentId && !blocked && !isLoadingTimetableData && exams.length > 0 && <section aria-label="Uploaded timetable" className="rounded-3xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">Uploaded Timetable</p>
        <h2 className="mt-1 break-words text-xl font-bold text-slate-900 dark:text-white">{selectedTimetableFileName || 'Confirmed examination timetable'}</h2>
        <div className="mt-4">{renderConfirmedTimetableTable(exams, 'Confirmed examination subjects')}</div>
      </section>}
      {!showReviewPanel && savedDates}
      {!isTriageLocked && !!plannerWindow?.remaining && (showPreferences || !hasGeneratedStudyPlan) && exams.length > 0 && <div ref={preferencesFormRef}>{studyPlanPreferences}</div>}
      {!showReviewPanel && exams.length > 0 && (!showPreferences || isTriageLocked || !plannerWindow?.remaining) && <div ref={studyPlanRootRef} className="space-y-4">
        {generatedStudyPlanSection}
      </div>}

      {completionFeedbackDialog}
      {showReviewPanel && reviewRows.length > 0 && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="timetable-review-title">
        <section className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="timetable-review-title" className="text-xl font-bold text-slate-900 dark:text-white">Review Examination Timetable</h2>
              {pendingFile && <p className="mt-1 break-all text-sm text-slate-500">{pendingFile.name}</p>}
            </div>
            {!blockedReview && pendingFile && pendingDocumentId && <Button type="button" variant="outline" disabled={isAnalyzing}
              onClick={() => void analyzeTimetable(pendingFile, pendingDocumentId, false, pendingStorageReference, false, true)}>
              Re-extract original
            </Button>}
            <Button type="button" variant="secondary" onClick={() => setReviewRows((current) => [...current, buildBlankRow()])} leftIcon={<Plus className="h-4 w-4" />}>
              Add Subject
            </Button>
          </div>

          <ExamDateNotice rows={reviewRows} today={todayKey}/>
          <div className="mt-4 max-w-sm">
            <label htmlFor="exam-plan-semester" className="block text-sm font-semibold text-slate-700 dark:text-slate-200">Semester</label>
            <select id="exam-plan-semester" aria-invalid={!!semesterError} value={planSemester} onChange={(event) => { setPlanSemester(event.target.value); setSemesterError(''); }} className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800">
              <option value="">Select semester</option>
              {semesterOptions.map((semester) => <option key={semester} value={semester}>{semester}</option>)}
            </select>
            {semesterError && <p className="mt-1 text-sm text-rose-700 dark:text-rose-300">{semesterError}</p>}
          </div>

          {restoreNeeded && !blockedReview && <label className="block mt-3">Restore original document
            <input type="file" disabled={isAnalyzing} onChange={async event=>{
              const file=event.currentTarget.files?.[0];
              event.currentTarget.value='';
              if (!file || !user?.id || !pendingDocumentId) return;
              setIsAnalyzing(true);
              try {
                if (file.size>MAX_TIMETABLE_UPLOAD_SIZE || !await validateTimetableUploadFile(file)) throw new Error('WRONG_ORIGINAL');
                const verified=await verifyOriginal(supabase,user.id,pendingDocumentId,file,true);
                setPendingStorageReference({bucket:verified.bucket,path:verified.path});
                setPendingFile(file);
                setRestoreNeeded(false);
                setAnalysisNotice('');
              } catch (error) {
                setAnalysisNotice(error instanceof Error && error.message==='WRONG_ORIGINAL'
                  ? 'Choose the same original file. The selected file does not match.'
                  : 'Could not restore the original. Check your connection and account, then retry.');
              } finally {setIsAnalyzing(false);}
            }}/>
          </label>}
          {analysisNotice && <p className="mt-3 text-rose-600 dark:text-rose-300" role="alert">{analysisNotice}</p>}
          <div className="mt-5 space-y-3">

{reviewRows.map((row) => <article key={row.id} className={`rounded-xl border p-3 dark:border-slate-700 ${row.validationIssues.length || duplicateRowIds.has(row.id) ? 'border-amber-300 bg-amber-50/70 dark:bg-amber-950/20' : 'border-slate-200'}`}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Subject
                  <input aria-label="Subject (required)" aria-invalid={!isVisibleExamSubject(row.subject) || (row.confidence.subject || 0) < 0.65} value={row.subject} onChange={(event) => handleReviewChange(row.id, 'subject', event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800" />
                </label>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Subject code (optional)
                  <input value={row.subjectCode || ''} onChange={e=>handleReviewChange(row.id,'subjectCode',e.target.value)} className="mt-1 w-full rounded-lg border p-2 dark:border-slate-700 dark:bg-slate-800"/>
                </label>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Exam date
                  <input type="date" aria-label="Exam date (required)" aria-invalid={!normalizeDateValue(row.date) || (row.confidence.date || 0) < 0.65} value={normalizeDateValue(row.date)} onChange={(event) => handleReviewChange(row.id, 'date', event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800" />
                </label>
                {reviewPeriod?.status==='open' && <>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Difficulty Level
                  <select required aria-label={`Difficulty for ${row.subject || 'subject'}`} aria-invalid={!row.difficulty} value={row.difficulty} onChange={(event) => handleReviewChange(row.id, 'difficulty', event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
                    <option value="">Select difficulty</option><option value="Easy">Easy</option><option value="Medium">Medium</option><option value="Difficult">Difficult</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Preparation Level
                  <select required aria-label={`Preparation level for ${row.subject || 'subject'}`} aria-invalid={!row.preparationLevel} value={row.preparationLevel} onChange={(event) => handleReviewChange(row.id, 'preparationLevel', event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800">
                    <option value="">Select preparation</option><option value="Beginner">Beginner</option><option value="Intermediate">Intermediate</option><option value="Well Prepared">Well Prepared</option>
                  </select>
                </label>
                </>}
              </div>
              {row.date && !manual && (row.confidence.date || 0)<0.65 && <p className="mt-2 text-sm">Check the day and month against the original. This date may be ambiguous.</p>}
              {row.date && Number(row.date.slice(0,4))>Number(todayKey.slice(0,4))+1 && <p className="mt-2 text-sm">Check the examination year before confirming.</p>}
              {(row.validationIssues.length > 0 || duplicateRowIds.has(row.id) || !isVisibleExamSubject(row.subject) || !normalizeDateValue(row.date)) && <p className="mt-2 text-xs text-amber-800 dark:text-amber-200">
                {row.validationIssues.length > 0 ? getRowValidationReasons(row.validationIssues).join(' ') : duplicateRowIds.has(row.id) ? 'Possible duplicate examination; verify this row.' : 'Enter a subject and exam date.'}
              </p>}
              <button type="button" aria-label={`Remove ${row.subject || 'examination'}`} disabled={reviewRows.length===1} onClick={() => setReviewRows((current) => current.filter((item) => item.id !== row.id))} className="mt-2 rounded-lg p-2 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30">
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </button>
            </article>)}
          </div>

          {needsReview && !blockedReview && <label className="mt-4 block text-sm">
            <input type="checkbox" checked={reviewedDates===reviewKey} onChange={e=>setReviewedDates(e.target.checked?reviewKey:'')}/> I checked every day, month and year against the original. The first examination must be in the future.
          </label>}
          <div className="mt-6 flex justify-end gap-3">
            <Button variant="outline" onClick={() => { setShowReviewPanel(false); setReviewRows([]); setManual(false); setAnalysisNotice(''); }}>Cancel</Button>
            {!blockedReview && <Button variant="primary" disabled={needsReview && reviewedDates!==reviewKey} onClick={handleConfirmTimetable} isLoading={isAnalyzing}>Confirm timetable</Button>}
          </div>
        </section>
      </div>}

      {replacePrompt && pendingFile && <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true" aria-labelledby="replace-timetable-title">
        <section className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl dark:bg-slate-900">
          <h2 id="replace-timetable-title" className="text-lg font-bold text-slate-900 dark:text-white">Replace your existing exam timetable?</h2>
          <div className="mt-4 flex justify-end gap-3">
            <Button variant="outline" onClick={() => { setReplacePrompt(false); setPendingFile(null); setPendingDocumentId(null); setPendingStorageReference(null); }}>Cancel</Button>
            <Button variant="primary" onClick={async () => {
              setReplacePrompt(false);
              await analyzeTimetable(pendingFile, pendingDocumentId || crypto.randomUUID());
            }}>Continue</Button>
          </div>
        </section>
      </div>}
    </div>;
  }

  return null;
};

function getStudyPlanCandidateErrors(tasks: StudyTask[], exams: Exam[], firstStudyDateKey: string, uncoveredExamIds: string[]): string[] {
  if (!tasks.length) return ['The timetable contains no study tasks.'];
  const errors = [
    ...validateDailySubjectLimit(tasks, firstStudyDateKey, exams),
    ...findInvalidScheduledStudySessions(tasks, exams, firstStudyDateKey).map((issue) => `${issue.taskId}: ${issue.reason}`),
  ];
  if (hasStaleAllocation(exams, tasks)) errors.push('Preferences changed during generation.');
  if (new Set(tasks.map(t => t.id)).size !== tasks.length) errors.push('Duplicate study session identifier.');
  {
    const scheduledSubjects = new Set(tasks.filter(task => task.status !== 'missed' && task.scheduled !== false)
      .map(task => normalizeExamSubjectKey(task.subject)));
    const missing = exams.filter((exam) => !exam.completed && exam.date > firstStudyDateKey
      && !scheduledSubjects.has(normalizeExamSubjectKey(exam.subject)) && !uncoveredExamIds.includes(exam.id));
    errors.push(...missing.map((exam) => `Missing eligible subject: examId=${exam.id}, subject="${exam.subject}".`));
  }
  return [...new Set(errors)];
}
