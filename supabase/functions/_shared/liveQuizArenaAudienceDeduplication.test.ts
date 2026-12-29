import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanDepartmentLabel,
  isDepartmentMatch,
  uniqueDepartments,
  matchesLiveQuizAudience,
  isYearMatch,
  isSemesterMatch,
  shouldShowBranchField,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
} from './liveQuizArenaContract.ts';

// -----------------------------------------------------------------------------
// Test Suite 1: cleanDepartmentLabel repairs and normalizes departments
// -----------------------------------------------------------------------------
test('cleanDepartmentLabel: repairs duplicate concatenated department labels', () => {
  // Exact bug reported by user:
  const corruptedCSE = 'Computer Science and EngineeringComputer Science and Engineering (CSE)';
  assert.equal(cleanDepartmentLabel(corruptedCSE), 'Computer Science and Engineering (CSE)');

  const corruptedME = 'Mechanical EngineeringMechanical Engineering (ME)';
  assert.equal(cleanDepartmentLabel(corruptedME), 'Mechanical Engineering (ME)');

  const corruptedECE = 'Electronics and Communication EngineeringElectronics and Communication Engineering (ECE)';
  assert.equal(cleanDepartmentLabel(corruptedECE), 'Electronics and Communication Engineering (ECE)');

  const corruptedISE = 'Information Science and EngineeringInformation Science and Engineering (ISE)';
  assert.equal(cleanDepartmentLabel(corruptedISE), 'Information Science and Engineering (ISE)');
});

test('cleanDepartmentLabel: maps standard variations and shortcuts to canonical labels', () => {
  // Base name -> Canonical label with abbreviation
  assert.equal(cleanDepartmentLabel('Computer Science and Engineering'), 'Computer Science and Engineering (CSE)');
  assert.equal(cleanDepartmentLabel('computer science and engineering'), 'Computer Science and Engineering (CSE)');
  assert.equal(cleanDepartmentLabel('Computer Science & Engineering'), 'Computer Science and Engineering (CSE)');
  assert.equal(cleanDepartmentLabel('CSE'), 'Computer Science and Engineering (CSE)');
  assert.equal(cleanDepartmentLabel('cse'), 'Computer Science and Engineering (CSE)');

  // ISE
  assert.equal(cleanDepartmentLabel('Information Science and Engineering'), 'Information Science and Engineering (ISE)');
  assert.equal(cleanDepartmentLabel('ISE'), 'Information Science and Engineering (ISE)');

  // ECE
  assert.equal(cleanDepartmentLabel('Electronics and Communication Engineering'), 'Electronics and Communication Engineering (ECE)');
  assert.equal(cleanDepartmentLabel('ECE'), 'Electronics and Communication Engineering (ECE)');

  // EEE
  assert.equal(cleanDepartmentLabel('Electrical and Electronics Engineering'), 'Electrical and Electronics Engineering (EEE)');
  assert.equal(cleanDepartmentLabel('EEE'), 'Electrical and Electronics Engineering (EEE)');

  // ME
  assert.equal(cleanDepartmentLabel('Mechanical Engineering'), 'Mechanical Engineering (ME)');
  assert.equal(cleanDepartmentLabel('ME'), 'Mechanical Engineering (ME)');

  // CE
  assert.equal(cleanDepartmentLabel('Civil Engineering'), 'Civil Engineering (CE)');
  assert.equal(cleanDepartmentLabel('CE'), 'Civil Engineering (CE)');

  // AIML
  assert.equal(cleanDepartmentLabel('Artificial Intelligence and Machine Learning'), 'Artificial Intelligence and Machine Learning (AI & ML)');
  assert.equal(cleanDepartmentLabel('AIML'), 'Artificial Intelligence and Machine Learning (AI & ML)');
});

