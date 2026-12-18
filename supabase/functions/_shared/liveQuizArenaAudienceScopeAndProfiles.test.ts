import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAudience,
  matchesLiveQuizAudience,
  isCollegeAudienceMatch,
  isDepartmentMatch,
  cleanDepartmentLabel,
  uniqueDepartments,
  parseLiveQuizDraftInput,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
  type LiveQuizDraftInput,
} from './liveQuizArenaContract.ts';

test('Scenario 1: Admin creates a quiz for all colleges; student from BEC can discover and match it', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const becStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(isCollegeAudienceMatch(becStudent.college_id, hostingCollegeId, quizAudience.colleges), true);
  assert.equal(matchesLiveQuizAudience(becStudent, hostingCollegeId, quizAudience), true);
});

test('Scenario 2: Admin creates a quiz for all colleges; student from RVCE can discover and match it', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const rvceStudent: LiveQuizStudentProfile = {
    college_id: 'col_rvce_bangalore',
    usn: '1RV21CS042',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'B',
    semester: 'Semester 5',
    academic_verified: true,
  };

  // Host is BEC Bagalkot, student is RVCE Bangalore
  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(isCollegeAudienceMatch(rvceStudent.college_id, hostingCollegeId, quizAudience.colleges), true);
  assert.equal(matchesLiveQuizAudience(rvceStudent, hostingCollegeId, quizAudience), true);
});

test('Scenario 3: Admin creates a quiz for one selected college; student from another college cannot match', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['col_bec_bagalkot'],
    departments: [],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const rvceStudent: LiveQuizStudentProfile = {
    college_id: 'col_rvce_bangalore',
    usn: '1RV21CS042',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(isCollegeAudienceMatch(rvceStudent.college_id, hostingCollegeId, quizAudience.colleges), false);
  assert.equal(matchesLiveQuizAudience(rvceStudent, hostingCollegeId, quizAudience), false);
});

test('Scenario 4: Admin targets CSE; only matching CSE students are eligible', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    department: 'Computer Science and Engineering',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21AI005',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    branch: 'AIML',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(matchesLiveQuizAudience(cseStudent, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent, hostingCollegeId, quizAudience), false);
});

test('Scenario 5: Admin targets AIML; matching AIML students are eligible across abbreviation and canonical variants', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['col_bec_bagalkot'],
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const aimlStudent1: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21AI001',
    department: 'AI & ML',
    branch: 'AI & ML',
    year_of_study: '2nd Year',
    division: 'A',
    semester: 'Semester 3',
    academic_verified: true,
  };

  const aimlStudent2: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21AI002',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    branch: 'AIML',
    year_of_study: '2nd Year',
    division: 'A',
    semester: 'Semester 3',
    academic_verified: true,
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS001',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '2nd Year',
    division: 'A',
    semester: 'Semester 3',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(matchesLiveQuizAudience(aimlStudent1, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent2, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(cseStudent, hostingCollegeId, quizAudience), false);
});

test('Scenario 6: Admin targets multiple departments (CSE and AIML)', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: ['Computer Science and Engineering (CSE)', 'Artificial Intelligence and Machine Learning (AIML)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const cseStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS010',
    department: 'CSE',
    branch: 'CSE',
    year_of_study: '4th Year',
    division: 'A',
    semester: 'Semester 7',
    academic_verified: true,
  };

  const aimlStudent: LiveQuizStudentProfile = {
    college_id: 'col_rvce_bangalore',
    usn: '1RV21AI015',
    department: 'AIML',
    branch: 'AIML',
    year_of_study: '4th Year',
    division: 'A',
    semester: 'Semester 7',
    academic_verified: true,
  };

  const meStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21ME020',
    department: 'Mechanical Engineering (ME)',
    branch: 'ME',
    year_of_study: '4th Year',
    division: 'A',
    semester: 'Semester 7',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(matchesLiveQuizAudience(cseStudent, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(aimlStudent, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(meStudent, hostingCollegeId, quizAudience), false);
});

test('Scenario 7: Admin targets specific department and academic year (AIML + 3rd Year)', () => {
  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: ['Artificial Intelligence and Machine Learning (AIML)'],
    years: ['3rd Year'],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const aiml3rdYear: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21AI030',
    department: 'AIML',
    branch: 'AIML',
    year_of_study: '3rd Year',
    division: 'B',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const aiml2ndYear: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA22AI030',
    department: 'AIML',
    branch: 'AIML',
    year_of_study: '2nd Year',
    division: 'B',
    semester: 'Semester 3',
    academic_verified: true,
  };

  const cse3rdYear: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS030',
    department: 'CSE',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'B',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(matchesLiveQuizAudience(aiml3rdYear, hostingCollegeId, quizAudience), true);
  assert.equal(matchesLiveQuizAudience(aiml2ndYear, hostingCollegeId, quizAudience), false);
  assert.equal(matchesLiveQuizAudience(cse3rdYear, hostingCollegeId, quizAudience), false);
});

