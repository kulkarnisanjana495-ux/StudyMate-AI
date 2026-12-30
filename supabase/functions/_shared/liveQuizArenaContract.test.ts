import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isLiveQuizUsnMatch,
  isValidLiveQuizJoinCode,
  extractLiveQuizJoinCode,
  matchesLiveQuizAudience,
  normalizeLiveQuizJoinCode,
  parseLiveQuizDraftInput,
  parseLiveQuizStudentProvisionInput,
  generateThreeSecretOptions,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  normalizeAdminSecretCode,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  getDepartmentShortcut,
  hashAdminCode,
  generateAdminSalt,
  parseStudentSubmitAcademicRequestInput,
  parseAdminApproveStudentRequestInput,
  parseAdminRejectStudentRequestInput,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
} from './liveQuizArenaContract.ts';

const draft = {
  college_id: 'college-a',
  title: 'Data Structures Midterm',
  description: 'Core structures assessment',
  subject: 'Computer Science',
  instructions: 'Choose one answer per question.',
  audience: {
    departments: ['Computer Science'],
    years: ['2nd Year'],
    branches: ['CSE', 'AI & ML'],
    divisions: ['A', 'B'],
    semesters: ['3rd Semester'],
  },
  attempt_duration_minutes: 45,
  scheduled_start_at: '2026-11-20T09:00:00.000Z',
  scheduled_end_at: '2026-11-20T11:00:00.000Z',
  total_marks: 30,
  question_count: 15,
  marks_per_question: 2,
  negative_marking: true,
  negative_marks: 0.25,
  result_release: 'after_quiz',
  shuffle_options: false,
};

test('parses valid quiz drafts and retains multiple audience selections', () => {
  const result = parseLiveQuizDraftInput(draft);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value.audience.branches, ['CSE', 'AI & ML']);
  assert.deepEqual(result.value.audience.divisions, ['A', 'B']);
  assert.equal(result.value.answer_feedback_release, 'after_attempt');
});

test('parses an explicit question feedback release policy and rejects invalid values', () => {
  const immediate = parseLiveQuizDraftInput({ ...draft, answer_feedback_release: 'immediate' });
  assert.equal(immediate.ok, true);
  if (immediate.ok) assert.equal(immediate.value.answer_feedback_release, 'immediate');
  assert.equal(parseLiveQuizDraftInput({ ...draft, answer_feedback_release: 'before_submission' }).ok, false);
});

test('accepts flexible total_marks and valid start_mode, rejects invalid marks or start_mode', () => {
  const result = parseLiveQuizDraftInput({ ...draft, total_marks: 29, start_mode: 'auto' });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.total_marks, 29);
    assert.equal(result.value.start_mode, 'auto');
  }
  assert.equal(parseLiveQuizDraftInput({ ...draft, total_marks: 0 }).ok, false);
  assert.equal(parseLiveQuizDraftInput({ ...draft, marks_per_question: 0.333 }).ok, false);
  assert.equal(parseLiveQuizDraftInput({ ...draft, start_mode: 'invalid' as any }).ok, false);
});

test('requires a valid scheduled window and per-attempt duration', () => {
  assert.equal(parseLiveQuizDraftInput({ ...draft, scheduled_end_at: draft.scheduled_start_at }).ok, false);
  assert.equal(parseLiveQuizDraftInput({ ...draft, scheduled_start_at: 'invalid' }).ok, false);
  assert.equal(parseLiveQuizDraftInput({ ...draft, attempt_duration_minutes: 0 }).ok, false);
});

test('reports the exact invalid draft field, value, type, and rule', () => {
  const result = parseLiveQuizDraftInput({ ...draft, attempt_duration_minutes: '0' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.issue.field, 'attempt_duration_minutes');
    assert.equal(result.issue.actual_value, '0');
    assert.equal(result.issue.actual_type, 'string');
    assert.equal(result.issue.expected, 'A whole number from 1 through 300.');
  }
});

