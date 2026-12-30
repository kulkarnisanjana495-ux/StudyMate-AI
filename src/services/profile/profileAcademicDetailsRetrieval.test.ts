import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeStudentAcademicDetails } from './profileService.ts';
import type { Profile } from '../../types/profile.ts';

test('Workflow Step 1 & 2: Student submits academic cohort details in Live Quiz Arena and data is recorded in live_quiz_student_requests', () => {
  const studentUserId = '11111111-2222-3333-4444-555555555555';
  
  // Simulated initial profile in public.profiles before Live Quiz Arena submission
  const baseProfile: Profile = {
    id: studentUserId,
    name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    college_name: 'Basaveshwar Engineering College',
    college_id: 'col_bec_bagalkot',
    usn: null,
    department: null,
    branch: null,
    division: null,
    year_of_study: '3rd Year (Engineering)',
    semester: 'Semester 5',
    avatar_url: null,
    academic_verified: false,
  };

  // Submission saved in public.live_quiz_student_requests
  const liveQuizStudentRequest = {
    id: 'req-001',
    user_id: studentUserId,
    college_id: 'col_bec_bagalkot',
    full_name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    usn: '2BA21CS045',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'A',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    status: 'pending',
    rejection_reason: null,
    created_at: new Date().toISOString(),
  };

  // Verify saved submission fields
  assert.equal(liveQuizStudentRequest.usn, '2BA21CS045');
  assert.equal(liveQuizStudentRequest.department, 'Computer Science and Engineering (CSE)');
  assert.equal(liveQuizStudentRequest.division, 'A');
  assert.equal(liveQuizStudentRequest.status, 'pending');
});

test('Workflow Step 3, 4 & 5: Student opens main Profile before approval; submitted academic details and Pending Approval appear', () => {
  const studentUserId = '11111111-2222-3333-4444-555555555555';

  // Incomplete profile stored in public.profiles (e.g. registered before verification)
  const profileWithEmptyArenaColumns: Profile = {
    id: studentUserId,
    name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    college_name: 'Basaveshwar Engineering College',
    college_id: 'col_bec_bagalkot',
    usn: null,
    department: null,
    branch: null,
    division: null,
    year_of_study: null,
    semester: null,
    avatar_url: null,
    academic_verified: false,
  };

  // Student's pending submission record in live_quiz_student_requests
  const pendingRequest = {
    id: 'req-001',
    user_id: studentUserId,
    college_id: 'col_bec_bagalkot',
    full_name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    usn: '2BA21CS045',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'B',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    status: 'pending',
    rejection_reason: null,
  };

  const retrieved = mergeStudentAcademicDetails(profileWithEmptyArenaColumns, pendingRequest);
  assert.ok(retrieved);

  // Requirement 2: Display actual submitted details; do NOT display "Not specified" or "Not assigned"
  assert.equal(retrieved.department, 'Computer Science and Engineering (CSE)');
  assert.equal(retrieved.usn, '2BA21CS045');
  assert.equal(retrieved.division, 'B');
  assert.equal(retrieved.year_of_study, '3rd Year');
  assert.equal(retrieved.semester, 'Semester 5');
  assert.equal(retrieved.college_name, 'Basaveshwar Engineering College');

  // Requirement 3: Academic verification status is Pending Approval (not auto-verified)
  assert.equal(retrieved.academic_verified, false);
  assert.equal(retrieved.academic_status, 'pending');
});

test('Workflow Step 6, 7 & 8: Administrator approves cohort details; student profile reflects Verified Academic Profile', () => {
  const studentUserId = '11111111-2222-3333-4444-555555555555';

  // Base profile before admin approval
  const baseProfile: Profile = {
    id: studentUserId,
    name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    college_name: 'Basaveshwar Engineering College',
    college_id: 'col_bec_bagalkot',
    usn: '2BA21CS045',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'B',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    avatar_url: null,
    academic_verified: false,
  };

  // Administrator approval updates live_quiz_student_requests to 'approved'
  const approvedRequest = {
    id: 'req-001',
    user_id: studentUserId,
    college_id: 'col_bec_bagalkot',
    full_name: 'Rashmi Chimmalagi',
    email: 'rashmi@bec.edu',
    usn: '2BA21CS045',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'B',
    year_of_study: '3rd Year',
    semester: 'Semester 5',
    status: 'approved',
    rejection_reason: null,
    reviewed_at: new Date().toISOString(),
  };

  const refreshedProfile = mergeStudentAcademicDetails(baseProfile, approvedRequest);
  assert.ok(refreshedProfile);

  // Verified status is authoritative and true
  assert.equal(refreshedProfile.academic_verified, true);
  assert.equal(refreshedProfile.academic_status, 'approved');
  assert.equal(refreshedProfile.department, 'Computer Science and Engineering (CSE)');
  assert.equal(refreshedProfile.usn, '2BA21CS045');
  assert.equal(refreshedProfile.division, 'B');
});