test('cleanDepartmentLabel: preserves custom and dynamic academic departments', () => {
  assert.equal(cleanDepartmentLabel('Marine Engineering'), 'Marine Engineering');
  assert.equal(cleanDepartmentLabel('Quantum Computing and Nanotechnology'), 'Quantum Computing and Nanotechnology');
  assert.equal(cleanDepartmentLabel('Mechatronics Engineering'), 'Mechatronics Engineering');
  assert.equal(cleanDepartmentLabel('Computational Biology'), 'Computational Biology');
  assert.equal(cleanDepartmentLabel(''), '');
  assert.equal(cleanDepartmentLabel(null as unknown as string), '');
});

// -----------------------------------------------------------------------------
// Test Suite 2: uniqueDepartments deduplication and catalog merging
// -----------------------------------------------------------------------------
test('uniqueDepartments: deduplicates repeated or mixed department variations into single canonical entry', () => {
  const mixedList = [
    'Computer Science and Engineering',
    'CSE',
    'Computer Science and EngineeringComputer Science and Engineering (CSE)',
    'Computer Science and Engineering (CSE)',
    'computer science and engineering',
  ];

  const unique = uniqueDepartments(mixedList);
  assert.equal(unique.length, 1);
  assert.equal(unique[0], 'Computer Science and Engineering (CSE)');
});

test('uniqueDepartments: merges multiple distinct departments, sorts them, and keeps custom ones', () => {
  const list = [
    'Mechanical Engineering',
    'Computer Science and EngineeringComputer Science and Engineering (CSE)',
    'Marine Engineering',
    'CSE',
    'Civil Engineering (CE)',
    'CE',
    'Computational Biology',
  ];

  const unique = uniqueDepartments(list);

  // Expected canonical entries sorted:
  assert.deepEqual(unique, [
    'Civil Engineering (CE)',
    'Computational Biology',
    'Computer Science and Engineering (CSE)',
    'Marine Engineering',
    'Mechanical Engineering (ME)',
  ]);
});

test('uniqueDepartments: ignores null, undefined, empty, and whitespace-only entries', () => {
  const list = [null, undefined, '', '   ', 'CSE', '  ECE  ', null];
  const unique = uniqueDepartments(list);
  assert.deepEqual(unique, [
    'Computer Science and Engineering (CSE)',
    'Electronics and Communication Engineering (ECE)',
  ]);
});

// -----------------------------------------------------------------------------
// Test Suite 3: isDepartmentMatch flexible audience comparison
// -----------------------------------------------------------------------------
test('isDepartmentMatch: accurately matches between canonical, base, shortcut, and case variations', () => {
  // Target: Canonical label | Profile: Base name
  assert.equal(isDepartmentMatch('Computer Science and Engineering (CSE)', 'Computer Science and Engineering'), true);
  // Target: Canonical label | Profile: Shortcut
  assert.equal(isDepartmentMatch('Computer Science and Engineering (CSE)', 'CSE'), true);
  // Target: Canonical label | Profile: Canonical label
  assert.equal(isDepartmentMatch('Computer Science and Engineering (CSE)', 'Computer Science and Engineering (CSE)'), true);
  // Target: Base name | Profile: Canonical label
  assert.equal(isDepartmentMatch('Computer Science and Engineering', 'Computer Science and Engineering (CSE)'), true);
  // Target: Shortcut | Profile: Canonical label
  assert.equal(isDepartmentMatch('CSE', 'Computer Science and Engineering (CSE)'), true);
  // Target: Lowercase | Profile: Uppercase
  assert.equal(isDepartmentMatch('cse', 'CSE'), true);

  // Different departments must NOT match
  assert.equal(isDepartmentMatch('Computer Science and Engineering (CSE)', 'Mechanical Engineering (ME)'), false);
  assert.equal(isDepartmentMatch('Computer Science and Engineering (CSE)', 'Civil Engineering'), false);
  assert.equal(isDepartmentMatch('CSE', 'ISE'), false);

  // Custom departments
  assert.equal(isDepartmentMatch('Marine Engineering', 'marine engineering'), true);
  assert.equal(isDepartmentMatch('Marine Engineering', 'Computational Biology'), false);
});