test('ignores client-supplied attempt limits so Arena drafts cannot raise attempts', () => {
  const parsed = parseLiveQuizDraftInput({ ...draft, attempt_limit: 10 });
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.equal('attempt_limit' in parsed.value, false);
});

test('rejects duplicate audience values and invalid negative marking values', () => {
  const duplicateAudience = {
    ...draft,
    audience: { ...draft.audience, branches: ['CSE', 'CSE'] },
  };
  assert.equal(parseLiveQuizDraftInput(duplicateAudience).ok, false);
  assert.equal(parseLiveQuizDraftInput({ ...draft, negative_marks: 3 }).ok, false);
  const disabledNegativeMarking = parseLiveQuizDraftInput({
    ...draft,
    negative_marking: false,
    negative_marks: 0.25,
  });
  assert.equal(disabledNegativeMarking.ok, false);
  if (!disabledNegativeMarking.ok) {
    assert.equal(disabledNegativeMarking.issue.field, 'negative_marks');
    assert.equal(disabledNegativeMarking.issue.actual_value, 0.25);
  }
});

test('normalizes join codes and validates the expected alphabet and length', () => {
  assert.equal(normalizeLiveQuizJoinCode(' abcd23456789 '), 'ABCD23456789');
  assert.equal(isValidLiveQuizJoinCode(' abcd23456789 '), true);
  assert.equal(isValidLiveQuizJoinCode('ABCD-23456789'), false);
  assert.equal(isValidLiveQuizJoinCode('ABCD2345678'), false);
});

test('matches student USNs after trimming and case normalization', () => {
  assert.equal(isLiveQuizUsnMatch(' 1AB23CS004 ', '1ab23cs004'), true);
  assert.equal(isLiveQuizUsnMatch(null, '1AB23CS004'), false);
  assert.equal(isLiveQuizUsnMatch('1AB23CS004', '1AB23CS005'), false);
});

test('checks every required cohort field and optional audience filters', () => {
  const profile: LiveQuizStudentProfile = {
    college_id: 'college-a',
    usn: '1AB23CS004',
    department: 'Computer Science',
    year_of_study: '2nd Year',
    branch: 'CSE',
    division: 'A',
    semester: '3rd Semester',
  };
  const audience: LiveQuizAudience = {
    departments: ['computer science', 'Information Science'],
    years: ['2nd Year'],
    branches: ['cse'],
    divisions: [],
    semesters: ['3rd semester'],
  };

  assert.equal(matchesLiveQuizAudience(profile, 'college-a', audience), true);
  assert.equal(matchesLiveQuizAudience({ ...profile, branch: null }, 'college-a', audience), false);
  assert.equal(matchesLiveQuizAudience(profile, 'college-b', audience), false);
  assert.equal(matchesLiveQuizAudience(profile, 'college-a', { ...audience, divisions: ['B'] }), false);
});

test('requires complete, valid academic details for trusted provisioning', () => {
  const result = parseLiveQuizStudentProvisionInput({
    user_id: '123e4567-e89b-12d3-a456-426614174000',
    college_id: 'college-a',
    usn: ' 1AB23CS004 ',
    department: ' Computer Science ',
    year_of_study: '2nd Year',
    branch: 'CSE',
    division: 'A',
    semester: '3rd Semester',
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.usn, '1AB23CS004');
    assert.equal(result.value.department, 'Computer Science');
  }

  assert.equal(parseLiveQuizStudentProvisionInput({ user_id: 'student', college_id: 'college-a' }).ok, false);
});

test('generates exactly three distinct secret combinations in valid format', () => {
  const options = generateThreeSecretOptions();
  assert.equal(options.length, 3);
  assert.equal(new Set(options).size, 3);
  for (const opt of options) {
    assert.equal(validateAdminSecretCode(opt), true);
  }
});

