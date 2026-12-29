const DATE_PATTERN = /\b(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{4})\b/gi;
const AMBIGUOUS_NUMERIC_DATE_PATTERN = /\b\d{1,2}[./-]\d{1,2}[./-]\d{2}\b/g;
const SINGLE_TIME_PATTERN = /(?:\b(?:[01]?\d|2[0-3])[:.]\d{2}(?:\s*(?:a\.?m\.?|p\.?m\.?))?|\b(?:0?[1-9]|1[0-2])\s*(?:a\.?m\.?|p\.?m\.?))/gi;
const COURSE_CODE_PATTERN = /\b(?=[A-Z0-9./-]*\d)[A-Z]{1,8}[-/]?[A-Z0-9]{2,}(?:[-/][A-Z0-9]+)*\b/gi;

const normalizeOcrDate = (value) => {
  const raw = value.trim().replace(/\s+/g, ' ');
  const numericCandidate = raw.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
  const numeric = numericCandidate.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    const year = Number(numeric[3]);
    return makeIsoDate(year, month, day);
  }
  const iso = numericCandidate.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/);
  if (iso) return makeIsoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const textual = raw.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/i)
    || raw.match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})$/i);
  if (textual) {
    const day = /^\d/.test(textual[1]) ? Number(textual[1]) : Number(textual[2]);
    const monthName = /^\d/.test(textual[1]) ? textual[2] : textual[1];
    const year = Number(textual[3]);
    const month = new Date(`${monthName} 1, ${year}`).getMonth() + 1;
    return makeIsoDate(year, month, day);
  }
  return '';
};

const makeIsoDate = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return date.toISOString().slice(0, 10);
};

const findDateTokens = (text) => {
  const matches = [...text.matchAll(DATE_PATTERN)];
  return matches.map((match) => ({ value: normalizeOcrDate(match[0]), raw: match[0], index: match.index }));
};

const findDates = (text) => findDateTokens(text).filter((item) => item.value);

const normalizeTime = (value) => value.replace(/\./g, ':').replace(/\s+/g, ' ').trim().toUpperCase();

const findTimeRanges = (text) => {
  let withoutDates = text;
  for (const date of findDates(text)) withoutDates = withoutDates.replace(date.raw, ' ');
  withoutDates = withoutDates.replace(AMBIGUOUS_NUMERIC_DATE_PATTERN, ' ');
  for (const code of withoutDates.matchAll(COURSE_CODE_PATTERN)) {
    if (!/^(?:AM|PM)[/-]\d/i.test(code[0])) withoutDates = withoutDates.replace(code[0], ' ');
  }
  const matches = [...withoutDates.matchAll(SINGLE_TIME_PATTERN)];
  const times = [];
  for (let index = 0; index < matches.length; index += 1) {
    const current = matches[index];
    const next = matches[index + 1];
    const separator = next ? withoutDates.slice(current.index + current[0].length, next.index) : '';
    if (next && /^\s*(?:-|–|—|to)\s*$/i.test(separator)) {
      times.push({ startTime: normalizeTime(current[0]), endTime: normalizeTime(next[0]), raw: current[0] + separator + next[0] });
      index += 1;
    } else {
      times.push({ startTime: normalizeTime(current[0]), endTime: '', raw: current[0] });
    }
  }
  return times;
};

const splitCells = (line) => {
  if (line.includes('|')) return line.split('|').map((cell) => cell.trim());
  if (line.includes('\t')) return line.split('\t').map((cell) => cell.trim());
  if (/\s{2,}/.test(line)) return line.split(/\s{2,}/).map((cell) => cell.trim());
  return [line.trim()];
};

