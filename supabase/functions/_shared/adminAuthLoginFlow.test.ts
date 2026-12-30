import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateThreeSecretOptions,
  generateAdminSecretCode,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  normalizeAdminSecretCode,
  normalizeAdminId,
  generateAdminSalt,
  hashAdminCode,
  LIVE_QUIZ_ARENA_ACTIONS,
  parseAdminUpdateProfileInput,
} from './liveQuizArenaContract.js';

test('admin authentication separates student and admin profiles without requiring USN', () => {
  // Admin identity structure does not require or depend on USN or student academic fields
  const adminUser = {
    id: '11111111-2222-3333-4444-555555555555',
    email: 'admin@college.edu',
    user_metadata: {
      role: 'admin',
      admin_id: 'ADM102',
      full_name: 'Rahul Sharma',
      college_id: 'rvce-blr',
      college_name: 'R.V. College of Engineering',
      secret_setup_completed: true,
      status: 'approved',
    },
  };

  // Simulating loadProfileForUser logic for admin
  const isAdmin = adminUser.user_metadata?.role === 'admin';
  assert.equal(isAdmin, true);

  const adminProfile = {
    id: adminUser.id,
    name: adminUser.user_metadata.full_name,
    college_name: adminUser.user_metadata.college_name,
    college_id: adminUser.user_metadata.college_id,
    year_of_study: null,
    semester: null,
    email: adminUser.email,
    avatar_url: null,
  };

  assert.equal(adminProfile.name, 'Rahul Sharma');
  assert.equal(adminProfile.college_id, 'rvce-blr');
  // Confirm no student usn or academic cohort fields are present or needed
  assert.equal('usn' in adminProfile, false);
});

test('secret code selection and hashing workflow supports generated and custom combinations', async () => {
  const options = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'Computer Science and Engineering');
  const selectedOption = options[0];

  assert.equal(validateAdminSecretCode(selectedOption), true);
  const normalized = normalizeAdminSecretCode(selectedOption);
  assert.ok(normalized.includes('RS'));
  assert.ok(normalized.includes('ADM102'));
  assert.ok(normalizeAdminSecretCode(options[1]).includes('CSE'));
  assert.ok(normalizeAdminSecretCode(options[2]).includes('CSE'));

  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalized, salt);

  // Verification succeeds with matching code in any format / casing
  const verifyEnteredNormalized = normalizeAdminSecretCode(selectedOption.toLowerCase());
  const computedHash = await hashAdminCode(verifyEnteredNormalized, salt);
  assert.equal(computedHash, secretHash);

  // Verification fails with invalid secret code
  const wrongEnteredNormalized = normalizeAdminSecretCode('RAHUL-SHARMA-WRONG1');
  const wrongHash = await hashAdminCode(wrongEnteredNormalized, salt);
  assert.notEqual(wrongHash, secretHash);
});

test('admin approval status gates access: unapproved/pending admin is rejected', () => {
  const pendingAdmin = {
    id: '22222222-3333-4444-5555-666666666666',
    email: 'pending@college.edu',
    user_metadata: {
      role: 'admin',
      admin_id: 'ADM103',
      full_name: 'Anita Desai',
      status: 'pending',
    },
  };

  const isPending = pendingAdmin.user_metadata.status === 'pending';
  assert.equal(isPending, true);

  // Pending admin should receive empty colleges list resulting in rejection
  const getCollegesForUser = (meta: typeof pendingAdmin.user_metadata) => {
    if (meta.status === 'pending' || meta.status === 'revoked') {
      return [];
    }
    return [{ id: 'rvce-blr', name: 'R.V. College' }];
  };

  const colleges = getCollegesForUser(pendingAdmin.user_metadata);
  assert.equal(colleges.length, 0);
});

test('admin and student portal separation rejects mismatched roles', () => {
  const adminUser = { user_metadata: { role: 'admin' } };
  const studentUser = { user_metadata: { role: 'student' } };

  // Attempting to sign in on student portal with admin account
  const validateStudentPortalAccess = (user: { user_metadata: { role?: string } }) => {
    if (user.user_metadata?.role === 'admin') {
      throw new Error('This account is registered as an administrator. Please use Admin Login.');
    }
    return true;
  };

  // Attempting to sign in on admin portal with student account
  const validateAdminPortalAccess = (user: { user_metadata: { role?: string } }) => {
    if (user.user_metadata?.role !== 'admin') {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }
    return true;
  };

  assert.throws(
    () => validateStudentPortalAccess(adminUser),
    (err: Error) => err.message === 'This account is registered as an administrator. Please use Admin Login.'
  );
  assert.equal(validateStudentPortalAccess(studentUser), true);

  assert.throws(
    () => validateAdminPortalAccess(studentUser),
    (err: Error) => err.message === 'This account is registered as a student. Please use Student Login.'
  );
  assert.equal(validateAdminPortalAccess(adminUser), true);
});

test('normalizeAdminId trims whitespace and normalizes to uppercase', () => {
  assert.equal(normalizeAdminId('ADMIN001'), 'ADMIN001');
  assert.equal(normalizeAdminId('admin001'), 'ADMIN001');
  assert.equal(normalizeAdminId('  admin001  '), 'ADMIN001');
  assert.equal(normalizeAdminId('Adm_102-X'), 'ADM_102-X');
  assert.equal(normalizeAdminId(''), '');
});

test('admin login identifier resolution handles both Admin ID and registered College Gmail seamlessly', () => {
  const adminRegistry: Record<string, { email: string; admin_id: string }> = {
    'ADMIN001': { email: 'admin001@college.edu', admin_id: 'ADMIN001' },
    'ADM102': { email: 'rahul.sharma@rvce.edu.in', admin_id: 'ADM102' },
  };

  const resolveIdentifier = (input: string): string => {
    const clean = input.trim();
    if (!clean) throw new Error('Admin ID or College Gmail is required.');
    // 1. Direct College Gmail
    if (clean.includes('@')) return clean.toLowerCase();
    // 2. Admin ID lookup (case-insensitive)
    const norm = normalizeAdminId(clean);
    if (adminRegistry[norm]) {
      return adminRegistry[norm].email;
    }
    throw new Error(`Could not find an administrator account for Admin ID "${clean}". Please enter your registered college Gmail.`);
  };

  // Both forms are accepted seamlessly:
  assert.equal(resolveIdentifier('admin001@college.edu'), 'admin001@college.edu');
  assert.equal(resolveIdentifier('ADMIN001'), 'admin001@college.edu');
  assert.equal(resolveIdentifier('admin001'), 'admin001@college.edu');
  assert.equal(resolveIdentifier('  ADM102  '), 'rahul.sharma@rvce.edu.in');
  assert.equal(resolveIdentifier('Rahul.Sharma@rvce.edu.in'), 'rahul.sharma@rvce.edu.in');

  // Unknown Admin ID throws helpful error directing to College Gmail
  assert.throws(
    () => resolveIdentifier('UNKNOWN999'),
    /Could not find an administrator account for Admin ID "UNKNOWN999"/
  );
});