// -----------------------------------------------------------------------------
// Test Suite 4: matchesLiveQuizAudience end-to-end student eligibility
// -----------------------------------------------------------------------------
test('matchesLiveQuizAudience: allows student to join when audience targets canonical department and student profile has base name', () => {
  const collegeId = 'col_bec_123';
  const audience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const studentProfileWithBase: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(studentProfileWithBase, collegeId, audience), true);

  const studentProfileWithShortcut: LiveQuizStudentProfile = {
    ...studentProfileWithBase,
    department: 'CSE',
  };
  assert.equal(matchesLiveQuizAudience(studentProfileWithShortcut, collegeId, audience), true);

  const studentProfileWithCanonical: LiveQuizStudentProfile = {
    ...studentProfileWithBase,
    department: 'Computer Science and Engineering (CSE)',
  };
  assert.equal(matchesLiveQuizAudience(studentProfileWithCanonical, collegeId, audience), true);

  // Student from Mechanical Engineering must NOT match
  const studentMech: LiveQuizStudentProfile = {
    ...studentProfileWithBase,
    department: 'Mechanical Engineering (ME)',
  };
  assert.equal(matchesLiveQuizAudience(studentMech, collegeId, audience), false);
});

test('matchesLiveQuizAudience: allows all students when audience departments is empty (Any / all)', () => {
  const collegeId = 'col_bec_123';
  const emptyAudience: LiveQuizAudience = {
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const studentCSE: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const studentMech: LiveQuizStudentProfile = {
    ...studentCSE,
    department: 'Mechanical Engineering',
  };

  assert.equal(matchesLiveQuizAudience(studentCSE, collegeId, emptyAudience), true);
  assert.equal(matchesLiveQuizAudience(studentMech, collegeId, emptyAudience), true);
});

test('matchesLiveQuizAudience: multi-select department targeting matches any of the selected departments', () => {
  const collegeId = 'col_bec_123';
  const multiAudience: LiveQuizAudience = {
    departments: [
      'Computer Science and Engineering (CSE)',
      'Information Science and Engineering (ISE)',
    ],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const studentCSE: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22CS001',
    department: 'CSE',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const studentISE: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22IS001',
    department: 'Information Science and Engineering',
    year_of_study: '3',
    branch: 'ISE',
    division: 'B',
    semester: '5',
  };

  const studentCivil: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22CV001',
    department: 'Civil Engineering',
    year_of_study: '3',
    branch: 'CV',
    division: 'A',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(studentCSE, collegeId, multiAudience), true);
  assert.equal(matchesLiveQuizAudience(studentISE, collegeId, multiAudience), true);
  assert.equal(matchesLiveQuizAudience(studentCivil, collegeId, multiAudience), false);
});

// -----------------------------------------------------------------------------
// Test Suite 5: shouldShowBranchField (Basaveshwar Engineering College & others)
// -----------------------------------------------------------------------------
test('shouldShowBranchField: hides Branch field when all branches duplicate departments (e.g. BEC CSE)', () => {
  // Case at Basaveshwar Engineering College: Department is CSE and Branch is CSE
  const becDepartments = [
    'Computer Science and Engineering (CSE)',
    'Mechanical Engineering (ME)',
    'Civil Engineering (CE)',
    'Electronics and Communication Engineering (ECE)',
  ];
  const becBranches = ['CSE', 'ME', 'CE', 'ECE'];

  assert.equal(shouldShowBranchField(becDepartments, becBranches), false);

  // If branches have full names matching departments
  const becBranchesFull = [
    'Computer Science and Engineering',
    'Mechanical Engineering',
    'Civil Engineering',
  ];
  assert.equal(shouldShowBranchField(becDepartments, becBranchesFull), false);
});

test('shouldShowBranchField: hides Branch field when branches list is empty', () => {
  const departments = ['Computer Science and Engineering (CSE)'];
  assert.equal(shouldShowBranchField(departments, []), false);
  assert.equal(shouldShowBranchField(departments, null as unknown as string[]), false);
});