test('normalizes and validates admin secret codes regardless of hyphenation and casing', () => {
  const formattedStandard = 'BEC-ADMIN-7K9P-X4M2-Q8WT';
  const formattedAlt = 'BEC-ADMIN-5R2N-H8K6-P3YD';
  const unformatted = 'becadmin7k9px4m2q8wt';
  const spaces = '  BEC-ADMIN-7K9P-X4M2-Q8WT  ';

  assert.equal(normalizeAdminSecretCode(formattedStandard), 'BECADMIN7K9PX4M2Q8WT');
  assert.equal(normalizeAdminSecretCode(formattedAlt), 'BECADMIN5R2NH8K6P3YD');
  assert.equal(normalizeAdminSecretCode(unformatted), 'BECADMIN7K9PX4M2Q8WT');
  assert.equal(normalizeAdminSecretCode(spaces), 'BECADMIN7K9PX4M2Q8WT');

  assert.equal(validateAdminSecretCode(formattedStandard), true);
  assert.equal(validateAdminSecretCode(formattedAlt), true);
  assert.equal(validateAdminSecretCode(unformatted), true);

  // Invalid formats: too short, spaces inside, consecutive hyphens, leading/trailing hyphens, forbidden symbols
  assert.equal(validateAdminSecretCode(''), false);
  assert.equal(validateAdminSecretCode('abc'), false); // too short
  assert.equal(validateAdminSecretCode('BEC ADMIN 7K9P'), false); // contains space
  assert.equal(validateAdminSecretCode('BEC--ADMIN--7K9P'), false); // consecutive hyphens
  assert.equal(validateAdminSecretCode('-BEC-ADMIN-7K9P'), false); // leading hyphen
  assert.equal(validateAdminSecretCode('BEC-ADMIN-7K9P-'), false); // trailing hyphen
  assert.equal(validateAdminSecretCode('BEC@ADMIN@7K9P'), false); // forbidden char @
  assert.equal(validateAdminSecretCode('BEC#ADMIN#7K9P'), false); // forbidden char #
  assert.equal(validateAdminSecretCode('BEC_ADMIN_7K9P'), true); // underscore is allowed
  assert.equal(validateAdminSecretCode('BEC!ADMIN$7K9P'), false); // forbidden symbols
});

test('generates exactly three distinct secret combinations matching [A-Za-z0-9-_] format', () => {
  const options = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'Computer Science and Engineering');
  assert.equal(options.length, 3);
  assert.equal(new Set(options).size, 3);

  for (const opt of options) {
    // Every single character must belong to [A-Za-z0-9-_]
    assert.equal(/^[A-Za-z0-9-_]+$/.test(opt), true);
    assert.equal(validateAdminSecretCode(opt), true);
  }

  // Option 1: Name + Admin ID
  assert.ok(options[0].includes('RS'));
  assert.ok(options[0].includes('ADM102'));

  // Option 2: Name + Department
  assert.ok(options[1].includes('RS') || options[1].includes('RAHUL'));
  assert.ok(options[1].includes('CSE'));

  // Option 3: Admin ID + Department
  assert.ok(options[2].includes('ADM102'));
  assert.ok(options[2].includes('CSE'));
});

test('maps engineering departments to standard shortcuts or falls back to neutral SEC', () => {
  assert.equal(getDepartmentShortcut('Computer Science and Engineering'), 'CSE');
  assert.equal(getDepartmentShortcut('Information Science and Engineering'), 'ISE');
  assert.equal(getDepartmentShortcut('Electronics & Communication'), 'ECE');
  assert.equal(getDepartmentShortcut('Electrical and Electronics'), 'EEE');
  assert.equal(getDepartmentShortcut('Mechanical'), 'ME');
  assert.equal(getDepartmentShortcut('Civil Engineering'), 'CE');
  assert.equal(getDepartmentShortcut('Artificial Intelligence and Machine Learning'), 'AIML');
  assert.equal(getDepartmentShortcut('CSE'), 'CSE');
  // Fallback to neutral SEC
  assert.equal(getDepartmentShortcut(''), 'SEC');
  assert.equal(getDepartmentShortcut(undefined), 'SEC');
  assert.equal(getDepartmentShortcut('Random Unrecognized Dept'), 'SEC');
});

