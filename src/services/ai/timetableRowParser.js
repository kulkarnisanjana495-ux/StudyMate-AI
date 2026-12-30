const DATE_PATTERNS = [
  /\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/,
  /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/,
  /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})[,. ]+?(\d{4})\b/i,
  /\b([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})\b/i,
  /\b(\d{1,2})[\/-]([A-Za-z]{3,9})[\/-](\d{4})\b/i,
];

const MONTHS = new Map([
  ['jan', 1], ['january', 1], ['feb', 2], ['february', 2], ['mar', 3], ['march', 3],
  ['apr', 4], ['april', 4], ['may', 5], ['jun', 6], ['june', 6], ['jul', 7],
  ['july', 7], ['aug', 8], ['august', 8], ['sep', 9], ['sept', 9], ['september', 9],
  ['oct', 10], ['october', 10], ['nov', 11], ['november', 11], ['dec', 12], ['december', 12],
]);

const TIME_TOKEN = String.raw`(?:[01]?\d|2[0-3])(?:(?::|\.)(?:[0-5]\d))?\s*(?:a\.?m\.?|p\.?m\.?)?`;
const TIME_RANGE = new RegExp(String.raw`\b(${TIME_TOKEN})\s*(?:-|\u2013|\u2014|\bto\b)\s*(${TIME_TOKEN})(?![\d:.])`, 'i');
const SINGLE_TIME = new RegExp(String.raw`\b${TIME_TOKEN}(?![\d:.])`, 'i');
const COURSE_CODE = /\b[A-Z]{2,}[A-Z0-9-]*\d{2,}[A-Z0-9]*\b/i;
const HEADER_WORDS = /\b(?:date|time|slot|subject|course|paper|department|branch|start|end)\b/i;

const isoDate = (yearValue, monthValue, dayValue) => {
  const year = Number(yearValue);
  const month = Number(monthValue);
  const day = Number(dayValue);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return date.toISOString().slice(0, 10);
};

const findDate = (value) => {
  const text = String(value || '');
  const iso = text.match(DATE_PATTERNS[0]);
  if (iso) return isoDate(iso[1], iso[2], iso[3]);

  const numeric = text.match(DATE_PATTERNS[1]);
  if (numeric) return isoDate(numeric[3], numeric[2], numeric[1]);

  const named = text.match(DATE_PATTERNS[2]);
  if (named) {
    const month = MONTHS.get(named[2].toLocaleLowerCase());
    return month ? isoDate(named[3], month, named[1]) : '';
  }
  const monthFirst = text.match(DATE_PATTERNS[3]);
  if (monthFirst) {
    const month = MONTHS.get(monthFirst[1].toLocaleLowerCase());
    return month ? isoDate(monthFirst[3], month, monthFirst[2]) : '';
  }
  const slashNamed = text.match(DATE_PATTERNS[4]);
  if (slashNamed) {
    const month = MONTHS.get(slashNamed[2].toLocaleLowerCase());
    return month ? isoDate(slashNamed[3], month, slashNamed[1]) : '';
  }
  return '';
};

const findTimeRange = (value) => {
  const match = String(value || '').match(TIME_RANGE);
  return match ? { startTime: match[1].trim(), endTime: match[2].trim() } : null;
};

const validateRow = (row) => {
  const issues = [];
  if (!row.subject) issues.push('missing_subject');
  if (!row.date) issues.push('missing_or_invalid_exam_date');
  return issues;
};

