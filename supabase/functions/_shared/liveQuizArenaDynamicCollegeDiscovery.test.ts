import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_QUIZ_ARENA_ACTIONS,
  isCollegeAudienceMatch,
  matchesLiveQuizAudience,
  resolveAudienceCollegeLabel,
  buildActiveAudienceFilterText,
  getDraftAudienceScope,
  buildDraftAudienceColleges,
  formatYearLabel,
  formatDivisionLabel,
  formatSemesterLabel,
  isDepartmentMatch,
  isYearMatch,
  isSemesterMatch,
  type LiveQuizAudience,
  type LiveQuizStudentProfile,
  type RegisteredAudienceCollege,
} from './liveQuizArenaContract.ts';

describe('Live Quiz Arena: Dynamic College Discovery and Audience Targeting', () => {
  const registeredColleges: RegisteredAudienceCollege[] = [
    { id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College', student_count: 3 },
    { id: 'col_rvce_bengaluru', name: 'RV College of Engineering', student_count: 1 },
  ];

  const adminColleges = [
    { id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' },
  ];

  const becStudent: LiveQuizStudentProfile = {
    college_id: 'col_bec_bagalkot',
    usn: '2BA24CS001',
    department: 'Computer Science and Engineering (CSE)',
    year_of_study: '1st Year',
    branch: 'Computer Science and Engineering (CSE)',
    division: 'A',
    semester: 'Semester 1',
    academic_verified: true,
  };

  const rvceStudent: LiveQuizStudentProfile = {
    college_id: 'col_rvce_bengaluru',
    usn: '1RV24IS001',
    department: 'Information Science and Engineering (ISE)',
    year_of_study: '3rd Year',
    branch: 'Information Science and Engineering (ISE)',
    division: 'A',
    semester: 'Semester 5',
    academic_verified: true,
  };

  it('defines the listRegisteredColleges action in LIVE_QUIZ_ARENA_ACTIONS', () => {
    assert.equal(LIVE_QUIZ_ARENA_ACTIONS.listRegisteredColleges, 'list_registered_colleges');
  });

  it('formats discovered colleges correctly for the audience scope dropdown', () => {
    const defaultOption = { value: 'all', label: '🌐 All Colleges / All Eligible College Students' };
    assert.equal(defaultOption.value, 'all');

    const options = registeredColleges.map((c) => ({
      value: c.id,
      label: `🏛️ ${c.name} (Only this college)`,
    }));

    assert.equal(options.length, 2);
    assert.deepEqual(options[0], {
      value: 'col_bec_bagalkot',
      label: '🏛️ Basaveshwar Engineering College (Only this college)',
    });
    assert.deepEqual(options[1], {
      value: 'col_rvce_bengaluru',
      label: '🏛️ RV College of Engineering (Only this college)',
    });
  });

  // Scenario 1: Select "All Colleges" -> Active Audience Filter displays "All Registered Colleges · All Departments · All Years · All Divisions · All Semesters"
  it('Scenario 1: Active Audience Filter displays "All Registered Colleges · All Departments · All Years · All Divisions · All Semesters" when All Colleges is selected', () => {
    const filterText = buildActiveAudienceFilterText(
      'all',
      registeredColleges,
      adminColleges,
      [],
      [],
      [],
      []
    );
    assert.equal(
      filterText,
      'All Registered Colleges · All Departments · All Years · All Divisions · All Semesters'
    );
  });

  // Scenario 2: Select "Basaveshwar Engineering College" -> Active Audience Filter displays "Basaveshwar Engineering College · All Departments · All Years · All Divisions · All Semesters"
  it('Scenario 2: Active Audience Filter displays "Basaveshwar Engineering College · All Departments · All Years · All Divisions · All Semesters" when BEC is selected', () => {
    const filterText = buildActiveAudienceFilterText(
      'col_bec_bagalkot',
      registeredColleges,
      adminColleges,
      [],
      [],
      [],
      []
    );
    assert.equal(
      filterText,
      'Basaveshwar Engineering College · All Departments · All Years · All Divisions · All Semesters'
    );
  });

  // Scenario 3: Change to "RV College of Engineering" -> Active Audience Filter immediately updates to "RV College of Engineering · All Departments · All Years · All Divisions · All Semesters"
  it('Scenario 3: Active Audience Filter immediately updates to "RV College of Engineering · All Departments · All Years · All Divisions · All Semesters" when RV College is selected', () => {
    const filterText = buildActiveAudienceFilterText(
      'col_rvce_bengaluru',
      registeredColleges,
      adminColleges,
      [],
      [],
      [],
      []
    );
    assert.equal(
      filterText,
      'RV College of Engineering · All Departments · All Years · All Divisions · All Semesters'
    );
  });

  // Scenario 4: Select RV College + ISE + 3rd Year + Division A + Semester 5 -> Active Audience Filter displays complete target
  it('Scenario 4: Active Audience Filter displays "RV College of Engineering · Information Science and Engineering (ISE) · 3rd Year · Division A · Semester 5"', () => {
    const filterText = buildActiveAudienceFilterText(
      'col_rvce_bengaluru',
      registeredColleges,
      adminColleges,
      ['Information Science and Engineering (ISE)'],
      ['3rd Year'],
      ['A'],
      ['Semester 5']
    );
    assert.equal(
      filterText,
      'RV College of Engineering · Information Science and Engineering (ISE) · 3rd Year · Division A · Semester 5'
    );
  });

  // Scenario 5: Payload generation (toDraftInput) with RV College preserves audience.colleges = ['col_rvce_bengaluru']
  it('Scenario 5: Draft payload generation preserves audience.colleges = ["col_rvce_bengaluru"] without falling back to host college', () => {
    const audienceColleges = buildDraftAudienceColleges('col_rvce_bengaluru', 'col_bec_bagalkot');
    assert.deepEqual(audienceColleges, ['col_rvce_bengaluru']);

    const allAudienceColleges = buildDraftAudienceColleges('all', 'col_bec_bagalkot');
    assert.deepEqual(allAudienceColleges, ['all']);
  });

  // Scenario 6: Draft restoration (formFromDraft) restores form.audience_scope = 'col_rvce_bengaluru'
  it('Scenario 6: Draft restoration correctly extracts audience_scope from saved audience.colleges', () => {
    const restoredScope = getDraftAudienceScope(['col_rvce_bengaluru'], 'col_bec_bagalkot');
    assert.equal(restoredScope, 'col_rvce_bengaluru');

    const restoredAllScope = getDraftAudienceScope(['all'], 'col_bec_bagalkot');
    assert.equal(restoredAllScope, 'all');

    const restoredEmptyScope = getDraftAudienceScope([], 'col_bec_bagalkot');
    assert.equal(restoredEmptyScope, 'all');
  });

  // Scenario 7: RV student matches RV-targeted quiz
  it('Scenario 7: RV College student matches RV-targeted quiz even when hosted by BEC admin', () => {
    const hostingCollegeId = 'col_bec_bagalkot';
    const rvceAudience: LiveQuizAudience = {
      colleges: ['col_rvce_bengaluru'],
      departments: ['Information Science and Engineering (ISE)'],
      years: ['3rd Year'],
      branches: [],
      divisions: ['A'],
      semesters: ['Semester 5'],
    };

    assert.equal(
      isCollegeAudienceMatch(rvceStudent.college_id, hostingCollegeId, rvceAudience.colleges),
      true,
      'RVCE student college must match'
    );
    assert.equal(
      matchesLiveQuizAudience(rvceStudent, hostingCollegeId, rvceAudience),
      true,
      'RVCE student must match full audience criteria'
    );
  });

  // Scenario 8: BEC student does NOT match RV-targeted quiz
  it('Scenario 8: BEC student is strictly rejected from RV-targeted quiz even though quiz was hosted by BEC admin', () => {
    const hostingCollegeId = 'col_bec_bagalkot';
    const rvceAudience: LiveQuizAudience = {
      colleges: ['col_rvce_bengaluru'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    };

    assert.equal(
      isCollegeAudienceMatch(becStudent.college_id, hostingCollegeId, rvceAudience.colleges),
      false,
      'BEC student must be rejected for college match on RVCE quiz'
    );
    assert.equal(
      matchesLiveQuizAudience(becStudent, hostingCollegeId, rvceAudience),
      false,
      'BEC student must be rejected for full match on RVCE quiz'
    );
  });

  // Scenario 9: Students from both colleges match an All Colleges quiz
  it('Scenario 9: Students from both BEC and RVCE match an All Colleges quiz', () => {
    const hostingCollegeId = 'col_bec_bagalkot';
    const allCollegesAudience: LiveQuizAudience = {
      colleges: ['all'],
      departments: [],
      years: [],
      branches: [],
      divisions: [],
      semesters: [],
    };

    assert.equal(isCollegeAudienceMatch(becStudent.college_id, hostingCollegeId, allCollegesAudience.colleges), true);
    assert.equal(isCollegeAudienceMatch(rvceStudent.college_id, hostingCollegeId, allCollegesAudience.colleges), true);

    // Both pass academic verification and full audience check
    assert.equal(matchesLiveQuizAudience(becStudent, hostingCollegeId, allCollegesAudience), true);
    assert.equal(matchesLiveQuizAudience(rvceStudent, hostingCollegeId, allCollegesAudience), true);
  });

  // Scenario 10: Changing college cleanses stale department filters while preserving shared valid filters
  it('Scenario 10: Cleanses departments not valid for new college while preserving shared year/division', () => {
    // Suppose BEC had CSE selected, year 3rd Year, division A
    const previousSelectedDepartments = ['Computer Science and Engineering (CSE)'];
    const previousSelectedYears = ['3rd Year'];
    const previousSelectedDivisions = ['A'];

    // RVCE options loaded from database: only ISE and ECE available
    const rvceOptions = {
      departments: ['Information Science and Engineering (ISE)', 'Electronics and Communication Engineering (ECE)'],
      years: ['1st Year', '2nd Year', '3rd Year', '4th Year'],
      divisions: ['A', 'B'],
      semesters: ['Semester 5', 'Semester 6'],
    };

    // Filter departments: CSE does NOT exist in RVCE options
    const cleansedDepartments = previousSelectedDepartments.filter((dept) =>
      rvceOptions.departments.some((loadedDept) => isDepartmentMatch(dept, loadedDept))
    );
    assert.deepEqual(cleansedDepartments, [], 'Stale CSE department must be cleansed');

    // Filter years: 3rd Year DOES exist in RVCE options
    const preservedYears = previousSelectedYears.filter((yr) =>
      rvceOptions.years.some((vy) => isYearMatch(yr, vy))
    );
    assert.deepEqual(preservedYears, ['3rd Year'], 'Valid 3rd Year must be preserved');

    // Filter divisions: Division A exists in standard/loaded divisions
    const preservedDivisions = previousSelectedDivisions.filter((div) =>
      rvceOptions.divisions.includes(div)
    );
    assert.deepEqual(preservedDivisions, ['A'], 'Valid Division A must be preserved');
  });

  // Scenario 11: Draft editing preserves the correct audience
  it('Scenario 11: Re-saving an existing draft loaded with RV College retains col_rvce_bengaluru', () => {
    const existingDraft = {
      id: 'quiz_123',
      college_id: 'col_bec_bagalkot',
      title: 'Inter-College Test',
      audience: {
        colleges: ['col_rvce_bengaluru'],
        departments: ['Information Science and Engineering (ISE)'],
        years: ['3rd Year'],
        branches: [],
        divisions: ['A'],
        semesters: ['Semester 5'],
      },
    };

    // Form restored from draft
    const restoredAudienceScope = getDraftAudienceScope(existingDraft.audience.colleges, existingDraft.college_id);
    assert.equal(restoredAudienceScope, 'col_rvce_bengaluru');

    // Admin edits other fields (e.g. title) without changing college
    const updatedAudienceColleges = buildDraftAudienceColleges(restoredAudienceScope, existingDraft.college_id);
    assert.deepEqual(updatedAudienceColleges, ['col_rvce_bengaluru'], 'Must NOT revert to col_bec_bagalkot');
  });

  // Scenario 12: Admin default college is NEVER substituted for the selected audience scope in active filter
  it('Scenario 12: Admin default college (BEC) is NEVER substituted when audience_scope is RVCE or all', () => {
    // Admin only has membership in BEC:
    const adminMemberships = [{ id: 'col_bec_bagalkot', name: 'Basaveshwar Engineering College' }];

    // Active filter for RVCE:
    const rvFilter = buildActiveAudienceFilterText('col_rvce_bengaluru', registeredColleges, adminMemberships);
    assert.match(rvFilter, /^RV College of Engineering/);
    assert.doesNotMatch(rvFilter, /Basaveshwar/);

    // Active filter for All Colleges:
    const allFilter = buildActiveAudienceFilterText('all', registeredColleges, adminMemberships);
    assert.match(allFilter, /^All Registered Colleges/);
    assert.doesNotMatch(allFilter, /Basaveshwar/);
  });
});