test('generates deterministic identity-based secrets without random characters', () => {
  const run1 = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'CSE');
  const run2 = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'CSE');

  // Both generate valid 3 options
  assert.equal(run1.length, 3);
  assert.equal(run2.length, 3);

  // Identity-based generation is 100% deterministic: identical details produce identical keys
  assert.equal(run1[0], run2[0]);
  assert.equal(run1[1], run2[1]);
  assert.equal(run1[2], run2[2]);

  // Different identity details produce different keys
  const run3 = generateThreeSecretOptions('Rashmi Madhvacharya Chimmalagi', 'BEC-CSE-024', 'Computer Science and Engineering');
  assert.notEqual(run1[0], run3[0]);
  assert.equal(run3[0], 'RMC-BEC024');
  assert.equal(run3[1], 'RMC-CSE');
  assert.equal(run3[2], 'BEC024-CSE');
});

test('validates custom admin secrets and enforces complexity requirements', () => {
  // Valid custom secrets with [A-Za-z0-9-_]
  assert.equal(validateCustomAdminSecret('MySecretPass-123').valid, true);
  assert.equal(validateCustomAdminSecret('AdminSecure-2024').valid, true);
  assert.equal(validateCustomAdminSecret('Complex-99Key-XYZ').valid, true);
  assert.equal(validateCustomAdminSecret('Complex_99Key').valid, true);

  // Invalid: contains forbidden symbols
  assert.equal(validateCustomAdminSecret('MySecretPass123!').valid, false);
  assert.equal(validateCustomAdminSecret('AdminSecure#2024').valid, false);

  // Invalid: too short (< 8 chars)
  const shortRes = validateCustomAdminSecret('Sec-123');
  assert.equal(shortRes.valid, false);
  assert.match(shortRes.message, /8 characters/);

  // Invalid: only letters (missing numbers)
  const lettersOnly = validateCustomAdminSecret('OnlyLettersHere-NoDigits');
  assert.equal(lettersOnly.valid, false);
  assert.match(lettersOnly.message, /letters and numbers/);

  // Invalid: only numbers (missing letters)
  const numbersOnly = validateCustomAdminSecret('1234567890-99');
  assert.equal(numbersOnly.valid, false);
  assert.match(numbersOnly.message, /letters and numbers/);

  // Invalid: contains spaces
  const spacesRes = validateCustomAdminSecret('Secret Pass 123');
  assert.equal(spacesRes.valid, false);
  assert.match(spacesRes.message, /spaces/);

  // Invalid: blacklisted common password / sequential
  const commonRes = validateCustomAdminSecret('Password123');
  assert.equal(commonRes.valid, false);
  assert.match(commonRes.message, /common/);

  const sequentialRes = validateCustomAdminSecret('12345678Abc');
  assert.equal(sequentialRes.valid, false);
  assert.match(sequentialRes.message, /common|predictable/);
});

test('validates and hashes generated and custom secrets and verifies during simulated login', async () => {
  const options = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'CSE');

  // 1. Verify Standard Generated Secret login
  const optA = options[0];
  const saltA = await generateAdminSalt();
  const normalizedA = normalizeAdminSecretCode(optA);
  const hashA = await hashAdminCode(normalizedA, saltA);

  // Case-insensitive, hyphen-tolerant verification
  assert.equal(await hashAdminCode(normalizeAdminSecretCode(optA.toLowerCase()), saltA), hashA);
  assert.equal(await hashAdminCode(normalizeAdminSecretCode(optA.replace(/-/g, '')), saltA), hashA);
  assert.notEqual(await hashAdminCode(normalizeAdminSecretCode('WRONG-SECRET-CODE'), saltA), hashA);

  // 2. Verify Custom Secret login with [A-Za-z0-9-]
  const customSecret = 'SecureAdmin-2024';
  assert.equal(validateCustomAdminSecret(customSecret).valid, true);
  const saltCustom = await generateAdminSalt();
  const normalizedCustom = normalizeAdminSecretCode(customSecret);
  const hashCustom = await hashAdminCode(normalizedCustom, saltCustom);

  assert.equal(await hashAdminCode(normalizeAdminSecretCode('secureadmin-2024'), saltCustom), hashCustom);
  assert.equal(await hashAdminCode(normalizeAdminSecretCode('SECUREADMIN2024'), saltCustom), hashCustom);
  assert.notEqual(await hashAdminCode(normalizeAdminSecretCode('WrongCustom-123'), saltCustom), hashCustom);
});