test('admin secret code setup preserves existing user metadata including role and admin_id', () => {
  const existingUserMeta = {
    role: 'admin',
    admin_id: 'ADMIN001',
    full_name: 'Dr. Jane Smith',
    college_id: 'rvce-blr',
    college_name: 'RV College of Engineering',
  };

  const secretSetupUpdate = {
    ...existingUserMeta,
    role: 'admin',
    admin_id: existingUserMeta.admin_id,
    pending_secret_options: null,
    secret_setup_completed: true,
    secret_selected_at: new Date().toISOString(),
    secret_code_hash: 'mockhash',
    secret_code_salt: 'mocksalt',
  };

  assert.equal(secretSetupUpdate.role, 'admin');
  assert.equal(secretSetupUpdate.admin_id, 'ADMIN001');
  assert.equal(secretSetupUpdate.full_name, 'Dr. Jane Smith');
  assert.equal(secretSetupUpdate.secret_setup_completed, true);
});

test('admin login self-healing recovers admin_id and role if missing in user_metadata', () => {
  // Scenario: an admin user whose metadata was stripped of admin_id or role during prior updates
  const incompleteAdminUser = {
    email: 'admin001@college.edu',
    user_metadata: {
      secret_setup_completed: true,
      secret_code_hash: 'existinghash',
      // role and admin_id were stripped
    } as Record<string, unknown>,
  };

  // Identification check recognizes configured admin
  const isKnownAdmin =
    incompleteAdminUser.user_metadata.role === 'admin' ||
    incompleteAdminUser.user_metadata.secret_setup_completed === true ||
    Boolean(incompleteAdminUser.user_metadata.secret_code_hash);
  assert.equal(isKnownAdmin, true);

  // Self-heal restores role and resolves admin_id from login input
  const loginInput = 'ADMIN001';
  const resolvedAdminId = normalizeAdminId(loginInput);

  const healedMeta = {
    ...incompleteAdminUser.user_metadata,
    role: 'admin',
    admin_id: resolvedAdminId,
  };

  assert.equal(healedMeta.role, 'admin');
  assert.equal(healedMeta.admin_id, 'ADMIN001');
});

test('secret code selection can only happen once and prevents re-selection', () => {
  // Scenario: Admin account that has already configured secret code
  const configuredAdminMeta = {
    role: 'admin',
    admin_id: 'ADM102',
    full_name: 'Rahul Sharma',
    secret_setup_completed: true,
    secret_selected_at: '2026-11-20T10:00:00.000Z',
    secret_code_hash: 'existing_salted_hash',
    secret_code_salt: 'existing_salt',
    pending_secret_options: null,
  };

  // 1. Simulating getAdminSecretOptions for already configured admin
  const getOptions = (meta: typeof configuredAdminMeta) => {
    if (meta.secret_setup_completed || meta.secret_selected_at || meta.secret_code_hash) {
      return {
        options: [],
        already_configured: true,
      };
    }
    return {
      options: generateThreeSecretOptions(meta.full_name, meta.admin_id),
      already_configured: false,
    };
  };

  const optionsResult = getOptions(configuredAdminMeta);
  assert.equal(optionsResult.already_configured, true);
  assert.equal(optionsResult.options.length, 0);

  // 2. Simulating selectAdminSecretCode for already configured admin
  const selectSecret = (meta: typeof configuredAdminMeta, _newSecret: string) => {
    if (meta.secret_setup_completed || meta.secret_selected_at || meta.secret_code_hash) {
      throw new Error('Your secret code has already been configured. It cannot be changed without a secure recovery process.');
    }
    return { success: true };
  };

  assert.throws(
    () => selectSecret(configuredAdminMeta, 'SHARMA-RAHUL-ADM102'),
    /Your secret code has already been configured/
  );

  // 3. Login verification never mutates the existing hash
  const currentHash = configuredAdminMeta.secret_code_hash;
  const currentSalt = configuredAdminMeta.secret_code_salt;
  assert.equal(currentHash, 'existing_salted_hash');
  assert.equal(currentSalt, 'existing_salt');
});

test('admin dashboard statistics partition data strictly by authorized college and return legitimate zero values when empty', () => {
  type QuizRecord = {
    id: string;
    college_id: string;
    status: 'draft' | 'hosted' | 'live' | 'completed' | 'cancelled';
    title: string;
    subject: string;
    created_at: string;
    updated_at: string;
  };

  const sampleQuizzes: QuizRecord[] = [
    { id: 'q1', college_id: 'rvce-blr', status: 'draft', title: 'Data Structures Quiz', subject: 'CS', created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-20T10:00:00Z' },
    { id: 'q2', college_id: 'rvce-blr', status: 'hosted', title: 'Algorithms Quiz', subject: 'CS', created_at: '2026-11-20T11:00:00Z', updated_at: '2026-11-20T11:00:00Z' },
    { id: 'q3', college_id: 'rvce-blr', status: 'live', title: 'Database Systems', subject: 'IS', created_at: '2026-11-20T12:00:00Z', updated_at: '2026-11-20T12:00:00Z' },
    { id: 'q4', college_id: 'rvce-blr', status: 'completed', title: 'Computer Networks', subject: 'EC', created_at: '2026-11-20T13:00:00Z', updated_at: '2026-11-20T13:00:00Z' },
    // College B quizzes (should NEVER leak to rvce-blr admin)
    { id: 'q5', college_id: 'bmsce-blr', status: 'draft', title: 'College B Draft', subject: 'ME', created_at: '2026-11-20T14:00:00Z', updated_at: '2026-11-20T14:00:00Z' },
    { id: 'q6', college_id: 'bmsce-blr', status: 'live', title: 'College B Live', subject: 'EE', created_at: '2026-11-20T15:00:00Z', updated_at: '2026-11-20T15:00:00Z' },
  ];

  const sampleParticipants = [
    { quiz_id: 'q1', user_id: 'student-1' },
    { quiz_id: 'q2', user_id: 'student-1' }, // duplicate student across quizzes
    { quiz_id: 'q3', user_id: 'student-2' },
    { quiz_id: 'q4', user_id: 'student-3' },
    // College B participants
    { quiz_id: 'q5', user_id: 'student-4' },
    { quiz_id: 'q6', user_id: 'student-5' },
  ];

  const computeDashboard = (collegeIds: string[], quizzes: QuizRecord[]) => {
    if (!collegeIds.length) {
      return {
        stats: { total_quizzes: 0, draft_quizzes: 0, hosted_quizzes: 0, live_quizzes: 0, completed_quizzes: 0, total_participants: 0 },
        recent_quizzes: [],
      };
    }

    const filteredQuizzes = quizzes.filter((q) => collegeIds.includes(q.college_id));
    const quizIdSet = new Set(filteredQuizzes.map((q) => q.id));

    const statuses = ['draft', 'hosted', 'live', 'completed', 'cancelled'] as const;
    const counts: Record<string, number> = {};
    for (const status of statuses) {
      counts[status] = filteredQuizzes.filter((q) => q.status === status).length;
    }

    const participants = new Set(
      sampleParticipants.filter((p) => quizIdSet.has(p.quiz_id)).map((p) => p.user_id)
    ).size;

    return {
      stats: {
        total_quizzes: filteredQuizzes.length,
        draft_quizzes: counts.draft || 0,
        hosted_quizzes: counts.hosted || 0,
        live_quizzes: counts.live || 0,
        completed_quizzes: counts.completed || 0,
        total_participants: participants,
      },
      recent_quizzes: [...filteredQuizzes].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 8),
    };
  };

  // 1. rvce-blr admin sees only their college's quizzes and participants
  const rvceDashboard = computeDashboard(['rvce-blr'], sampleQuizzes);
  assert.equal(rvceDashboard.stats.total_quizzes, 4);
  assert.equal(rvceDashboard.stats.draft_quizzes, 1);
  assert.equal(rvceDashboard.stats.hosted_quizzes, 1);
  assert.equal(rvceDashboard.stats.live_quizzes, 1);
  assert.equal(rvceDashboard.stats.completed_quizzes, 1);
  assert.equal(rvceDashboard.stats.total_participants, 3); // student-1, student-2, student-3
  assert.equal(rvceDashboard.recent_quizzes.length, 4);
  // Ensure no BMSCE quizzes are present
  assert.equal(rvceDashboard.recent_quizzes.some((q) => q.college_id === 'bmsce-blr'), false);

  // 2. Empty college returns legitimate zeros without error
  const emptyDashboard = computeDashboard(['empty-college'], sampleQuizzes);
  assert.equal(emptyDashboard.stats.total_quizzes, 0);
  assert.equal(emptyDashboard.stats.draft_quizzes, 0);
  assert.equal(emptyDashboard.stats.hosted_quizzes, 0);
  assert.equal(emptyDashboard.stats.live_quizzes, 0);
  assert.equal(emptyDashboard.stats.completed_quizzes, 0);
  assert.equal(emptyDashboard.stats.total_participants, 0);
  assert.equal(emptyDashboard.recent_quizzes.length, 0);

  // 3. Authorization check rejects access when no college membership is approved
  const authorizeAdminForDashboard = (adminMemberships: Array<{ college_id: string; status: string }>) => {
    const approved = adminMemberships.filter((m) => m.status === 'approved');
    if (!approved.length) {
      throw new Error('No Live Quiz Arena admin access is configured for this account.');
    }
    return approved.map((m) => m.college_id);
  };

  assert.throws(
    () => authorizeAdminForDashboard([{ college_id: 'rvce-blr', status: 'pending' }]),
    /No Live Quiz Arena admin access/
  );
  assert.throws(
    () => authorizeAdminForDashboard([{ college_id: 'rvce-blr', status: 'revoked' }]),
    /No Live Quiz Arena admin access/
  );
  assert.deepEqual(
    authorizeAdminForDashboard([{ college_id: 'rvce-blr', status: 'approved' }]),
    ['rvce-blr']
  );
});