const headerType = (value) => {
  const text = value.toLowerCase().replace(/[^a-z ]/g, ' ').trim();
  const compact = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (['datetime', 'examdatetime', 'examinationdatetime', 'dateandtime', 'examdateandtime', 'examinationdateandtime'].includes(compact)) return 'date';
  if (['subject', 'subjectname', 'subjecttitle', 'course', 'coursename', 'coursetitle', 'paper', 'papername', 'papertitle'].includes(compact)) return 'subject';
  if (['subjectcode', 'coursecode', 'papercode', 'courseno', 'paperno'].includes(compact)) return 'code';
  if (['venue', 'room', 'hall', 'location', 'centre', 'center'].includes(compact)) return 'venue';
  if (['department', 'departmentname', 'branch', 'programme', 'program', 'stream'].includes(compact)) return 'branch';
  if (['semester', 'sem'].includes(compact)) return 'semester';
  if (['examtype', 'type'].includes(compact)) return 'examType';
  if (/^(?:(?:exam|examination) date|date|date of (?:exam|examination)|day and date)$/.test(text)) return 'date';
  if (/^(?:(?:exam )?subject|(?:subject|course|paper)(?: name| title)?|name of (?:subject|course|paper))$/.test(text)) return 'subject';
  if (/^(?:(?:subject|course|paper) code|code|course no|paper no)$/.test(text)) return 'code';
  if (/^(?:start|starting|from)(?: time)?$/.test(text)) return 'startTime';
  if (/^(?:end|ending|to)(?: time)?$/.test(text)) return 'endTime';
  if (/^(?:time|exam time|session|morning|afternoon|evening|forenoon)$/.test(text) || findTimeRanges(value).length) return 'time';
  if (/^(?:venue|room|hall|location|centre|center)$/.test(text)) return 'venue';
  if (/^(?:branch|stream|programme|program|department|department name)$/.test(text)) return 'branch';
  if (/^(?:semester|sem)$/.test(text)) return 'semester';
  if (/^(?:type|exam type)$/.test(text)) return 'examType';
  return '';
};

const isHeaderLine = (cells) => {
  const labels = cells
    .filter((cell) => !findDates(cell).length && !findTimeRanges(cell).length)
    .map(headerType)
    .filter(Boolean);
  const hasTimeSlots = cells.some((cell) => findTimeRanges(cell).length > 0);
  return labels.length >= 2 || (hasTimeSlots && (labels.includes('date') || labels.includes('subject')));
};

const isNonExamText = (value) => {
  const text = value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const compact = text.replace(/\s/g, '');
  if (['date', 'time', 'datetime', 'dateandtime', 'subject', 'subjectname', 'course', 'coursename', 'paper', 'papername', 'coursecode', 'papercode', 'subjectcode', 'venue', 'room', 'hall', 'department', 'branch'].includes(compact)) return true;
  return !text
    || /^(?:exam(?:ination)? timetable|date wise examination schedule|date wise schedule|time table|timetable|schedule of examinations?)$/.test(text)
    || /\b(?:exam|examination|date wise)\b.{0,40}\b(?:timetable|time table|schedule|calendar)\b/.test(text)
    || /^(?:(?:review|enter|required|missing) )?(?:exam )?(?:date|day|subject|subject name|course|paper|time|session|venue|room|hall|course code|paper code|subject code)(?: and (?:date|time|subject|course|paper|code))*$/.test(text)
    || /^(?:page )?\d+(?: of \d+)?$/.test(text)
    || /^(?:instructions?|note|important|continued|contd)\b/.test(text);
};

const cleanSubject = (value) => value
  .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
  .replace(/\u00A0/g, ' ')
  .replace(/[|]+/g, ' ')
  .replace(/^[\s,:;|]+|[\s,:;|]+$/g, '')
  .replace(/\s{2,}/g, ' ')
  .trim()
  // Empty trailing parentheses are extraction artifacts; keep meaningful ones.
  .replace(/(?:\s*\(\s*\)\s*)+$/, '')
  .trim();

const isCourseCodeOnly = (value) => {
  const subject = cleanSubject(value);
  const code = subject.match(COURSE_CODE_PATTERN)?.[0] || '';
  return !!code && code.toLowerCase() === subject.toLowerCase();
};

const makeRow = ({ date, subject, courseCode, venue, examType, sourceType, confidence }) => ({
  date: date || '',
  subject: subject ? cleanSubject(subject) : '',
  subjectCode: courseCode || '',
  venue: venue || '',
  examType: examType || '',
  sourceType: sourceType || '',
  confidence: {
    date: date ? confidence : 0,
    subject: subject ? confidence : 0,
    subjectCode: courseCode ? confidence : 0,
    venue: venue ? confidence : 0,
  },
});