test('generates combinations with single name, titles, initials, and middle names', () => {
  // Single name
  const singleNameOptions = generateThreeSecretOptions('Rahul', 'ADM102', 'CSE');
  assert.equal(singleNameOptions.length, 3);
  for (const opt of singleNameOptions) {
    assert.equal(validateAdminSecretCode(opt), true);
    assert.equal(/^[A-Za-z0-9-_]+$/.test(opt), true);
    assert.ok(opt.includes('RAHUL') || opt.includes('ADM102'));
  }

  // Name with honorific title (Dr.)
  const titleOptions = generateThreeSecretOptions('Dr. Rahul Sharma', 'ADM102', 'ECE');
  assert.equal(titleOptions.length, 3);
  for (const opt of titleOptions) {
    assert.equal(validateAdminSecretCode(opt), true);
    assert.equal(/^[A-Za-z0-9-_]+$/.test(opt), true);
    // Honorific title 'Dr.' is stripped; initials 'RS' used
    assert.ok(!opt.startsWith('DR-'));
    assert.ok(opt.includes('RS') || opt.includes('RAHUL') || opt.includes('ADM102'));
  }

  // Name with middle name
  const middleOptions = generateThreeSecretOptions('Rahul Kumar Sharma', 'ADM102', 'ISE');
  assert.equal(middleOptions.length, 3);
  for (const opt of middleOptions) {
    assert.equal(validateAdminSecretCode(opt), true);
    assert.equal(/^[A-Za-z0-9-_]+$/.test(opt), true);
    assert.ok(opt.includes('RKS') || opt.includes('RAHUL') || opt.includes('ADM102'));
  }

  // Name with single-letter initial (e.g. Rahul S)
  const initialOptions = generateThreeSecretOptions('Rahul S', 'ADM102', 'AIML');
  assert.equal(initialOptions.length, 3);
  for (const opt of initialOptions) {
    assert.equal(validateAdminSecretCode(opt), true);
    assert.equal(/^[A-Za-z0-9-_]+$/.test(opt), true);
    assert.ok(opt.includes('RS') || opt.includes('RAHUL') || opt.includes('ADM102'));
  }
});

test('validates student academic requests and approval/rejection payloads', () => {
  const validRequest = {
    college_id: 'col_bec_bagalkot',
    usn: '2ba21cs001',
    department: 'Computer Science and Engineering',
    year_of_study: '3rd Year',
    branch: 'CSE',
    division: 'A',
    semester: '5th Semester',
  };

  const parsed = parseStudentSubmitAcademicRequestInput(validRequest);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.usn, '2BA21CS001'); // normalized uppercase
    assert.equal(parsed.value.college_id, 'col_bec_bagalkot');
  }

  assert.equal(parseStudentSubmitAcademicRequestInput({ ...validRequest, usn: 'ab' }).ok, false);
  assert.equal(parseStudentSubmitAcademicRequestInput({ ...validRequest, division: '' }).ok, false);

  const approve = parseAdminApproveStudentRequestInput({
    request_id: '550e8400-e29b-41d4-a716-446655440000',
    college_id: 'col_bec_bagalkot',
  });
  assert.equal(approve.ok, true);

  const reject = parseAdminRejectStudentRequestInput({
    request_id: '550e8400-e29b-41d4-a716-446655440000',
    college_id: 'col_bec_bagalkot',
    rejection_reason: 'USN does not match college records',
  });
  assert.equal(reject.ok, true);
});