test('shouldShowBranchField: shows Branch field when a college provides distinct specializations', () => {
  const departments = ['Computer Science and Engineering (CSE)'];
  const distinctBranches = ['Artificial Intelligence', 'Cyber Security', 'Data Science'];

  assert.equal(shouldShowBranchField(departments, distinctBranches), true);
});

// -----------------------------------------------------------------------------
// Test Suite 6: isYearMatch & isSemesterMatch flexible comparisons
// -----------------------------------------------------------------------------
test('isYearMatch: matches between numerical digits and textual year formats', () => {
  assert.equal(isYearMatch('1', '1st Year'), true);
  assert.equal(isYearMatch('1st Year', '1st Year (Engineering)'), true);
  assert.equal(isYearMatch('3rd Year', '3'), true);
  assert.equal(isYearMatch('4', '4th Year'), true);

  // Mismatched years must not match
  assert.equal(isYearMatch('1st Year', '2nd Year'), false);
  assert.equal(isYearMatch('2', '3'), false);
  assert.equal(isYearMatch('', '1st Year'), false);
  assert.equal(isYearMatch(null, '1st Year'), false);
});

test('isSemesterMatch: matches between numerical digits and semester formats', () => {
  assert.equal(isSemesterMatch('Semester 1', '1st Semester'), true);
  assert.equal(isSemesterMatch('Semester 5', '5'), true);
  assert.equal(isSemesterMatch('5th Semester', 'Semester 5'), true);
  assert.equal(isSemesterMatch('Semester 8', '8th Semester'), true);

  // Mismatched semesters must not match
  assert.equal(isSemesterMatch('Semester 3', 'Semester 4'), false);
  assert.equal(isSemesterMatch('1', '2'), false);
  assert.equal(isSemesterMatch('', 'Semester 1'), false);
  assert.equal(isSemesterMatch(null, 'Semester 1'), false);
});

// -----------------------------------------------------------------------------
// Test Suite 7: Full multi-dropdown audience combination matching
// -----------------------------------------------------------------------------
test('matchesLiveQuizAudience: multi-dropdown combination filters correctly across all fields', () => {
  const collegeId = 'col_bec_123';
  const targetAudience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: ['3rd Year'],
    branches: [], // Hidden at BEC, empty selection
    divisions: ['A'],
    semesters: ['Semester 5'],
  };

  const eligibleStudent: LiveQuizStudentProfile = {
    college_id: collegeId,
    usn: '2BA22CS010',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  // 1. Matches when all 4 dropdown criteria align
  assert.equal(matchesLiveQuizAudience(eligibleStudent, collegeId, targetAudience), true);

  // 2. Excluded if Department differs
  assert.equal(
    matchesLiveQuizAudience(
      { ...eligibleStudent, department: 'Mechanical Engineering (ME)', branch: 'ME' },
      collegeId,
      targetAudience
    ),
    false
  );

  // 3. Excluded if Year of Study differs (e.g. 2nd Year student)
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, year_of_study: '2', semester: '3' }, collegeId, targetAudience),
    false
  );

  // 4. Excluded if Division differs (e.g. Division B student)
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, division: 'B' }, collegeId, targetAudience),
    false
  );

  // 5. Excluded if Semester differs (e.g. Semester 6 student)
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, semester: '6' }, collegeId, targetAudience),
    false
  );

  // 6. When Division is Any / All (''), both Division A and Division B students match
  const audienceAnyDivision: LiveQuizAudience = {
    ...targetAudience,
    divisions: [],
  };
  assert.equal(matchesLiveQuizAudience(eligibleStudent, collegeId, audienceAnyDivision), true);
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, division: 'B' }, collegeId, audienceAnyDivision),
    true
  );
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, division: 'C' }, collegeId, audienceAnyDivision),
    true
  );

  // 7. When Year & Semester are Any / All (''), students of any year in CSE Div A match
  const audienceAnyYearSem: LiveQuizAudience = {
    ...targetAudience,
    years: [],
    semesters: [],
  };
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, year_of_study: '1', semester: '1' }, collegeId, audienceAnyYearSem),
    true
  );
  assert.equal(
    matchesLiveQuizAudience({ ...eligibleStudent, year_of_study: '4', semester: '7' }, collegeId, audienceAnyYearSem),
    true
  );
});