const extractUnstructuredRow = (line, inheritedDate, sourceType) => {
  const dateTokens = [
    ...findDateTokens(line),
    ...[...line.matchAll(AMBIGUOUS_NUMERIC_DATE_PATTERN)].map((match) => ({ value: '', raw: match[0], index: match.index })),
  ];
  const validDates = dateTokens.filter((item) => item.value);
  const date = validDates[0]?.value || inheritedDate || '';
  const times = findTimeRanges(line);
  let remainder = line;
  for (const item of dateTokens) remainder = remainder.replace(item.raw, ' ');
  for (const item of times) remainder = remainder.replace(item.raw, ' ');

  const codeMatch = remainder.match(COURSE_CODE_PATTERN);
  const courseCode = codeMatch?.[0] || '';
  if (courseCode) remainder = remainder.replace(courseCode, ' ');
  const venueMatch = remainder.match(/\b((?:venue|room|hall|location|centre|center)\s*[:=-]?\s*[^|,;]+)/i);
  const venue = venueMatch?.[1]?.trim() || '';
  if (venueMatch) remainder = remainder.replace(venueMatch[0], ' ');
  const branchMatch = remainder.match(/\b((?:branch|department)\s*[:=-]?\s*[^|,;]+)/i);
  if (branchMatch) remainder = remainder.replace(branchMatch[0], ' ');
  const subject = remainder
    .replace(/^[\s|]*(?:(?:exam )?date|day|time|subject|course|paper)\s*[:=-]\s*/i, ' ')
    .replace(/[|]+/g, ' ')
    .replace(/^[\s,:;–—-]+|[\s,:;–—-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if ((!subject && !courseCode) || isNonExamText(subject) || (!date && !courseCode && !times.length)) return null;
  return makeRow({
    date,
    subject,
    courseCode,
    venue,
    sourceType,
    confidence: validDates.length || inheritedDate ? 0.62 : 0.42,
  });
};

export function parseTimetableText(input) {
  if (typeof input !== 'string' || !input.trim()) return [];
  const rawLines = input
    .replace(/\r/g, '\n')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[‐‑‒–—]/g, '-')
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const logicalLines = rawLines;
  const repeatedLines = new Map();
  logicalLines.forEach((line) => repeatedLines.set(line.toLowerCase().replace(/\s+/g, ' '), (repeatedLines.get(line.toLowerCase().replace(/\s+/g, ' ')) || 0) + 1));

  const rows = [];
  let headers = null;
  let inheritedDate = '';
  let dateColumns = null;
  let documentRegion = '';

  for (const line of logicalLines) {
    const normalizedLine = line.toLowerCase().replace(/\s+/g, ' ');
    if (line === '=== TABLE ===') {
      documentRegion = 'table';
      headers = null;
      inheritedDate = '';
      dateColumns = null;
      continue;
    }
    if (line === '=== PARAGRAPH ===') {
      documentRegion = 'paragraph';
      headers = null;
      inheritedDate = '';
      dateColumns = null;
      continue;
    }
    if (line.startsWith('=== PAGE ')) {
      inheritedDate = '';
      continue;
    }
    if (repeatedLines.get(normalizedLine) > 1 && headers && isHeaderLine(splitCells(line))) continue;
    const cells = splitCells(line);
    const lineDates = findDates(line);
    if (!lineDates.length && isHeaderLine(cells)) {
      headers = cells.map(headerType);
      const headerTimes = cells.map((cell) => findTimeRanges(cell)[0] || (/\b(morning|afternoon|evening|forenoon)\b/i.test(cell) ? { startTime: cell.trim(), endTime: '' } : null));
      headers.headerTimes = headerTimes;
      continue;
    }

    const cellDates = cells.map((cell) => findDates(cell)[0]?.value || '');
    if (cellDates.filter(Boolean).length > 1) {
      dateColumns = cellDates;
      continue;
    }

    if (lineDates.length) inheritedDate = lineDates[0].value;
    if (headers) {
      const subjectIndexes = headers.map((type, index) => type === 'subject' ? index : -1).filter((index) => index >= 0);
      const omittedColumns = new Set();
      const dateHeaderIndex = headers.indexOf('date');
      if (dateHeaderIndex >= 0 && !lineDates.length && inheritedDate) omittedColumns.add(dateHeaderIndex);
      if (subjectIndexes.length) {
        headers.headerTimes?.forEach((headerTime, index) => {
          if (headerTime && headers[index] === 'time') omittedColumns.add(index);
        });
      }
      const dataCells = omittedColumns.size && cells.length === headers.length - omittedColumns.size
        ? headers.map((_, index) => (omittedColumns.has(index) ? '' : cells[index - [...omittedColumns].filter((column) => column < index).length] || ''))
        : cells;
      const dateIndex = headers.indexOf('date');
      const rowDate = (dateIndex >= 0 ? findDates(dataCells[dateIndex] || '')[0]?.value : '') || lineDates[0]?.value || inheritedDate;
      if (rowDate && lineDates.length) inheritedDate = rowDate;
      const slotIndexes = subjectIndexes.length
        ? subjectIndexes
        : headers.map((type, index) => ['time', 'startTime', 'endTime'].includes(type) && headers.headerTimes?.[index] ? index : -1).filter((index) => index >= 0);
      for (const subjectIndex of slotIndexes) {
        const subject = (dataCells[subjectIndex] || '').trim();
        if (subject && ((subjectIndexes.length && headerType(subject)) || isNonExamText(subject) || findDates(subject).length)) continue;
        if (isCourseCodeOnly(subject)) continue;
        const codeIndex = headers.indexOf('code');
        const venueIndex = headers.indexOf('venue');
        const semesterIndex = headers.indexOf('semester');
        const typeIndex = headers.indexOf('examType');
        const hasUnmappedNeighbor = headers.some((type, index) => index > subjectIndex && !type && !!String(dataCells[index] || '').trim());
        const code = codeIndex >= 0 ? dataCells[codeIndex] || '' : (subject.match(COURSE_CODE_PATTERN)?.[0] || '');
        const date = dateColumns?.[subjectIndex] || rowDate;
        // A code/date without subject text is not an exam row.
        if (!cleanSubject(code && subject.includes(code) ? subject.replace(code, '') : subject)) continue;
        rows.push(makeRow({
          date,
          subject: cleanSubject(code && subject.includes(code) ? subject.replace(code, '') : subject),
          courseCode: code,
          venue: venueIndex >= 0 ? dataCells[venueIndex] || '' : '',
          semester: semesterIndex >= 0 ? dataCells[semesterIndex] || '' : '',
          examType: typeIndex >= 0 ? dataCells[typeIndex] || '' : '',
          sourceType: 'table',
          confidence: subjectIndexes.length && headers.includes('date') && !hasUnmappedNeighbor ? 0.9 : hasUnmappedNeighbor ? 0.55 : 0.72,
        }));
        // Unlabeled adjacent text is ambiguous: keep it as a separate editable
        // candidate instead of silently merging it into the subject name.
        if (subjectIndexes.length === 1) {
          for (let index = subjectIndex + 1; index < headers.length; index += 1) {
            const candidate = String(dataCells[index] || '').trim();
            const isHeading = isNonExamText(candidate);
            const hasDate = findDates(candidate).length > 0;
            const hasTime = findTimeRanges(candidate).length > 0;
            const isCode = isCourseCodeOnly(candidate);
            if (headers[index] || !candidate || isHeading || hasDate || hasTime || isCode) continue;
            rows.push(makeRow({
              date,
              subject: candidate,
              courseCode: '',
              venue: '',
              examType: '',
              sourceType: 'table',
              confidence: 0.55,
            }));
          }
        }
      }
      continue;
    }

    if (dateColumns) {
      for (let index = 0; index < cells.length; index += 1) {
        const subject = cells[index];
        const date = dateColumns[index];
        if (!subject || findDates(subject).length || isNonExamText(subject) || isCourseCodeOnly(subject)) continue;
        const code = subject.match(COURSE_CODE_PATTERN)?.[0] || '';
        if (subject.length < 3 && !code) continue;
        rows.push(makeRow({ date, subject, courseCode: code, sourceType: 'table', confidence: 0.58 }));
      }
      continue;
    }

    const row = extractUnstructuredRow(line, documentRegion === 'table' && headers?.includes('date') ? inheritedDate : '', documentRegion);
    if (row) rows.push(row);
  }

  const candidates = rows.filter((row) => /[\p{L}\p{N}]/u.test(cleanSubject(row.subject))
    && !isNonExamText(row.subject));
  const uniqueCandidates = new Map();
  for (const row of candidates) {
    const key = [row.date, row.subject, row.subjectCode, row.venue]
      .map((value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase())
      .join('|');
    if (!uniqueCandidates.has(key)) uniqueCandidates.set(key, row);
  }
  return [...uniqueCandidates.values()];
}