test('extracts live quiz join code from various QR code payloads and rejects invalid formats', () => {
  // 1. Admin URL with ?code= parameter
  assert.equal(
    extractLiveQuizJoinCode('http://localhost:5173/live-quiz-arena?code=ABCD23456789'),
    'ABCD23456789'
  );
  assert.equal(
    extractLiveQuizJoinCode('https://studymate.ai/live-quiz-arena?code=23456789BCDF'),
    '23456789BCDF'
  );

  // 2. Query string or partial URL
  assert.equal(
    extractLiveQuizJoinCode('?code=ABCD23456789'),
    'ABCD23456789'
  );
  assert.equal(
    extractLiveQuizJoinCode('/live-quiz-arena?join_code=ABCD23456789'),
    'ABCD23456789'
  );

  // 3. Path parameter
  assert.equal(
    extractLiveQuizJoinCode('https://studymate.ai/live-quiz-arena/quizzes/ABCD23456789'),
    'ABCD23456789'
  );

  // 4. JSON payload
  assert.equal(
    extractLiveQuizJoinCode(JSON.stringify({ code: 'ABCD23456789' })),
    'ABCD23456789'
  );
  assert.equal(
    extractLiveQuizJoinCode(JSON.stringify({ join_code: 'ABCD23456789' })),
    'ABCD23456789'
  );

  // 5. Raw join code
  assert.equal(
    extractLiveQuizJoinCode('ABCD23456789'),
    'ABCD23456789'
  );
  assert.equal(
    extractLiveQuizJoinCode('  abcd23456789  '),
    'ABCD23456789'
  );

  // 6. Invalid or malformed payloads must be rejected (return null)
  assert.equal(extractLiveQuizJoinCode(''), null);
  assert.equal(extractLiveQuizJoinCode('https://google.com'), null);
  assert.equal(extractLiveQuizJoinCode('https://studymate.ai/some-other-page'), null);
  assert.equal(extractLiveQuizJoinCode('NOT-A-VALID-CODE'), null);
  assert.equal(extractLiveQuizJoinCode('ABCD01234567'), null); // Contains 0 and 1 (invalid Crockford chars)
  assert.equal(extractLiveQuizJoinCode('SHORT'), null);
  assert.equal(extractLiveQuizJoinCode(JSON.stringify({ other: 'data' })), null);
});

test('parseStudentSubmitAcademicRequestInput validates cohort fields, normalization, and year-semester compatibility', () => {
  const valid = parseStudentSubmitAcademicRequestInput({
    college_id: 'col_bec_bagalkot',
    college_name: 'Basaveshwar Engineering College',
    full_name: 'Ananya Kulkarni',
    usn: ' 2ba22cs019 ',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '3rd Year (Engineering)',
    division: ' b ',
    semester: 'Semester 5',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.usn, '2BA22CS019');
    assert.equal(valid.value.division, 'B');
    assert.equal(valid.value.branch, 'Computer Science and Engineering (CSE)');
    assert.equal(valid.value.full_name, 'Ananya Kulkarni');
  }

  // Mismatched year & semester is rejected cleanly
  const mismatch = parseStudentSubmitAcademicRequestInput({
    college_id: 'col_bec_bagalkot',
    usn: '2BA22CS019',
    department: 'CSE',
    year_of_study: '1st Year (Engineering)',
    division: 'A',
    semester: 'Semester 6',
  });
  assert.equal(mismatch.ok, false);

  // Invalid short USN is rejected
  const badUsn = parseStudentSubmitAcademicRequestInput({
    college_id: 'col_bec_bagalkot',
    usn: '12',
    department: 'CSE',
    year_of_study: '1st Year (Engineering)',
    division: 'A',
    semester: 'Semester 1',
  });
  assert.equal(badUsn.ok, false);

  // Blank explicit full name is rejected
  const blankName = parseStudentSubmitAcademicRequestInput({
    college_id: 'col_bec_bagalkot',
    full_name: '   ',
    usn: '2BA22CS019',
    department: 'CSE',
    year_of_study: '1st Year (Engineering)',
    division: 'A',
    semester: 'Semester 1',
  });
  assert.equal(blankName.ok, false);
});