// -----------------------------------------------------------------------------
// Test Suite 8: Required Target Verification Cases (BEC AIML & CSE Streamline)
// -----------------------------------------------------------------------------
test('AIML normalization: resolves AI & ML, AI/ML, and AIML to canonical label and matches bidirectionally', () => {
  const canonical = 'Artificial Intelligence and Machine Learning (AI & ML)';
  assert.equal(cleanDepartmentLabel('AI & ML'), canonical);
  assert.equal(cleanDepartmentLabel('AI/ML'), canonical);
  assert.equal(cleanDepartmentLabel('AIML'), canonical);
  assert.equal(cleanDepartmentLabel('Artificial Intelligence and Machine Learning (AI & ML)'), canonical);
  assert.equal(cleanDepartmentLabel('Artificial Intelligence & Machine Learning'), canonical);

  assert.equal(isDepartmentMatch(canonical, 'AI & ML'), true);
  assert.equal(isDepartmentMatch(canonical, 'AI/ML'), true);
  assert.equal(isDepartmentMatch(canonical, 'AIML'), true);
  assert.equal(isDepartmentMatch(canonical, 'Artificial Intelligence and Machine Learning (AI & ML)'), true);
  assert.equal(isDepartmentMatch('AI & ML', canonical), true);
  assert.equal(isDepartmentMatch('AIML', canonical), true);

  // Cross-match check: AIML must NOT match CSE
  assert.equal(isDepartmentMatch(canonical, 'CSE'), false);
  assert.equal(isDepartmentMatch(canonical, 'Computer Science and Engineering (CSE)'), false);
  assert.equal(isDepartmentMatch('AI & ML', 'Computer Science and Engineering'), false);
});

test('Targeting Case 1: All departments selected allows both CSE and AIML students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const allDeptAudience: LiveQuizAudience = {
    departments: [], // Any / All Departments
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI001',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '2',
    branch: 'AI & ML',
    division: 'B',
    semester: '3',
  };

  assert.equal(matchesLiveQuizAudience(cseStudent, becCollegeId, allDeptAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent, becCollegeId, allDeptAudience), true);
});

test('Targeting Case 2: Only CSE selected matches CSE students and excludes AIML students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const cseAudience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI001',
    department: 'Artificial Intelligence and Machine Learning (AI & ML)',
    year_of_study: '3',
    branch: 'AI & ML',
    division: 'A',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(cseStudent, becCollegeId, cseAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent, becCollegeId, cseAudience), false);
});

test('Targeting Case 3: Only AIML selected matches AIML students across all variant formats and excludes CSE', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const aimlAudience: LiveQuizAudience = {
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  // Student profile with 'AI & ML' in branch / department
  const aimlStudent1: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI001',
    department: 'Artificial Intelligence and Machine Learning (AI & ML)',
    year_of_study: '2',
    branch: 'AI & ML',
    division: 'A',
    semester: '3',
  };

  // Student profile with 'AIML' shortcut
  const aimlStudent2: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI002',
    department: 'AIML',
    year_of_study: '2',
    branch: 'AIML',
    division: 'B',
    semester: '3',
  };

  // Student profile with 'AI & ML' abbreviation in department and branch
  const aimlStudent3: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI003',
    department: 'AI & ML',
    year_of_study: '2',
    branch: 'AI & ML',
    division: 'A',
    semester: '3',
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '2',
    branch: 'CSE',
    division: 'A',
    semester: '3',
  };

  assert.equal(matchesLiveQuizAudience(aimlStudent1, becCollegeId, aimlAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent2, becCollegeId, aimlAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent3, becCollegeId, aimlAudience), true);
  assert.equal(matchesLiveQuizAudience(cseStudent, becCollegeId, aimlAudience), false);
});

