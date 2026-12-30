const normalizeSubjectKey = (value) => String(value || '')
  .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
  .replace(/\u00A0/g, ' ')
  .trim()
  .replace(/\s+/g, ' ')
  .toLocaleLowerCase()
  .replace(/[^a-z0-9]/g, '');

const isTimetableHeading = (value) => {
  const normalized = normalizeSubjectKey(value);
  const text = String(value || '').trim().toLowerCase();
  return !normalized
    || /^(?:date|time|datetime|subject|subjectname|course|coursename|coursecode|subjectcode|paper|papername|venue|room|hall|branch|department|semester|examtype|timetable|examtimetable|examinationtimetable|schedule|examinationschedule|datewiseschedule|datewiseexaminationschedule|instructions?|note|important)$/.test(normalized)
    || /^(?:(?:exam|examination) )?(?:time ?table|schedule|calendar)(?: of (?:exams?|examinations?))?$/.test(text)
    || /^(?:instructions?|note|important)\b/.test(text)
    || /^page\d+(?:of\d+)?$/.test(normalized);
};

export const isExcludedTimetableSubject = (value) => {
  const subject = String(value || '').replace(/\s+/g, ' ').trim();
  return /\byoga\b/i.test(subject)
    || /\bsports?\b/i.test(subject)
    || /\bphysical\s+education\b/i.test(subject)
    || /\bevs\b/i.test(subject)
    || /\benvironmental\s+(?:studies|science)\b/i.test(subject);
};

const toSubject = (row) => ({
  subject: String(row?.subject || row?.subjectName || '').replace(/\s+/g, ' ').trim(),
  subjectCode: String(row?.subject_code || row?.subjectCode || row?.courseCode || '').trim(),
});

export function getTimetableDocumentSubjects(extractedRows, persistedExams) {
  const extracted = (Array.isArray(extractedRows) ? extractedRows : []).map(toSubject);
  const validExtracted = extracted.filter((row) => !isTimetableHeading(row.subject) && !isExcludedTimetableSubject(row.subject));
  const fallback = (Array.isArray(persistedExams) ? persistedExams : []).map(toSubject);
  const candidates = validExtracted.length
    ? validExtracted
    : fallback.filter((row) => !isTimetableHeading(row.subject) && !isExcludedTimetableSubject(row.subject));

  const unique = new Map();
  for (const candidate of candidates) {
    const key = normalizeSubjectKey(candidate.subject);
    if (!key || !/[\p{L}\p{N}]/u.test(candidate.subject)) continue;
    const existing = unique.get(key);
    if (!existing) unique.set(key, candidate);
    else if (!existing.subjectCode && candidate.subjectCode) existing.subjectCode = candidate.subjectCode;
  }
  return [...unique.values()];
}

export function partitionTimetableCards(cards) {
  const uploaded = [];
  const pendingCleanup = [];
  for (const card of cards) {
    if (card.deletionRequestedAt) pendingCleanup.push(card);
    else uploaded.push(card);
  }
  return { uploaded, pendingCleanup };
}