const cleanSubject = (value) => {
  const original = String(value || '').replace(/\s+/g, ' ').trim();
  const code = original.match(COURSE_CODE)?.[0] || '';
  const subject = original
    .replace(DATE_PATTERNS[0], ' ')
    .replace(DATE_PATTERNS[1], ' ')
    .replace(DATE_PATTERNS[2], ' ')
    .replace(DATE_PATTERNS[3], ' ')
    .replace(DATE_PATTERNS[4], ' ')
    .replace(TIME_RANGE, ' ')
    .replace(SINGLE_TIME, ' ')
    .replace(COURSE_CODE, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\b(?:subject|course|paper|exam|date|time|slot|department|branch)\s*[:=]\s*/gi, ' ')
    .replace(/^[\s\d.)#-]+|[\s\d.)#-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { subject, subjectCode: code };
};

const splitCells = (line) => {
  if (line.includes('|')) return line.split('|').map((cell) => cell.trim());
  if (line.includes('\t')) return line.split(/\t+/).map((cell) => cell.trim());
  return [line.trim()];
};

const headerFor = (cells) => {
  const findIndex = (pattern) => cells.findIndex((cell) => pattern.test(cell));
  return {
    slots: cells.map(cell => findTimeRange(cell) ? cell : ""),
    date: findIndex(/\bdate\b/i),
    subject: cells.findIndex(cell => /\b(?:subject|paper|course name|course title)\b/i.test(cell) && !/\bcode\b/i.test(cell)),
    code: findIndex(/\b(?:course|subject)\s*code\b|\bcode\b/i),
    time: findIndex(/\btime\b|\bslot\b/i),
    start: findIndex(/\bstart\b/i),
    end: findIndex(/\bend\b/i),
    department: findIndex(/\bdepartment\b|\bbranch\b/i),
  };
};

const looksLikeHeader = (cells) => cells.some((cell) => HEADER_WORDS.test(cell))
  && !cells.some((cell) => findDate(cell));

const extractRowsFromLine = (line, header, inheritedDate = '', allowCandidateWithoutDate = false) => {
  const cells = splitCells(line);
  if (!cells.length || looksLikeHeader(cells)) return [];

  const dateCellIndex = header?.date >= 0
    ? header.date
    : cells.findIndex((cell) => findDate(cell));
  const dateCell = dateCellIndex >= 0 ? String(cells[dateCellIndex] || '').trim() : '';
  const numeric=(dateCell || line).match(DATE_PATTERNS[1]);
  const ambiguous=numeric && Number(numeric[1])<=12 && Number(numeric[2])<=12 && Number(numeric[1])!==Number(numeric[2]);
  const date = findDate(dateCell) || findDate(line) || (!dateCell ? inheritedDate : '');

  const subjectIndexes = header?.subject >= 0
    ? [header.subject]
    : cells.map((_cell, index) => index).filter((index) => {
      if (index === dateCellIndex || index === header?.code || index === header?.time
        || index === header?.start || index === header?.end || index === header?.department) return false;
      const cell = cells[index];
      const codeMatch = cell.match(COURSE_CODE);
      const codeOnly = !!codeMatch && !cell.replace(COURSE_CODE, '').replace(/[\s()[\]]/g, '');
      return !findDate(cell) && !findTimeRange(cell) && !SINGLE_TIME.test(cell)
        && !codeOnly
        && !/^(?:\d+|[.)-]+)$/.test(cell.trim());
    });

  // Without a table structure, a free-standing paragraph may be a heading or
  // note rather than an examination row. Keep ambiguous rows only when the
  // detected table/header gives us a subject cell or another structural clue.
  if (!date && !allowCandidateWithoutDate && (header?.subject ?? -1) < 0
    && cells.length < 2 && !COURSE_CODE.test(line)) return [];

  const standaloneCourseCode = cells.find((cell) => COURSE_CODE.test(cell.trim()))?.match(COURSE_CODE)?.[0] || '';
  const entries = [];
  for (const index of subjectIndexes) {
    const cell = cells[index] || '';
    const { subject, subjectCode: inlineCode } = cleanSubject(cell);
    if (!subject) continue;

    const explicitCode = header?.code >= 0 ? cells[header.code] || '' : '';
    const courseCode = explicitCode.match(COURSE_CODE)?.[0] || inlineCode
      || (subjectIndexes.length === 1 ? standaloneCourseCode : '');
    const timeCells = header?.start >= 0 || header?.end >= 0
      ? [cells[header.start], cells[header.end]]
      : header?.time >= 0 && header.time !== dateCellIndex
        ? [cells[header.time]]
        : cells.filter((value, i) => i !== dateCellIndex && i !== index && /^(?:\d{1,2}:\d{2}|\d{1,2}\s*[ap]m)/i.test(value));
    const examTime = header?.slots[index] || timeCells.filter(value =>
      value && !findDate(value) && /\b\d{1,2}(?:[.:]\d{2}|\s*[ap]\.?m)/i.test(value)
    ).join(' - ');
    const row = {
      subject,
      subjectCode: courseCode,
      ...(examTime ? { examTime } : {}),
      date,
      confidence: { subject: 0.9, date: !date ? 0 : ambiguous ? 0.5 : 0.95 },
    };
    const validationIssues = validateRow(row);
    if (validationIssues.length) row.validationIssues = validationIssues;
    entries.push(row);
  }
  if (!entries.length && header?.subject >= 0 && date) {
    const row = {
      subject: '',
      subjectCode: '',
      date,
      confidence: { subject: 0, date: !date ? 0 : ambiguous ? 0.5 : 0.95 },
    };
    row.validationIssues = validateRow(row);
    entries.push(row);
  }
  return entries;
};