test('Targeting Case 4: CSE + 3rd Year selected matches only 3rd year CSE students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const cse3rdYearAudience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: ['3rd Year'],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cse3rdYear: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS010',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const cse2ndYear: LiveQuizStudentProfile = {
    ...cse3rdYear,
    usn: '2BA23CS010',
    year_of_study: '2',
    semester: '3',
  };

  const aiml3rdYear: LiveQuizStudentProfile = {
    ...cse3rdYear,
    usn: '2BA22AI010',
    department: 'Artificial Intelligence and Machine Learning',
    branch: 'AI & ML',
  };

  assert.equal(matchesLiveQuizAudience(cse3rdYear, becCollegeId, cse3rdYearAudience), true);
  assert.equal(matchesLiveQuizAudience(cse2ndYear, becCollegeId, cse3rdYearAudience), false);
  assert.equal(matchesLiveQuizAudience(aiml3rdYear, becCollegeId, cse3rdYearAudience), false);
});

test('Targeting Case 5: AIML + 2nd Year selected matches only 2nd year AIML students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const aiml2ndYearAudience: LiveQuizAudience = {
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: ['2nd Year'],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const aiml2ndYear: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA23AI010',
    department: 'Artificial Intelligence and Machine Learning (AI & ML)',
    year_of_study: '2',
    branch: 'AI & ML',
    division: 'B',
    semester: '3',
  };

  const aiml3rdYear: LiveQuizStudentProfile = {
    ...aiml2ndYear,
    usn: '2BA22AI010',
    year_of_study: '3',
    semester: '5',
  };

  const cse2ndYear: LiveQuizStudentProfile = {
    ...aiml2ndYear,
    usn: '2BA23CS010',
    department: 'CSE',
    branch: 'CSE',
  };

  assert.equal(matchesLiveQuizAudience(aiml2ndYear, becCollegeId, aiml2ndYearAudience), true);
  assert.equal(matchesLiveQuizAudience(aiml3rdYear, becCollegeId, aiml2ndYearAudience), false);
  assert.equal(matchesLiveQuizAudience(cse2ndYear, becCollegeId, aiml2ndYearAudience), false);
});

test('Targeting Case 6: Department + Division + Semester combination filtering', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const comboAudience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: ['3rd Year'],
    branches: [],
    divisions: ['B'],
    semesters: ['Semester 5'],
  };

  const matchingStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS050',
    department: 'Computer Science and Engineering',
    year_of_study: '3',
    branch: 'CSE',
    division: 'B',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(matchingStudent, becCollegeId, comboAudience), true);

  // Fails on division (Div A instead of Div B)
  assert.equal(matchesLiveQuizAudience({ ...matchingStudent, division: 'A' }, becCollegeId, comboAudience), false);

  // Fails on semester (Sem 6 instead of Sem 5)
  assert.equal(matchesLiveQuizAudience({ ...matchingStudent, semester: '6' }, becCollegeId, comboAudience), false);

  // Fails on department (AIML instead of CSE)
  assert.equal(matchesLiveQuizAudience({ ...matchingStudent, department: 'AI & ML', branch: 'AI & ML' }, becCollegeId, comboAudience), false);
});

test('Targeting Case 7: Cross-department rejection isolates academic streams', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const cseAudience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI099',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '3',
    branch: 'AI & ML',
    division: 'A',
    semester: '5',
  };

  const meStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22ME099',
    department: 'Mechanical Engineering (ME)',
    year_of_study: '3',
    branch: 'ME',
    division: 'A',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(aimlStudent, becCollegeId, cseAudience), false);
  assert.equal(matchesLiveQuizAudience(meStudent, becCollegeId, cseAudience), false);
});

test('Targeting Case 8: Cross-college isolation prevents students from other colleges matching', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const otherCollegeId = 'col_rvce_bengaluru';

  const audience: LiveQuizAudience = {
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const studentOtherCollege: LiveQuizStudentProfile = {
    college_id: otherCollegeId,
    usn: '1RV22CS001',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(studentOtherCollege, becCollegeId, audience), false);
});