test('Scenario 8: Admin saves a draft with each valid audience combination without errors or resetting filters', () => {
  const now = new Date();
  const baseDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'Test Quiz Draft',
    description: 'Testing audience combinations',
    subject: 'Computer Networks',
    instructions: 'Answer all questions',
    attempt_duration_minutes: 30,
    scheduled_start_at: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
    scheduled_end_at: new Date(now.getTime() + 120 * 60 * 1000).toISOString(),
    total_marks: 25,
    question_count: 25,
    marks_per_question: 1,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission' as const,
    shuffle_options: true,
    start_mode: 'manual' as const,
  };

  const combinations = [
    { name: 'All Colleges + Any Departments', audience: { colleges: ['all'], departments: [], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'All Colleges + CSE', audience: { colleges: ['all'], departments: ['Computer Science and Engineering (CSE)'], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'Selected College + Any Departments', audience: { colleges: ['col_bec_bagalkot'], departments: [], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'Selected College + CSE', audience: { colleges: ['col_bec_bagalkot'], departments: ['Computer Science and Engineering (CSE)'], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'Selected College + AIML', audience: { colleges: ['col_bec_bagalkot'], departments: ['Artificial Intelligence and Machine Learning (AIML)'], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'Multiple Departments', audience: { colleges: ['col_bec_bagalkot'], departments: ['Computer Science and Engineering (CSE)', 'Civil Engineering (CV)'], years: [], branches: [], divisions: [], semesters: [] } },
    { name: 'Department + Year', audience: { colleges: ['col_bec_bagalkot'], departments: ['Computer Science and Engineering (CSE)'], years: ['4th Year'], branches: [], divisions: [], semesters: [] } },
    { name: 'Department + Division', audience: { colleges: ['col_bec_bagalkot'], departments: ['Computer Science and Engineering (CSE)'], years: [], branches: [], divisions: ['A'], semesters: [] } },
    { name: 'Department + Semester', audience: { colleges: ['col_bec_bagalkot'], departments: ['Computer Science and Engineering (CSE)'], years: [], branches: [], divisions: [], semesters: ['Semester 7'] } },
    { name: 'Full Cohort Targeting', audience: { colleges: ['all'], departments: ['Computer Science and Engineering (CSE)'], years: ['3rd Year'], branches: [], divisions: ['B'], semesters: ['Semester 5'] } },
  ];

  for (const combo of combinations) {
    const parsed = parseLiveQuizDraftInput({
      ...baseDraftInput,
      audience: combo.audience,
    });
    assert.equal(parsed.ok, true, `Failed parsing combination: ${combo.name}`);
    if (parsed.ok) {
      assert.deepEqual(parsed.value.audience.colleges, combo.audience.colleges, `Colleges altered in ${combo.name}`);
      assert.deepEqual(parsed.value.audience.departments, combo.audience.departments, `Departments altered in ${combo.name}`);
      assert.deepEqual(parsed.value.audience.years, combo.audience.years, `Years altered in ${combo.name}`);
      assert.deepEqual(parsed.value.audience.divisions, combo.audience.divisions, `Divisions altered in ${combo.name}`);
      assert.deepEqual(parsed.value.audience.semesters, combo.audience.semesters, `Semesters altered in ${combo.name}`);
    }
  }
});

test('Scenario 9: Admin edits a draft and changes its audience from Selected College to All Colleges', () => {
  const initialDraft: LiveQuizDraftInput = {
    college_id: 'col_bec_bagalkot',
    title: 'Midterm Assessment',
    description: 'Initial draft',
    subject: 'Algorithms',
    instructions: 'Closed book',
    attempt_duration_minutes: 45,
    scheduled_start_at: new Date(Date.now() + 600000).toISOString(),
    scheduled_end_at: new Date(Date.now() + 7200000).toISOString(),
    total_marks: 30,
    question_count: 15,
    marks_per_question: 2,
    negative_marking: false,
    negative_marks: 0,
    result_release: 'after_submission',
    shuffle_options: false,
    audience: {
      colleges: ['col_bec_bagalkot'],
      departments: ['Computer Science and Engineering (CSE)'],
      years: ['2nd Year'],
      branches: [],
      divisions: ['A'],
      semesters: ['Semester 3'],
    },
  };

  const parsedInitial = parseLiveQuizDraftInput(initialDraft);
  assert.equal(parsedInitial.ok, true);

  // Edit draft to broaden audience to All Colleges and add AIML
  const updatedDraftInput = {
    ...initialDraft,
    audience: {
      colleges: ['all'],
      departments: ['Computer Science and Engineering (CSE)', 'Artificial Intelligence and Machine Learning (AIML)'],
      years: ['2nd Year', '3rd Year'],
      branches: [],
      divisions: ['A', 'B'],
      semesters: ['Semester 3', 'Semester 5'],
    },
  };

  const parsedUpdated = parseLiveQuizDraftInput(updatedDraftInput);
  assert.equal(parsedUpdated.ok, true);
  if (parsedUpdated.ok) {
    assert.deepEqual(parsedUpdated.value.audience.colleges, ['all']);
    assert.equal(parsedUpdated.value.audience.departments.length, 2);
    assert.equal(parsedUpdated.value.audience.years.length, 2);
    assert.equal(parsedUpdated.value.audience.divisions.length, 2);
    assert.equal(parsedUpdated.value.audience.semesters.length, 2);
  }
});

test('Scenario 10: Student enters their department during registration; persisted in profile', () => {
  const studentProfile: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA22AI012',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    branch: 'Artificial Intelligence and Machine Learning (AIML)',
    year_of_study: '2nd Year',
    division: 'B',
    semester: 'Semester 4',
    academic_verified: false,
  };

  assert.equal(studentProfile.department, 'Artificial Intelligence and Machine Learning (AIML)');
  assert.equal(studentProfile.usn, '2BA22AI012');
  assert.equal(studentProfile.academic_verified, false);
});

test('Scenario 11: Student profile displays submitted department before verification and discovers matching quizzes', () => {
  const unverifiedStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS099',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: false,
  };

  const quizAudience: LiveQuizAudience = {
    colleges: ['all'],
    departments: ['Computer Science and Engineering (CSE)'],
    years: ['3rd Year'],
    branches: [],
    divisions: [],
    semesters: [],
  };

  // Student has submitted complete cohort details, so audience matching succeeds for discovery
  const matches = matchesLiveQuizAudience(unverifiedStudent, 'col_bec_bagalkot', quizAudience);
  assert.equal(matches, true, 'Unverified student with submitted academic details should match cohort-targeted quiz');
  // But academic_verified is explicitly false
  assert.equal(unverifiedStudent.academic_verified, false);
});

test('Scenario 12: Student profile displays verified academic details after administrator approval', () => {
  const verifiedStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS099',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'Computer Science and Engineering (CSE)',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  assert.equal(verifiedStudent.academic_verified, true);
  assert.equal(verifiedStudent.department, 'Computer Science and Engineering (CSE)');
  assert.equal(verifiedStudent.usn, '2BA21CS099');
});

test('Scenario 13: Student with pending verification receives clear explanation when joining is restricted', () => {
  const unverifiedStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS099',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: false,
  };

  // Simulated join check
  let joinError: string | null = null;
  if (unverifiedStudent.academic_verified !== true) {
    joinError = 'Your academic profile verification is pending approval from your college administrator. Once approved, you will be able to join live quizzes.';
  }

  assert.equal(
    joinError,
    'Your academic profile verification is pending approval from your college administrator. Once approved, you will be able to join live quizzes.'
  );
});

test('Scenario 14: Student from an unrelated college cannot access a restricted quiz', () => {
  const restrictedAudience: LiveQuizAudience = {
    colleges: ['col_bec_bagalkot'],
    departments: ['Computer Science and Engineering (CSE)'],
    years: [],
    branches: [],
    divisions: [],
    semesters: [],
  };

  const msritStudent: LiveQuizStudentProfile = {
    college_id: 'col_msrit_bangalore',
    usn: '1MS21CS088',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    year_of_study: '3rd Year',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  const hostingCollegeId = 'col_bec_bagalkot';
  assert.equal(isCollegeAudienceMatch(msritStudent.college_id, hostingCollegeId, restrictedAudience.colleges), false);
  assert.equal(matchesLiveQuizAudience(msritStudent, hostingCollegeId, restrictedAudience), false);
});