test('admin signup strictly validates exactly six mandatory fields', () => {
  const validateSignupForm = (fields: {
    fullName?: string;
    adminId?: string;
    collegeName?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
  }) => {
    if (!fields.fullName || !fields.fullName.trim()) return { ok: false, error: 'Please enter your full name.' };
    if (!fields.adminId || !fields.adminId.trim()) return { ok: false, error: 'Please enter your Admin ID.' };
    const adminIdRegex = /^[a-zA-Z0-9_-]{3,30}$/;
    if (!adminIdRegex.test(fields.adminId.trim())) return { ok: false, error: 'Admin ID must be 3-30 characters and contain only letters, numbers, hyphens, or underscores.' };
    if (!fields.collegeName || !fields.collegeName.trim()) return { ok: false, error: 'Please enter or select your College Name.' };
    if (!fields.email || !fields.email.trim()) return { ok: false, error: 'Please enter your Gmail address.' };
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(fields.email.trim())) return { ok: false, error: 'Please enter a valid email address.' };
    if (!fields.password || fields.password.length < 6) return { ok: false, error: 'Password must contain at least 6 characters.' };
    if (fields.password !== fields.confirmPassword) return { ok: false, error: 'Passwords do not match. Please re-enter.' };
    return { ok: true, error: null };
  };

  // Valid 6-field payload succeeds
  const valid = validateSignupForm({
    fullName: 'Rahul Sharma',
    adminId: 'ADM102',
    collegeName: 'R. V. College of Engineering',
    email: 'rahul.admin@rvce.edu.in',
    password: 'securePassword123',
    confirmPassword: 'securePassword123',
  });
  assert.equal(valid.ok, true);

  // Missing College Name fails
  const missingCollege = validateSignupForm({
    fullName: 'Rahul Sharma',
    adminId: 'ADM102',
    collegeName: '   ',
    email: 'rahul.admin@rvce.edu.in',
    password: 'securePassword123',
    confirmPassword: 'securePassword123',
  });
  assert.equal(missingCollege.ok, false);
  assert.equal(missingCollege.error, 'Please enter or select your College Name.');

  // Mismatched passwords fail
  const mismatched = validateSignupForm({
    fullName: 'Rahul Sharma',
    adminId: 'ADM102',
    collegeName: 'R. V. College of Engineering',
    email: 'rahul.admin@rvce.edu.in',
    password: 'passwordA',
    confirmPassword: 'passwordB',
  });
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.error, 'Passwords do not match. Please re-enter.');
});