test('Targeting Case 9: Multi-department selection (CSE + AIML) matches both cohorts and isolates others', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const multiAudience: LiveQuizAudience = {
    departments: [
      'Computer Science and Engineering (CSE)',
      'Artificial Intelligence and Machine Learning (AIML)',
    ],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22CS001',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '3',
    branch: 'CSE',
    division: 'A',
    semester: '5',
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI001',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '3',
    branch: 'AI & ML',
    division: 'B',
    semester: '5',
  };

  const mechStudent: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22ME001',
    department: 'Mechanical Engineering (ME)',
    year_of_study: '3',
    branch: 'ME',
    division: 'A',
    semester: '5',
  };

  // Both CSE and AIML match
  assert.equal(matchesLiveQuizAudience(cseStudent, becCollegeId, multiAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent, becCollegeId, multiAudience), true);

  // Other department does not match
  assert.equal(matchesLiveQuizAudience(mechStudent, becCollegeId, multiAudience), false);
});

test('Targeting Case 10: AIML + Division A isolates Division B students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const aimlDivAAudience: LiveQuizAudience = {
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: [],
    branches: [],
    divisions: ['A'],
    semesters: [],
  };

  const aimlDivA: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA22AI015',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '3',
    branch: 'AI & ML',
    division: 'A',
    semester: '5',
  };

  const aimlDivB: LiveQuizStudentProfile = {
    ...aimlDivA,
    usn: '2BA22AI060',
    division: 'B',
  };

  assert.equal(matchesLiveQuizAudience(aimlDivA, becCollegeId, aimlDivAAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlDivB, becCollegeId, aimlDivAAudience), false);
});

test('Targeting Case 11: AIML + Semester 3 isolates Semester 5 students', () => {
  const becCollegeId = 'col_bec_bagalkot';
  const aimlSem3Audience: LiveQuizAudience = {
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: ['Semester 3'],
  };

  const aimlSem3: LiveQuizStudentProfile = {
    college_id: becCollegeId,
    usn: '2BA23AI015',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '2',
    branch: 'AI & ML',
    division: 'A',
    semester: '3',
  };

  const aimlSem5: LiveQuizStudentProfile = {
    ...aimlSem3,
    usn: '2BA22AI015',
    year_of_study: '3',
    semester: '5',
  };

  assert.equal(matchesLiveQuizAudience(aimlSem3, becCollegeId, aimlSem3Audience), true);
  assert.equal(matchesLiveQuizAudience(aimlSem5, becCollegeId, aimlSem3Audience), false);
});

test('Audience Validation: Rejects invalid department ID not present in college catalog', () => {
  // Simulating the backend validateAudience department check
  const allowedCollegeDepartments = [
    'Computer Science and Engineering (CSE)',
    'Artificial Intelligence and Machine Learning (AIML)',
  ];

  function validateDepartments(audienceDepartments: string[]) {
    const hasInvalid = audienceDepartments.some(
      (val) => !allowedCollegeDepartments.some((allowedVal) => isDepartmentMatch(val, allowedVal))
    );
    if (hasInvalid) {
      throw new Error('One or more departments values are not available for the selected college.');
    }
  }

  // Valid selections pass:
  assert.doesNotThrow(() => validateDepartments(['Computer Science and Engineering (CSE)']));
  assert.doesNotThrow(() => validateDepartments(['Artificial Intelligence and Machine Learning (AIML)']));
  assert.doesNotThrow(() => validateDepartments(['AI & ML']));
  assert.doesNotThrow(() => validateDepartments(['CSE', 'AIML']));

  // Invalid or cross-college department throws exact backend error:
  assert.throws(
    () => validateDepartments(['Aerospace Engineering (AE)']),
    /One or more departments values are not available for the selected college\./
  );
  assert.throws(
    () => validateDepartments(['dept_invalid_xyz']),
    /One or more departments values are not available for the selected college\./
  );
  assert.throws(
    () => validateDepartments(['Biotechnology Engineering (BT)']),
    /One or more departments values are not available for the selected college\./
  );
});