export function extractTimetableRowsFromText(text) {
  const entries = new Map();
  let inTable = false;
  let header = null;
  let lastExplicitDate = '';
  let lastDateColumn = -1;

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^===\s*TABLE\s*===$/i.test(line)) {
      inTable = true;
      header = null;
      lastExplicitDate = '';
      lastDateColumn = -1;
      continue;
    }
    if (/^=== PAGE \d+ ===$/.test(line)) {
      header = null;
      inTable = false;
      lastExplicitDate = '';
      lastDateColumn = -1;
      continue;
    }
    if (/^===\s*PARAGRAPH\s*===$/i.test(line)) {
      inTable = false;
      header = null;
      lastExplicitDate = '';
      lastDateColumn = -1;
      continue;
    }

    const cells = splitCells(line);
    if (looksLikeHeader(cells) && (inTable || cells.length > 1)) {
      header = headerFor(cells);
      continue;
    }
    const cellsForDate = splitCells(line);
    const detectedDateColumn = header?.date >= 0
      ? header.date
      : cellsForDate.findIndex((cell) => findDate(cell));
    const currentDateColumn = detectedDateColumn >= 0
      ? detectedDateColumn
      : (inTable && lastDateColumn >= 0 && !String(cellsForDate[lastDateColumn] || '').trim()
        ? lastDateColumn
        : detectedDateColumn);
    const explicitDate = currentDateColumn >= 0 ? findDate(cellsForDate[currentDateColumn]) : '';
    const inheritedDate = inTable && lastExplicitDate && lastDateColumn >= 0
      && currentDateColumn === lastDateColumn
      && !String(cellsForDate[currentDateColumn] || '').trim()
      ? lastExplicitDate
      : '';
    const rows = extractRowsFromLine(line, header, inheritedDate, inTable);
    if (explicitDate && inTable) {
      lastExplicitDate = explicitDate;
      lastDateColumn = currentDateColumn;
    } else if (inTable && currentDateColumn >= 0 && String(cellsForDate[currentDateColumn] || '').trim()) {
      // A different non-empty date cell starts a new group; if it is not a
      // recognized date, do not carry the previous value into later rows.
      lastExplicitDate = '';
      lastDateColumn = currentDateColumn;
    }
    for (const row of rows) {
      const baseKey = [row.subject, row.date].map((part) => part.toLocaleLowerCase()).join('|');
      const codeKey = `${baseKey}|${row.subjectCode.toLocaleLowerCase()}`;
      const baseEntry = entries.get(baseKey);
      const existingKey = entries.has(codeKey) ? codeKey
        : baseEntry && (!row.subjectCode || !baseEntry.subjectCode || baseEntry.subjectCode === row.subjectCode)
          ? baseKey
          : !row.subjectCode
            ? [...entries.keys()].find((key) => key.startsWith(`${baseKey}|`)) || null
            : null;
      const existing = existingKey ? entries.get(existingKey) : null;
      if (!existing) entries.set(row.subjectCode ? codeKey : baseKey, row);
      else {
        entries.set(existingKey, {
          ...existing,
          subjectCode: existing.subjectCode || row.subjectCode,
        });
      }
    }
  }
  return [...entries.values()];
}