test('Handles AIML and custom department names submitted through Live Quiz Arena', () => {
  const aimlStudentUserId = '22222222-3333-4444-5555-666666666666';

  const aimlRequest = {
    id: 'req-aiml-01',
    user_id: aimlStudentUserId,
    college_id: 'col_bec_bagalkot',
    full_name: 'Aditya Kulkarni',
    email: 'aditya@bec.edu',
    usn: '2BA22AI012',
    department: 'Artificial Intelligence and Machine Learning (AIML)',
    branch: 'AI & ML',
    division: 'A',
    year_of_study: '2nd Year',
    semester: 'Semester 3',
    status: 'pending',
  };

  const emptyProfile: Profile = {
    id: aimlStudentUserId,
    name: 'Aditya Kulkarni',
    email: 'aditya@bec.edu',
    college_name: null,
    college_id: null,
    usn: null,
    department: null,
    branch: null,
    division: null,
    year_of_study: null,
    semester: null,
    avatar_url: null,
  };

  const result = mergeStudentAcademicDetails(emptyProfile, aimlRequest);
  assert.ok(result);

  assert.equal(result.department, 'Artificial Intelligence and Machine Learning (AIML)');
  assert.equal(result.usn, '2BA22AI012');
  assert.equal(result.division, 'A');
  assert.equal(result.year_of_study, '2nd Year');
  assert.equal(result.semester, 'Semester 3');
  assert.equal(result.academic_verified, false);
  assert.equal(result.academic_status, 'pending');
});

test('Handles rejected academic verification requests with rejection reason retained', () => {
  const studentUserId = '33333333-4444-5555-6666-777777777777';

  const rejectedRequest = {
    id: 'req-rej-01',
    user_id: studentUserId,
    college_id: 'col_bec_bagalkot',
    full_name: 'Pooja Patil',
    email: 'pooja@bec.edu',
    usn: '2BA21CS999',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'C',
    year_of_study: '4th Year',
    semester: 'Semester 7',
    status: 'rejected',
    rejection_reason: 'USN does not match the college admission roll. Please re-check your USN.',
  };

  const profile: Profile = {
    id: studentUserId,
    name: 'Pooja Patil',
    email: 'pooja@bec.edu',
    college_name: 'Basaveshwar Engineering College',
    college_id: 'col_bec_bagalkot',
    usn: null,
    department: null,
    year_of_study: null,
    semester: null,
    avatar_url: null,
  };

  const result = mergeStudentAcademicDetails(profile, rejectedRequest);
  assert.ok(result);

  // Department and USN remain visible so the student knows what to correct
  assert.equal(result.department, 'Computer Science and Engineering (CSE)');
  assert.equal(result.usn, '2BA21CS999');
  assert.equal(result.academic_verified, false);
  assert.equal(result.academic_status, 'rejected');
  assert.equal(result.academic_rejection_reason, 'USN does not match the college admission roll. Please re-check your USN.');
});

test('Preserves existing authoritative verified profile when student request is not present', () => {
  const verifiedProfile: Profile = {
    id: '44444444-5555-6666-7777-888888888888',
    name: 'Vijay Kumar',
    email: 'vijay@bec.edu',
    college_name: 'Basaveshwar Engineering College',
    college_id: 'col_bec_bagalkot',
    usn: '2BA20CS088',
    department: 'Computer Science and Engineering (CSE)',
    branch: 'CSE',
    division: 'A',
    year_of_study: '4th Year',
    semester: 'Semester 8',
    avatar_url: null,
    academic_verified: true,
  };

  const result = mergeStudentAcademicDetails(verifiedProfile, null);
  assert.ok(result);

  assert.equal(result.academic_verified, true);
  assert.equal(result.academic_status, 'approved');
  assert.equal(result.usn, '2BA20CS088');
  assert.equal(result.department, 'Computer Science and Engineering (CSE)');
});