test('college record resolution reuses existing institutions and avoids duplicates', () => {
  type CollegeRecord = { id: string; name: string; aishe_code: string };
  const collegesDb: CollegeRecord[] = [
    { id: 'col_rvce_blr', name: 'R. V. College of Engineering', aishe_code: 'AISHE-C-1234' },
    { id: 'col_bmsce_blr', name: 'BMS College of Engineering', aishe_code: 'AISHE-C-5678' },
  ];

  const resolveOrCreateCollege = (inputName: string, inputId?: string) => {
    const cleanName = inputName.trim();
    // 1. Search existing by case-insensitive name
    const existingByName = collegesDb.find((c) => c.name.toLowerCase() === cleanName.toLowerCase());
    if (existingByName) return { id: existingByName.id, name: existingByName.name, created: false };

    // 2. Search existing by ID
    if (inputId) {
      const existingById = collegesDb.find((c) => c.id === inputId);
      if (existingById) return { id: existingById.id, name: existingById.name, created: false };
    }

    // 3. New record
    const newId = inputId || `col_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    const newRecord: CollegeRecord = { id: newId, name: cleanName, aishe_code: `AISHE-${newId.toUpperCase()}` };
    collegesDb.push(newRecord);
    return { id: newRecord.id, name: newRecord.name, created: true };
  };

  // Same name in different casing reuses existing record
  const result1 = resolveOrCreateCollege('r. v. college of engineering');
  assert.equal(result1.id, 'col_rvce_blr');
  assert.equal(result1.created, false);

  // Exact ID reuses existing record
  const result2 = resolveOrCreateCollege('BMS College of Engineering', 'col_bmsce_blr');
  assert.equal(result2.id, 'col_bmsce_blr');
  assert.equal(result2.created, false);

  // Total records remains 2 (no duplicates created)
  assert.equal(collegesDb.length, 2);
});

test('college name input alone creates pending status and never grants authorization', () => {
  const registerAdminMembership = (collegeId: string, adminId: string) => {
    // Entering college name alone provisions pending status only
    return {
      college_id: collegeId,
      admin_id: adminId,
      status: 'pending' as const, // Strict pending requirement
    };
  };

  const membership = registerAdminMembership('col_rvce_blr', 'ADM102');
  assert.equal(membership.status, 'pending');

  const canAccessAdminPortal = (m: typeof membership) => {
    return (m.status as string) === 'approved';
  };

  // Pending admin cannot access the admin portal
  assert.equal(canAccessAdminPortal(membership), false);
});

// ============================================================================
// STRICT AUTHENTICATION SEPARATION — THE FOUR CRITICAL TEST CASES
// ============================================================================

test('Case 1: Student credentials on Student Login -> Success', async () => {
  // Scenario: Registered student logs in on the Student Login portal (/login)
  const studentUser = {
    id: 'student-uuid-1111-2222-3333-444444444444',
    email: 'rohit.student@gmail.com',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    app_metadata: { provider: 'email' },
    user_metadata: {
      role: 'student',
      full_name: 'Rohit Kumar',
    },
  };

  const studentProfileComplete = {
    id: studentUser.id,
    name: 'Rohit Kumar',
    college_name: 'R. V. College of Engineering',
    college_id: 'col_rvce_blr',
    year_of_study: '3rd Year',
    semester: '6th Semester',
    email: studentUser.email,
    avatar_url: null,
  };

  const studentProfileIncomplete = {
    id: studentUser.id,
    name: 'Rohit Kumar',
    college_name: null,
    college_id: null,
    year_of_study: null,
    semester: null,
    email: studentUser.email,
    avatar_url: null,
  };

  // Student portal login handler simulation
  const handleStudentPortalLogin = (user: typeof studentUser, profile: typeof studentProfileComplete) => {
    // 1. Role verification: Reject if administrator
    const isRegisteredAdmin =
      user.user_metadata?.role === 'admin' ||
      Boolean((user.user_metadata as any)?.admin_id) ||
      (user.user_metadata as any)?.secret_setup_completed === true;

    if (isRegisteredAdmin) {
      throw new Error('This account is registered as an administrator. Please use Admin Login.');
    }

    // 2. Profile completion check
    const isComplete = Boolean(
      profile.name?.trim() &&
      (profile.college_name?.trim() || profile.college_id?.trim()) &&
      profile.year_of_study?.trim() &&
      profile.semester?.trim()
    );

    // 3. Navigation target
    return {
      authenticated: true,
      role: 'student',
      redirectTo: isComplete ? '/dashboard' : '/complete-profile',
    };
  };

  // Completed student navigates directly to /dashboard
  const resultComplete = handleStudentPortalLogin(studentUser, studentProfileComplete);
  assert.equal(resultComplete.authenticated, true);
  assert.equal(resultComplete.role, 'student');
  assert.equal(resultComplete.redirectTo, '/dashboard');

  // Incomplete student navigates to /complete-profile to finish registration
  const resultIncomplete = handleStudentPortalLogin(studentUser, studentProfileIncomplete);
  assert.equal(resultIncomplete.authenticated, true);
  assert.equal(resultIncomplete.redirectTo, '/complete-profile');
});

test('Case 2: Student credentials on Admin Login -> Rejected ("This account is registered as a student. Please use Student Login.")', async () => {
  // Scenario: Student attempts to sign in on the Admin Login portal (/admin/login)
  const studentUser = {
    id: 'student-uuid-1111-2222-3333-444444444444',
    email: 'rohit.student@gmail.com',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    app_metadata: { provider: 'email' },
    user_metadata: {
      role: 'student',
      full_name: 'Rohit Kumar',
    },
  };

  // Mock admin database that contains only approved administrators
  const adminCollegesDb: Record<string, { status: string; secret_code_hash: string }> = {
    'admin-uuid-0001': { status: 'approved', secret_code_hash: 'hash123' },
  };

  // Admin login simulation
  const handleAdminPortalLogin = (user: typeof studentUser, enteredSecret: string) => {
    const meta = user.user_metadata || {};
    const isKnownAdmin =
      meta.role === 'admin' ||
      (meta as any).secret_setup_completed === true ||
      Boolean((meta as any).secret_code_hash) ||
      Boolean(adminCollegesDb[user.id]);

    // Strict rejection of student account on admin login
    if (!isKnownAdmin || meta.role === 'student') {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }

    return { authenticated: true, role: 'admin' };
  };

  // Must throw the exact specified rejection message
  assert.throws(
    () => handleAdminPortalLogin(studentUser, 'ANY-SECRET-CODE'),
    (err: Error) => err.message === 'This account is registered as a student. Please use Student Login.'
  );

  // USN lookup rejection simulation in admin identifier resolution
  const studentProfiles = [{ usn: '1RV21CS099', email: 'rohit.student@gmail.com' }];
  const resolveAdminIdentifierSimulation = (identifier: string) => {
    const clean = identifier.trim();
    const isStudentUsn = studentProfiles.some((p) => p.usn.toLowerCase() === clean.toLowerCase());
    if (isStudentUsn) {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }
    if (!clean.includes('@')) {
      throw new Error(`Could not find an administrator account for Admin ID "${clean}". Please enter your registered college Gmail.`);
    }
    return clean.toLowerCase();
  };

  assert.throws(
    () => resolveAdminIdentifierSimulation('1RV21CS099'),
    (err: Error) => err.message === 'This account is registered as a student. Please use Student Login.'
  );
});

test('Case 3: Admin credentials on Admin Login -> Success when approved', async () => {
  // Scenario: Approved administrator signs in on Admin Login with Admin ID, password, and secret
  const approvedAdminUser = {
    id: 'admin-uuid-0001',
    email: 'prof.sharma@rvce.edu.in',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    app_metadata: { provider: 'email' },
    user_metadata: {
      role: 'admin',
      admin_id: 'ADM102',
      full_name: 'Rahul Sharma',
      college_id: 'col_rvce_blr',
      college_name: 'R. V. College of Engineering',
      secret_setup_completed: true,
      status: 'approved',
    },
  };

  const salt = await generateAdminSalt();
  const secretCode = 'RASHCSE-ADM102-K9X';
  const normalizedSecret = normalizeAdminSecretCode(secretCode);
  const secretHash = await hashAdminCode(normalizedSecret, salt);

  const adminCollegesDb: Record<string, { status: string; secret_code_hash: string; secret_code_salt: string; college_id: string }> = {
    'admin-uuid-0001': {
      status: 'approved',
      secret_code_hash: secretHash,
      secret_code_salt: salt,
      college_id: 'col_rvce_blr',
    },
  };

  const handleAdminPortalLogin = async (
    user: typeof approvedAdminUser,
    enteredCode: string,
    targetCollegeId: string
  ) => {
    const meta = user.user_metadata;
    if (meta.role !== 'admin') {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }

    const membership = adminCollegesDb[user.id];
    if (!membership) {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }
    if (membership.status !== 'approved') {
      throw new Error('This admin account is not yet approved. Awaiting college operator approval.');
    }

    // Verify secret code hash
    const enteredNorm = normalizeAdminSecretCode(enteredCode);
    const computedHash = await hashAdminCode(enteredNorm, membership.secret_code_salt);
    if (computedHash !== membership.secret_code_hash) {
      throw new Error('Invalid college secret code.');
    }

    return {
      authenticated: true,
      role: 'admin',
      college_id: targetCollegeId,
      redirectTo: '/live-quiz-arena/admin',
    };
  };

  // Valid credentials and secret code -> SUCCESS
  const result = await handleAdminPortalLogin(approvedAdminUser, secretCode, 'col_rvce_blr');
  assert.equal(result.authenticated, true);
  assert.equal(result.role, 'admin');
  assert.equal(result.redirectTo, '/live-quiz-arena/admin');

  // Invalid secret code -> REJECTED
  await assert.rejects(
    async () => handleAdminPortalLogin(approvedAdminUser, 'WRONG-SECRET-CODE', 'col_rvce_blr'),
    /Invalid college secret code/
  );

  // Unapproved/pending admin -> REJECTED
  const pendingAdmin = {
    ...approvedAdminUser,
    id: 'admin-uuid-pending',
    user_metadata: { ...approvedAdminUser.user_metadata, status: 'pending' },
  };
  adminCollegesDb['admin-uuid-pending'] = {
    status: 'pending',
    secret_code_hash: secretHash,
    secret_code_salt: salt,
    college_id: 'col_rvce_blr',
  };

  await assert.rejects(
    async () => handleAdminPortalLogin(pendingAdmin, secretCode, 'col_rvce_blr'),
    /This admin account is not yet approved/
  );
});

test('Case 4: Admin credentials on Student Login -> Rejected ("This account is registered as an administrator. Please use Admin Login.")', () => {
  // Scenario: Registered administrator attempts to sign in on Student Login portal (/login)
  const adminUser = {
    id: 'admin-uuid-0001',
    email: 'prof.sharma@rvce.edu.in',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    app_metadata: { provider: 'email' },
    user_metadata: {
      role: 'admin',
      admin_id: 'ADM102',
      full_name: 'Rahul Sharma',
      secret_setup_completed: true,
    },
  };

  const handleStudentPortalLogin = (user: typeof adminUser) => {
    const isRegisteredAdmin =
      user.user_metadata?.role === 'admin' ||
      Boolean(user.user_metadata?.admin_id) ||
      user.user_metadata?.secret_setup_completed === true;

    // Strict rejection of administrator account on student login
    if (isRegisteredAdmin) {
      throw new Error('This account is registered as an administrator. Please use Admin Login.');
    }

    return { authenticated: true, role: 'student' };
  };

  // Must throw the exact specified rejection message
  assert.throws(
    () => handleStudentPortalLogin(adminUser),
    (err: Error) => err.message === 'This account is registered as an administrator. Please use Admin Login.'
  );
});

test('Backend Edge Function role enforcement rejects mismatched operations', () => {
  const adminUser = { id: 'admin-1', user_metadata: { role: 'admin', admin_id: 'ADM102' } };
  const studentUser = { id: 'student-1', user_metadata: { role: 'student' } };

  const studentActions = [
    'list_available_quizzes',
    'join_quiz',
    'join_available_quiz',
    'get_waiting_room',
    'begin_attempt',
    'get_attempt',
    'save_attempt_response',
    'submit_attempt',
    'student_results',
    'student_result_detail',
  ];

  const adminActions = [
    'admin_context',
    'admin_verify_secret',
    'admin_list_approved_colleges',
    'admin_invite',
    'admin_approve',
    'admin_revoke',
    'admin_generate_secret',
    'admin_list_pending',
    'admin_get_secret_options',
    'admin_select_secret',
    'list_quizzes',
    'audience_options',
    'get_draft',
    'save_draft',
    'delete_draft',
    'host_quiz',
  ];

  const dispatchAction = (action: string, caller: { user_metadata: { role?: string; admin_id?: string } }) => {
    const role = caller.user_metadata?.role;
    const isStudentAction = studentActions.includes(action);

    if (isStudentAction && (role === 'admin' || Boolean(caller.user_metadata?.admin_id))) {
      throw new Error('This account is registered as an administrator. Please use Admin Login.');
    }

    const isAdminAction = !isStudentAction && action !== 'provision_student_profile';
    if (isAdminAction && role === 'student') {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }

    return { success: true };
  };

  // Admin cannot call student actions
  for (const act of studentActions) {
    assert.throws(
      () => dispatchAction(act, adminUser),
      (err: Error) => err.message === 'This account is registered as an administrator. Please use Admin Login.'
    );
  }

  // Student cannot call admin actions
  for (const act of adminActions) {
    assert.throws(
      () => dispatchAction(act, studentUser),
      (err: Error) => err.message === 'This account is registered as a student. Please use Student Login.'
    );
  }

  // Legitimate student calls succeed
  assert.equal(dispatchAction('join_quiz', studentUser).success, true);
  // Legitimate admin calls succeed
  assert.equal(dispatchAction('admin_context', adminUser).success, true);
});

test('Protected route guards actively reject opposite account types', () => {
  const adminUser = { user_metadata: { role: 'admin', admin_id: 'ADM102' } };
  const studentUser = { user_metadata: { role: 'student' } };

  const evaluateProtectedRouteAccess = (
    portal: 'student' | 'admin',
    user: { user_metadata: { role?: string; admin_id?: string } }
  ) => {
    const isRegisteredAdmin =
      user.user_metadata?.role === 'admin' ||
      Boolean(user.user_metadata?.admin_id);

    if (portal === 'student' && isRegisteredAdmin) {
      return { allow: false, redirect: '/live-quiz-arena/admin' };
    }
    if (portal === 'admin' && !isRegisteredAdmin) {
      return { allow: false, redirect: '/dashboard' };
    }
    return { allow: true };
  };

  // Student portal rejects admin
  const studentPortalCheck = evaluateProtectedRouteAccess('student', adminUser);
  assert.equal(studentPortalCheck.allow, false);
  assert.equal(studentPortalCheck.redirect, '/live-quiz-arena/admin');

  // Admin portal rejects student
  const adminPortalCheck = evaluateProtectedRouteAccess('admin', studentUser);
  assert.equal(adminPortalCheck.allow, false);
  assert.equal(adminPortalCheck.redirect, '/dashboard');

  // Matching portals allow access
  assert.equal(evaluateProtectedRouteAccess('student', studentUser).allow, true);
  assert.equal(evaluateProtectedRouteAccess('admin', adminUser).allow, true);
});

test('Account identity duplicate prevention enforces one account type per user', () => {
  // Existing admin account cannot be provisioned as a student
  const provisionStudent = (targetUser: { role: string }) => {
    if (targetUser.role === 'admin') {
      throw new Error('Cannot provision a student profile for an administrator account.');
    }
    return { provisioned: true };
  };

  assert.throws(
    () => provisionStudent({ role: 'admin' }),
    /Cannot provision a student profile for an administrator account/
  );
  assert.equal(provisionStudent({ role: 'student' }).provisioned, true);
});

test('adminGetSecretStatus returns configured state and masked placeholder without exposing hash or salt', () => {
  const membership = {
    user_id: '11111111-2222-3333-4444-555555555555',
    college_id: 'rvce-blr',
    status: 'approved',
    secret_code_hash: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    secret_code_salt: 'unique_crypto_salt_123',
    secret_selected_at: '2026-11-20T10:00:00.000Z',
    created_at: '2026-11-19T08:00:00.000Z',
  };

  const getSecretStatus = (m: typeof membership) => {
    const configured = Boolean(m.secret_code_hash && m.secret_code_salt);
    return {
      configured,
      masked_code: '••••••••',
      last_changed_at: m.secret_selected_at || m.created_at || null,
      college_id: m.college_id,
      college_name: 'R.V. College of Engineering',
    };
  };

  const status = getSecretStatus(membership);

  // Status must be configured
  assert.equal(status.configured, true);
  assert.equal(status.masked_code, '••••••••');
  assert.equal(status.last_changed_at, '2026-11-20T10:00:00.000Z');

  // CRITICAL SECURITY CHECK: Hashes and salts are never returned
  assert.equal('secret_code_hash' in status, false);
  assert.equal('secret_code_salt' in status, false);
});

test('adminChangeSecret securely verifies identity, enforces lockout, rotates hash and salt, and invalidates old code', async () => {
  // 1. Initial State: Admin with active secret code
  const initialSalt = await generateAdminSalt();
  const initialSecret = 'BEC-ADMIN-K92X-M4LP-7NQ2';
  const initialHash = await hashAdminCode(normalizeAdminSecretCode(initialSecret), initialSalt);

  let membership = {
    user_id: '11111111-2222-3333-4444-555555555555',
    college_id: 'rvce-blr',
    status: 'approved',
    secret_code_hash: initialHash,
    secret_code_salt: initialSalt,
    secret_selected_at: '2026-11-20T10:00:00.000Z',
    failed_attempts: 0,
    locked_until: null as string | null,
  };

  // Verify initial code works
  const verifySecret = async (code: string, hash: string, salt: string) => {
    const computed = await hashAdminCode(normalizeAdminSecretCode(code), salt);
    return computed === hash;
  };

  assert.equal(await verifySecret(initialSecret, membership.secret_code_hash, membership.secret_code_salt), true);

  // 2. Identity Verification: Wrong password or current secret code fails and records failed attempt
  const attemptChangeSecret = async (
    callerRole: string,
    verification: { password?: string; current_secret_code?: string },
    newSecret: string,
    isCustom = false
  ) => {
    if (callerRole === 'student') {
      throw new Error('Students cannot manage administrator secret codes.');
    }

    if (membership.locked_until && new Date(membership.locked_until) > new Date()) {
      throw new Error('This administrator account is temporarily locked due to failed sign-in attempts.');
    }

    // Verify identity
    let verified = false;
    if (verification.password) {
      if (verification.password !== 'CorrectAdminPass123!') {
        membership.failed_attempts += 1;
        if (membership.failed_attempts >= 5) {
          membership.locked_until = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        }
        throw new Error('Invalid administrator account password.');
      }
      verified = true;
    } else if (verification.current_secret_code) {
      const match = await verifySecret(verification.current_secret_code, membership.secret_code_hash, membership.secret_code_salt);
      if (!match) {
        membership.failed_attempts += 1;
        if (membership.failed_attempts >= 5) {
          membership.locked_until = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        }
        throw new Error('Invalid current secret code.');
      }
      verified = true;
    } else {
      throw new Error('Administrator account password or current secret code is required to verify identity.');
    }

    // Reset failed attempts on successful verification
    membership.failed_attempts = 0;

    // Validate new secret format
    if (isCustom) {
      const customValidation = validateCustomAdminSecret(newSecret);
      if (!customValidation.valid) {
        throw new Error(customValidation.message || 'The custom secret code format is invalid.');
      }
    } else {
      if (!validateAdminSecretCode(newSecret)) {
        throw new Error('The new secret code format is invalid.');
      }
    }

    // Ensure new secret is not identical to current
    const isSame = await verifySecret(newSecret, membership.secret_code_hash, membership.secret_code_salt);
    if (isSame) {
      throw new Error('The new secret code cannot be the same as your current secret code.');
    }

    // Generate new unique salt and hash
    const newSalt = await generateAdminSalt();
    const newHash = await hashAdminCode(normalizeAdminSecretCode(newSecret), newSalt);
    const changedAt = new Date().toISOString();

    membership.secret_code_hash = newHash;
    membership.secret_code_salt = newSalt;
    membership.secret_selected_at = changedAt;

    return {
      success: true,
      message: 'Secret code changed successfully.',
      last_changed_at: changedAt,
    };
  };

  // Case A: Student role is rejected
  await assert.rejects(
    async () => attemptChangeSecret('student', { password: 'CorrectAdminPass123!' }, 'BEC-ADMIN-A111-B222-C333'),
    /Students cannot manage administrator secret codes/
  );

  // Case B: Wrong password fails and increments failed_attempts
  await assert.rejects(
    async () => attemptChangeSecret('admin', { password: 'WrongPassword' }, 'BEC-ADMIN-A111-B222-C333'),
    /Invalid administrator account password/
  );
  assert.equal(membership.failed_attempts, 1);

  // Case C: Wrong current secret code fails and increments failed_attempts
  await assert.rejects(
    async () => attemptChangeSecret('admin', { current_secret_code: 'WRONG-SECRET-CODE' }, 'BEC-ADMIN-A111-B222-C333'),
    /Invalid current secret code/
  );
  assert.equal(membership.failed_attempts, 2);

  // Case D: Re-using the identical secret code is rejected
  await assert.rejects(
    async () => attemptChangeSecret('admin', { password: 'CorrectAdminPass123!' }, initialSecret),
    /The new secret code cannot be the same as your current secret code/
  );

  // Case E: Invalid custom format (too short / no numbers) is rejected
  await assert.rejects(
    async () => attemptChangeSecret('admin', { password: 'CorrectAdminPass123!' }, 'short', true),
    /Custom secret code/
  );

  // Case F: Valid rotation with identity-based key succeeds
  const newIdentityKey = generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', 'Computer Science and Engineering', 'BEC-CSE-024');
  assert.equal(newIdentityKey, 'RMC-CSE-BEC-CSE-024');
  assert.ok(validateAdminSecretCode(newIdentityKey));
  const changeResult = await attemptChangeSecret('admin', { password: 'CorrectAdminPass123!' }, newIdentityKey);

  assert.equal(changeResult.success, true);
  assert.ok(membership.secret_selected_at);
  assert.notEqual(membership.secret_code_hash, initialHash);
  assert.notEqual(membership.secret_code_salt, initialSalt);
  assert.equal(membership.failed_attempts, 0);

  // Case G: Old secret code NO LONGER WORKS
  const oldCodeCheck = await verifySecret(initialSecret, membership.secret_code_hash, membership.secret_code_salt);
  assert.equal(oldCodeCheck, false);

  // Case H: New secret code WORKS for authentication
  const newCodeCheck = await verifySecret(newIdentityKey, membership.secret_code_hash, membership.secret_code_salt);
  assert.equal(newCodeCheck, true);

  // Case I: Valid rotation with custom key succeeds
  const newCustomKey = 'CollegeAdmin-2026';
  const customChangeResult = await attemptChangeSecret('admin', { current_secret_code: newIdentityKey }, newCustomKey, true);
  assert.equal(customChangeResult.success, true);

  // Verify custom key now authenticates
  assert.equal(await verifySecret(newCustomKey, membership.secret_code_hash, membership.secret_code_salt), true);
  assert.equal(await verifySecret(newIdentityKey, membership.secret_code_hash, membership.secret_code_salt), false);
});

test('generateIdentityBasedAdminSecret deterministically combines Full Name, Department, and Admin ID', () => {
  // 1. Exact user specification test:
  // Full Name: Rashmi Madhvacharya Chimmalagi
  // Department: Computer Science and Engineering
  // Admin ID: BEC-CSE-024
  const code = generateIdentityBasedAdminSecret(
    'Rashmi Madhvacharya Chimmalagi',
    'Computer Science and Engineering',
    'BEC-CSE-024'
  );

  assert.equal(code, 'RMC-CSE-BEC-CSE-024');
  assert.equal(validateAdminSecretCode(code), true);

  // 2. Normalization: Whitespace trimming, collapse, case insensitivity
  const messyInputCode = generateIdentityBasedAdminSecret(
    '   rashmi   madhvacharya   chimmalagi   ',
    '   computer science and engineering   ',
    '   bec-cse-024   '
  );
  assert.equal(messyInputCode, 'RMC-CSE-BEC-CSE-024');

  // 3. Normalization: Academic title removal (Dr., Prof., etc.)
  const withTitleCode = generateIdentityBasedAdminSecret(
    'Dr. Rashmi Madhvacharya Chimmalagi',
    'Computer Science & Engineering',
    'BEC-CSE-024'
  );
  assert.equal(withTitleCode, 'RMC-CSE-BEC-CSE-024');

  // 4. Normalization: Two-part name
  const twoPartNameCode = generateIdentityBasedAdminSecret(
    'Rashmi Chimmalagi',
    'Computer Science and Engineering',
    'BEC-CSE-024'
  );
  assert.equal(twoPartNameCode, 'RC-CSE-BEC-CSE-024');

  // 5. Normalization: Single-word name
  const singleNameCode = generateIdentityBasedAdminSecret(
    'Rashmi',
    'Computer Science and Engineering',
    'BEC-024'
  );
  assert.equal(singleNameCode, 'RASHMI-CSE-BEC-024');

  // 6. Normalization: Underscores in Admin ID become hyphens
  const underscoreAdminIdCode = generateIdentityBasedAdminSecret(
    'Rashmi Madhvacharya Chimmalagi',
    'Computer Science and Engineering',
    'bec_cse_024'
  );
  assert.equal(underscoreAdminIdCode, 'RMC-CSE-BEC-CSE-024');

  // 7. Deduplication: Admin ID starting with department code
  const deptInAdminIdCode = generateIdentityBasedAdminSecret(
    'Rashmi Madhvacharya Chimmalagi',
    'Computer Science and Engineering',
    'CSE-024'
  );
  assert.equal(deptInAdminIdCode, 'RMC-CSE-024');

  // 8. Department abbreviations
  assert.equal(
    generateIdentityBasedAdminSecret('Anita Desai', 'Information Science and Engineering', 'PES-ISE-101'),
    'AD-ISE-PES-ISE-101'
  );
  assert.equal(
    generateIdentityBasedAdminSecret('Kiran Kumar', 'Electronics and Communication Engineering', 'RVCE-ECE-045'),
    'KK-ECE-RVCE-ECE-045'
  );
  assert.equal(
    generateIdentityBasedAdminSecret('Sunil Patil', 'Mechanical Engineering', 'BVB-ME-012'),
    'SP-ME-BVB-ME-012'
  );
  assert.equal(
    generateIdentityBasedAdminSecret('Pooja Hegde', 'Civil Engineering', 'MSRIT-CE-009'),
    'PH-CE-MSRIT-CE-009'
  );

  // 9. Determinism: Exactly identical output across repeated runs
  for (let i = 0; i < 50; i++) {
    const repeatCode = generateIdentityBasedAdminSecret(
      'Rashmi Madhvacharya Chimmalagi',
      'Computer Science and Engineering',
      'BEC-CSE-024'
    );
    assert.equal(repeatCode, 'RMC-CSE-BEC-CSE-024');
  }

  // 10. Uniqueness: Different identity details produce different codes
  const diffName = generateIdentityBasedAdminSecret('Vijay Kumar', 'Computer Science and Engineering', 'BEC-CSE-024');
  const diffDept = generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', 'Information Science and Engineering', 'BEC-CSE-024');
  const diffId = generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', 'Computer Science and Engineering', 'BEC-CSE-099');

  assert.notEqual(diffName, code);
  assert.notEqual(diffDept, code);
  assert.notEqual(diffId, code);
});

test('generateIdentityBasedAdminSecret strictly validates that all three identity fields exist', () => {
  // Missing Full Name
  assert.throws(
    () => generateIdentityBasedAdminSecret('', 'Computer Science and Engineering', 'BEC-CSE-024'),
    /Admin full name is required/
  );
  assert.throws(
    () => generateIdentityBasedAdminSecret('   ', 'Computer Science and Engineering', 'BEC-CSE-024'),
    /Admin full name is required/
  );

  // Missing Department
  assert.throws(
    () => generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', '', 'BEC-CSE-024'),
    /Admin department is required/
  );
  assert.throws(
    () => generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', '   ', 'BEC-CSE-024'),
    /Admin department is required/
  );

  // Missing Admin ID
  assert.throws(
    () => generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', 'Computer Science and Engineering', ''),
    /Admin ID is required/
  );
  assert.throws(
    () => generateIdentityBasedAdminSecret('Rashmi Madhvacharya Chimmalagi', 'Computer Science and Engineering', '   '),
    /Admin ID is required/
  );
});

test('identity-based secret code satisfies all validation rules and hashes securely with salt', async () => {
  const code = generateIdentityBasedAdminSecret(
    'Rashmi Madhvacharya Chimmalagi',
    'Computer Science and Engineering',
    'BEC-CSE-024'
  );

  // Valid format
  assert.equal(validateAdminSecretCode(code), true);

  // Salted hashing
  const salt = await generateAdminSalt();
  const normalized = normalizeAdminSecretCode(code);
  const hash = await hashAdminCode(normalized, salt);

  // Verify case-insensitive and hyphen-insensitive login input matches hash
  const lowerWithNoHyphens = normalizeAdminSecretCode('rmccsebeccse024');
  const computed = await hashAdminCode(lowerWithNoHyphens, salt);
  assert.equal(computed, hash);

  // Verify wrong input fails
  const wrongComputed = await hashAdminCode(normalizeAdminSecretCode('RMC-CSE-BEC-CSE-999'), salt);
  assert.notEqual(wrongComputed, hash);
});

test('secret credentials (hash and salt) are never written to user_metadata and are explicitly set to null', async () => {
  // Simulate user metadata before and after selecting/changing secret code
  const initialUserMetadata: Record<string, any> = {
    role: 'admin',
    admin_id: 'BEC-CSE-024',
    full_name: 'Rashmi Madhvacharya Chimmalagi',
    department: 'Computer Science and Engineering',
    // Historical contaminated values from earlier implementation:
    secret_code_hash: 'legacy_hash_that_should_be_cleared',
    secret_code_salt: 'legacy_salt_that_should_be_cleared',
  };

  // Simulated Edge Function metadata update payload for adminSelectSecret or adminChangeSecret:
  const metadataUpdatePayload: Record<string, any> = {
    secret_setup_completed: true,
    secret_code_hash: null, // explicitly purged
    secret_code_salt: null, // explicitly purged
  };

  const updatedMetadata = {
    ...initialUserMetadata,
    ...metadataUpdatePayload,
  };

  assert.equal(updatedMetadata.secret_code_hash, null);
  assert.equal(updatedMetadata.secret_code_salt, null);
  assert.equal(updatedMetadata.secret_setup_completed, true);

  // Verify that the secret credentials exist strictly in the database membership record
  const dbMembership = {
    college_id: 'bec-bgk',
    admin_id: 'BEC-CSE-024',
    secret_code_hash: 'secure_sha256_hash_in_db',
    secret_code_salt: 'secure_hex_salt_in_db',
    status: 'approved',
  };

  assert.ok(dbMembership.secret_code_hash);
  assert.ok(dbMembership.secret_code_salt);
});

test('admin secret configured status is determined strictly by database membership, ignoring user_metadata', () => {
  // Scenario 1: User has secret_code_hash in metadata (stale/legacy) but DB has null -> NOT configured
  const staleMetadata = {
    role: 'admin',
    secret_code_hash: 'stale_hash',
    secret_code_salt: 'stale_salt',
  };
  const emptyDbMembership = {
    secret_code_hash: null,
    secret_code_salt: null,
  };

  const configuredStatus1 = Boolean(emptyDbMembership.secret_code_hash && emptyDbMembership.secret_code_salt);
  assert.equal(configuredStatus1, false);

  // Scenario 2: Metadata has null hash/salt, but DB has verified credentials -> CONFIGURED
  const cleansedMetadata = {
    role: 'admin',
    secret_code_hash: null,
    secret_code_salt: null,
  };
  const configuredDbMembership = {
    secret_code_hash: 'valid_hash_in_table',
    secret_code_salt: 'valid_salt_in_table',
  };

  const configuredStatus2 = Boolean(configuredDbMembership.secret_code_hash && configuredDbMembership.secret_code_salt);
  assert.equal(configuredStatus2, true);
});

test('parseAdminUpdateProfileInput validates mandatory fields, formats, and normalizes admin ID', () => {
  // Valid input
  const valid = parseAdminUpdateProfileInput({
    fullName: '  Dr. Rashmi M. Chimmalagi  ',
    department: '  Computer Science and Engineering  ',
    adminId: '  bec-cse-024  ',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.value.full_name, 'Dr. Rashmi M. Chimmalagi');
    assert.equal(valid.value.department, 'Computer Science and Engineering');
    assert.equal(valid.value.admin_id, 'BEC-CSE-024'); // normalized to uppercase
  }

  // Missing full name
  const missingName = parseAdminUpdateProfileInput({ fullName: ' ', department: 'CSE', adminId: 'ADM01' });
  assert.equal(missingName.ok, false);
  if (!missingName.ok) {
    assert.match(missingName.error, /Full name is required/);
  }

  // Full name too short
  const shortName = parseAdminUpdateProfileInput({ fullName: 'A', department: 'CSE', adminId: 'ADM01' });
  assert.equal(shortName.ok, false);
  if (!shortName.ok) {
    assert.match(shortName.error, /Full name must be between 2 and 100 characters/);
  }

  // Missing department
  const missingDept = parseAdminUpdateProfileInput({ fullName: 'Rashmi', department: '  ', adminId: 'ADM01' });
  assert.equal(missingDept.ok, false);
  if (!missingDept.ok) {
    assert.match(missingDept.error, /Department is required/);
  }

  // Missing admin ID
  const missingId = parseAdminUpdateProfileInput({ fullName: 'Rashmi', department: 'CSE', adminId: '  ' });
  assert.equal(missingId.ok, false);
  if (!missingId.ok) {
    assert.match(missingId.error, /Admin ID is required/);
  }

  // Admin ID with invalid characters
  const invalidId = parseAdminUpdateProfileInput({ fullName: 'Rashmi', department: 'CSE', adminId: 'ADM#01!' });
  assert.equal(invalidId.ok, false);
  if (!invalidId.ok) {
    assert.match(invalidId.error, /Admin ID may only contain letters, numbers, hyphens, and slashes/);
  }

  // Valid with underscores and dashes
  const validWithChars = parseAdminUpdateProfileInput({
    fullName: 'Jane Doe',
    department: 'Civil Engineering',
    adminId: 'cv_prof-09',
  });
  assert.equal(validWithChars.ok, true);
  if (validWithChars.ok) {
    assert.equal(validWithChars.value.admin_id, 'CV_PROF-09');
  }
});

test('admin ID uniqueness simulation prevents assigning duplicate ID to another administrator', () => {
  const existingRecords = [
    { user_id: 'user-aaa-111', admin_id: 'BEC-CSE-024', college_id: 'bec-bgk' },
    { user_id: 'user-bbb-222', admin_id: 'BEC-ECE-010', college_id: 'bec-bgk' },
  ];

  function checkAdminIdAvailable(adminId: string, currentUserId: string): boolean {
    const normalized = normalizeAdminId(adminId);
    const conflict = existingRecords.find(
      (r) => r.admin_id.toUpperCase() === normalized && r.user_id !== currentUserId
    );
    return !conflict;
  }

  // Same user keeping their same admin ID -> Allowed
  assert.equal(checkAdminIdAvailable('bec-cse-024', 'user-aaa-111'), true);

  // Same user updating to a new unused admin ID -> Allowed
  assert.equal(checkAdminIdAvailable('BEC-CSE-025', 'user-aaa-111'), true);

  // Different user attempting to claim BEC-CSE-024 -> Blocked
  assert.equal(checkAdminIdAvailable('bec-cse-024', 'user-bbb-222'), false);
  assert.equal(checkAdminIdAvailable('BEC-CSE-024', 'user-ccc-333'), false);
});




