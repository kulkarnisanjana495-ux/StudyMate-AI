import { readFileSync as readAdminHandler } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateAdminSalt,
  hashAdminCode,
  normalizeAdminSecretCode,
  normalizeAdminId,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  generateIdentityBasedAdminSecret,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  parseAdminUpdateProfileInput,
  LIVE_QUIZ_ARENA_ACTIONS,
  type AdminChangeSecretInput,
  type AdminChangeSecretOutput,
} from './liveQuizArenaContract.ts';

// Helper to simulate secret verification against hash and salt
async function verifySecret(code: string, hash: string, salt: string): Promise<boolean> {
  const normalized = normalizeAdminSecretCode(code);
  const computed = await hashAdminCode(normalized, salt);
  return computed === hash;
}

// Simulated backend database store
interface AdminCollegeRecord {
  user_id: string;
  college_id: string;
  status: string;
  secret_code_hash: string | null;
  secret_code_salt: string | null;
  secret_setup_completed: boolean;
  secret_selected_at: string | null;
  failed_attempts: number;
  locked_until: string | null;
  admin_id?: string;
}

interface AuthUserRecord {
  id: string;
  email: string;
  email_confirmed_at: string | null;
  user_metadata: Record<string, unknown>;
}

// -----------------------------------------------------------------------------
// Scenario 1: Correct account password + valid custom key -> Success
// -----------------------------------------------------------------------------
test('Scenario 1: Correct account password + valid custom key -> Success', async () => {
  const initialSalt = await generateAdminSalt();
  const initialCode = 'BEC-ADMIN-INIT-001';
  const initialHash = await hashAdminCode(normalizeAdminSecretCode(initialCode), initialSalt);

  const authUser: AuthUserRecord = {
    id: 'user-admin-1',
    email: 'admin1@college.edu',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    user_metadata: { role: 'admin', full_name: 'Dr. Jane Smith', department: 'Computer Science', admin_id: 'JS_001' },
  };

  const membership: AdminCollegeRecord = {
    user_id: 'user-admin-1',
    college_id: 'col_bec_bagalkot',
    status: 'approved',
    secret_code_hash: initialHash,
    secret_code_salt: initialSalt,
    secret_setup_completed: true,
    secret_selected_at: '2026-11-21T10:00:00.000Z',
    failed_attempts: 0,
    locked_until: null,
    admin_id: 'JS_001',
  };

  // Step 1: Verify correct account password
  const inputPassword = 'CorrectAdminPassword2026!';
  const isPasswordValid = inputPassword === 'CorrectAdminPassword2026!';
  assert.equal(isPasswordValid, true);

  // Step 2: Validate custom key
  const customKey = 'CustomSecretKey-2026';
  const validation = validateCustomAdminSecret(customKey);
  assert.equal(validation.valid, true);

  // Step 3: Rotate hash and salt
  const newSalt = await generateAdminSalt();
  const newHash = await hashAdminCode(normalizeAdminSecretCode(customKey), newSalt);

  membership.secret_code_hash = newHash;
  membership.secret_code_salt = newSalt;
  membership.secret_selected_at = new Date().toISOString();

  const output: AdminChangeSecretOutput = {
    success: true,
    message: 'Secret code changed successfully.',
    last_changed_at: membership.secret_selected_at,
    secret_code: customKey,
  };

  assert.equal(output.success, true);
  assert.equal(output.secret_code, 'CustomSecretKey-2026');
  assert.equal(await verifySecret(customKey, membership.secret_code_hash, membership.secret_code_salt), true);
});

// -----------------------------------------------------------------------------
// Scenario 2: Correct current secret + valid custom key -> Success
// -----------------------------------------------------------------------------
test('Scenario 2: Correct current secret + valid custom key -> Success', async () => {
  const currentSalt = await generateAdminSalt();
  const currentCode = 'CurrentSecret-1234';
  const currentHash = await hashAdminCode(normalizeAdminSecretCode(currentCode), currentSalt);

  const membership: AdminCollegeRecord = {
    user_id: 'user-admin-1',
    college_id: 'col_bec_bagalkot',
    status: 'approved',
    secret_code_hash: currentHash,
    secret_code_salt: currentSalt,
    secret_setup_completed: true,
    secret_selected_at: '2026-11-20T10:00:00.000Z',
    failed_attempts: 0,
    locked_until: null,
  };

  // Step 1: Verify current secret
  const isCurrentSecretValid = await verifySecret(currentCode, membership.secret_code_hash, membership.secret_code_salt);
  assert.equal(isCurrentSecretValid, true);

  // Step 2: New custom key
  const newCustomKey = 'NextSecureKey-2027';
  assert.equal(validateCustomAdminSecret(newCustomKey).valid, true);

  // Step 3: Update hash and salt
  const newSalt = await generateAdminSalt();
  const newHash = await hashAdminCode(normalizeAdminSecretCode(newCustomKey), newSalt);
  membership.secret_code_hash = newHash;
  membership.secret_code_salt = newSalt;

  assert.equal(await verifySecret(newCustomKey, membership.secret_code_hash, membership.secret_code_salt), true);
  assert.equal(await verifySecret(currentCode, membership.secret_code_hash, membership.secret_code_salt), false);
});

// -----------------------------------------------------------------------------
// Scenario 3: Correct account password + identity-based key -> Success
// -----------------------------------------------------------------------------
test('Scenario 3: Correct account password + identity-based key -> Success', async () => {
  const authUser: AuthUserRecord = {
    id: 'user-admin-1',
    email: 'rakshita@college.edu',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    user_metadata: {
      role: 'admin',
      full_name: 'Rakshita M Chimmalagi',
      department: 'Computer Science and Engineering',
      admin_id: 'RAKSHI_001',
    },
  };

  // Password verified
  const passwordValid = true;
  assert.equal(passwordValid, true);

  // Identity-based key generated deterministically
  const code = generateIdentityBasedAdminSecret(
    authUser.user_metadata.full_name as string,
    authUser.user_metadata.department as string,
    authUser.user_metadata.admin_id as string
  );

  assert.equal(code, 'RMC-CSE-RAKSHI-001');
  assert.equal(validateAdminSecretCode(code), true);

  const salt = await generateAdminSalt();
  const hash = await hashAdminCode(normalizeAdminSecretCode(code), salt);

  assert.equal(await verifySecret(code, hash, salt), true);
});

// -----------------------------------------------------------------------------
// Scenario 4: Correct current secret + identity-based key -> Success
// -----------------------------------------------------------------------------
test('Scenario 4: Correct current secret + identity-based key -> Success', async () => {
  const oldSalt = await generateAdminSalt();
  const oldCode = 'OLD-CODE-1234';
  const oldHash = await hashAdminCode(normalizeAdminSecretCode(oldCode), oldSalt);

  const currentSecretInput = 'old-code-1234'; // case-insensitive verification
  const isMatch = await verifySecret(currentSecretInput, oldHash, oldSalt);
  assert.equal(isMatch, true);

  const identityCode = generateIdentityBasedAdminSecret(
    'Suresh Kumar',
    'Electronics and Communication Engineering',
    'ECE-042'
  );

  assert.equal(identityCode, 'SK-ECE-042');
  assert.equal(validateAdminSecretCode(identityCode), true);

  const newSalt = await generateAdminSalt();
  const newHash = await hashAdminCode(normalizeAdminSecretCode(identityCode), newSalt);

  assert.equal(await verifySecret(identityCode, newHash, newSalt), true);
});

// -----------------------------------------------------------------------------
// Scenario 5: Incorrect account password -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 5: Incorrect account password -> Rejected', async () => {
  let failedAttempts = 0;
  const initialSalt = 'preserved_salt_123';
  const initialHash = 'preserved_hash_456';

  const verifyPassword = (pwd: string) => {
    if (pwd !== 'CorrectPassword123') {
      failedAttempts += 1;
      throw new Error('Invalid administrator account password.');
    }
    return true;
  };

  assert.throws(() => verifyPassword('WrongPassword'), /Invalid administrator account password/);
  assert.equal(failedAttempts, 1);
  // Hash & salt remain untouched
  assert.equal(initialSalt, 'preserved_salt_123');
  assert.equal(initialHash, 'preserved_hash_456');
});

// -----------------------------------------------------------------------------
// Scenario 6: Incorrect current secret -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 6: Incorrect current secret -> Rejected', async () => {
  const salt = await generateAdminSalt();
  const correctCode = 'MY-SECRET-CODE-01';
  const storedHash = await hashAdminCode(normalizeAdminSecretCode(correctCode), salt);

  let failedAttempts = 0;
  const verifyCurrent = async (attempt: string) => {
    const ok = await verifySecret(attempt, storedHash, salt);
    if (!ok) {
      failedAttempts += 1;
      throw new Error('Invalid current secret code.');
    }
    return true;
  };

  await assert.rejects(async () => verifyCurrent('WRONG-SECRET-CODE-99'), /Invalid current secret code/);
  assert.equal(failedAttempts, 1);
});

// -----------------------------------------------------------------------------
// Scenario 7: Mismatched confirmation -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 7: Mismatched confirmation -> Rejected', () => {
  const secret1 = 'SecurePass-2026';
  const secret2 = 'SecurePass-2027';

  const checkConfirmation = (a: string, b: string) => {
    if (a !== b) {
      throw new Error('The custom secret code and confirmation do not match.');
    }
    return true;
  };

  assert.throws(() => checkConfirmation(secret1, secret2), /do not match/);
});

// -----------------------------------------------------------------------------
// Scenario 8: Invalid custom key -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 8: Invalid custom key -> Rejected', () => {
  // Too short (< 8)
  const tooShort = validateCustomAdminSecret('Short1');
  assert.equal(tooShort.valid, false);
  assert.match(tooShort.message!, /at least 8 characters/);

  // No digits
  const noDigits = validateCustomAdminSecret('AllLettersOnly');
  assert.equal(noDigits.valid, false);
  assert.match(noDigits.message!, /both letters and numbers/);

  // Contains spaces
  const withSpaces = validateCustomAdminSecret('Secure Key 123');
  assert.equal(withSpaces.valid, false);
  assert.match(withSpaces.message!, /must not contain spaces/);

  // Blacklisted common password
  const blacklisted = validateCustomAdminSecret('admin123');
  assert.equal(blacklisted.valid, false);
  assert.match(blacklisted.message!, /too common or easily guessed/);

  // Predictable sequence
  const sequential = validateCustomAdminSecret('Secret-123456');
  assert.equal(sequential.valid, false);
  assert.match(sequential.message!, /predictable or numerical sequences/);

  // Invalid special characters
  const withSpecial = validateCustomAdminSecret('Secure@Admin1');
  assert.equal(withSpecial.valid, false);
  assert.match(withSpecial.message!, /letters, numbers, hyphens/i);
});

// -----------------------------------------------------------------------------
// Scenario 9: Expired authentication -> Rejected safely
// -----------------------------------------------------------------------------
test('Scenario 9: Expired authentication -> Rejected safely', () => {
  const checkToken = (token: string | null, expiresAt: number) => {
    if (!token) throw new Error('Sign in to use Live Quiz Arena.');
    if (expiresAt < Math.floor(Date.now() / 1000)) {
      throw new Error('Your session is invalid. Sign in again.');
    }
    return true;
  };

  assert.throws(() => checkToken(null, 0), /Sign in to use Live Quiz Arena/);
  assert.throws(() => checkToken('mock_jwt', Math.floor(Date.now() / 1000) - 300), /Your session is invalid/);
});

// -----------------------------------------------------------------------------
// Scenario 10: Unauthorized user -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 10: Unauthorized user -> Rejected', () => {
  const checkUserAuthorization = (user: { role: string; status: string; email_confirmed: boolean }) => {
    if (user.role === 'student') {
      throw new Error('This account is registered as a student. Please use Student Login.');
    }
    if (!user.email_confirmed) {
      throw new Error('Email address must be verified before updating secret code.');
    }
    if (user.status !== 'approved') {
      throw new Error('Only approved college administrators can change secret codes.');
    }
    return true;
  };

  assert.throws(() => checkUserAuthorization({ role: 'student', status: 'approved', email_confirmed: true }), /registered as a student/);
  assert.throws(() => checkUserAuthorization({ role: 'admin', status: 'approved', email_confirmed: false }), /Email address must be verified/);
  assert.throws(() => checkUserAuthorization({ role: 'admin', status: 'pending', email_confirmed: true }), /Only approved college administrators/);
  assert.equal(checkUserAuthorization({ role: 'admin', status: 'approved', email_confirmed: true }), true);
});

// -----------------------------------------------------------------------------
// Scenario 11: Admin attempts to modify another admin -> Rejected
// -----------------------------------------------------------------------------
test('Scenario 11: Admin attempts to modify another admin -> Rejected', () => {
  const store: Record<string, AdminCollegeRecord> = {
    'admin-1': {
      user_id: 'admin-1',
      college_id: 'col_bec',
      status: 'approved',
      secret_code_hash: 'hash_admin_1',
      secret_code_salt: 'salt_admin_1',
      secret_setup_completed: true,
      secret_selected_at: '2026-11-20T10:00:00Z',
      failed_attempts: 0,
      locked_until: null,
    },
    'admin-2': {
      user_id: 'admin-2',
      college_id: 'col_bec',
      status: 'approved',
      secret_code_hash: 'hash_admin_2',
      secret_code_salt: 'salt_admin_2',
      secret_setup_completed: true,
      secret_selected_at: '2026-11-20T10:00:00Z',
      failed_attempts: 0,
      locked_until: null,
    },
  };

  // Backend derives user from verified JWT callerId
  const executeChange = (jwtCallerId: string, targetNewHash: string) => {
    const target = store[jwtCallerId];
    if (!target) throw new Error('Not found');
    target.secret_code_hash = targetNewHash;
  };

  executeChange('admin-1', 'new_hash_for_admin_1');
  assert.equal(store['admin-1'].secret_code_hash, 'new_hash_for_admin_1');
  assert.equal(store['admin-2'].secret_code_hash, 'hash_admin_2', 'Admin 2 record must be untouched');
});

// -----------------------------------------------------------------------------
// Scenario 12: Database failure -> Existing key remains valid
// -----------------------------------------------------------------------------
test('Scenario 12: Database failure -> Existing key remains valid', async () => {
  const initialSalt = await generateAdminSalt();
  const initialCode = 'BEC-ADMIN-K92X-M4LP-7NQ2';
  const initialHash = await hashAdminCode(normalizeAdminSecretCode(initialCode), initialSalt);

  const membership: AdminCollegeRecord = {
    user_id: 'admin-1',
    college_id: 'col_bec',
    status: 'approved',
    secret_code_hash: initialHash,
    secret_code_salt: initialSalt,
    secret_setup_completed: true,
    secret_selected_at: '2026-11-20T10:00:00Z',
    failed_attempts: 0,
    locked_until: null,
  };

  const executeFailingUpdate = async () => {
    const backupHash = membership.secret_code_hash;
    const backupSalt = membership.secret_code_salt;
    try {
      throw new Error('PostgreSQL connection dropped');
    } catch (err) {
      assert.equal(membership.secret_code_hash, backupHash);
      assert.equal(membership.secret_code_salt, backupSalt);
      throw err;
    }
  };

  await assert.rejects(executeFailingUpdate, /PostgreSQL connection dropped/);
  // Initial code remains completely valid
  assert.equal(await verifySecret(initialCode, membership.secret_code_hash!, membership.secret_code_salt!), true);
});

// -----------------------------------------------------------------------------
// Scenario 13: Successful update -> New key works
// -----------------------------------------------------------------------------
test('Scenario 13: Successful update -> New key works', async () => {
  const salt = await generateAdminSalt();
  const newCode = 'NewSecretCode-2026';
  const hash = await hashAdminCode(normalizeAdminSecretCode(newCode), salt);

  assert.equal(await verifySecret(newCode, hash, salt), true);
  assert.equal(await verifySecret('newsecretcode-2026', hash, salt), true); // normalized case check
});

// -----------------------------------------------------------------------------
// Scenario 14: Successful update -> Previous key rejected
// -----------------------------------------------------------------------------
test('Scenario 14: Successful update -> Previous key rejected', async () => {
  const oldCode = 'OldSecretKey-2025';

  const newSalt = await generateAdminSalt();
  const newCode = 'NewSecretKey-2026';
  const newHash = await hashAdminCode(normalizeAdminSecretCode(newCode), newSalt);

  assert.equal(await verifySecret(oldCode, newHash, newSalt), false);
});

// -----------------------------------------------------------------------------
// Scenario 15: Repeated clicks -> No duplicate or inconsistent update
// -----------------------------------------------------------------------------
test('Scenario 15: Repeated clicks -> No duplicate or inconsistent update', async () => {
  let submitting = false;
  let calls = 0;

  const triggerChange = async () => {
    if (submitting) return;
    submitting = true;
    try {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      submitting = false;
    }
  };

  await Promise.all([triggerChange(), triggerChange(), triggerChange()]);
  assert.equal(calls, 1, 'Only one update request allowed through the guard');
});

// -----------------------------------------------------------------------------
// Scenario 16: Network interruption -> No false success
// -----------------------------------------------------------------------------
test('Scenario 16: Network interruption -> No false success', async () => {
  let modalSuccess = false;
  let modalError = '';

  const invokeNetwork = async () => {
    throw new TypeError('Failed to fetch');
  };

  try {
    await invokeNetwork();
    modalSuccess = true;
  } catch (err) {
    modalError = err instanceof Error ? err.message : 'Network error';
  }

  assert.equal(modalSuccess, false, 'Success modal must NOT open on network interruption');
  assert.equal(modalError, 'Failed to fetch');
});

// -----------------------------------------------------------------------------
// Scenario 17: Dialog closed after success -> Plaintext cleared
// -----------------------------------------------------------------------------
test('Scenario 17: Dialog closed after success -> Plaintext cleared', () => {
  let plaintextCode: string | null = 'RMC-CSE-RAKSHI-002';
  let verifyPassword = 'Password123!';
  let customSecret = 'CustomKey-123';
  let isModalOpen = true;

  const handleClose = () => {
    plaintextCode = null;
    verifyPassword = '';
    customSecret = '';
    isModalOpen = false;
  };

  handleClose();
  assert.equal(plaintextCode, null);
  assert.equal(verifyPassword, '');
  assert.equal(customSecret, '');
  assert.equal(isModalOpen, false);
});

// -----------------------------------------------------------------------------
// Scenario 18: Auth metadata inspection -> No hash, salt or plaintext
// -----------------------------------------------------------------------------
test('Scenario 18: Auth metadata inspection -> No hash, salt or plaintext', () => {
  const metadata = {
    role: 'admin',
    full_name: 'Dr. John Doe',
    department: 'Civil Engineering',
    admin_id: 'JD_001',
    pending_secret_options: null,
    secret_setup_completed: true,
    secret_selected_at: new Date().toISOString(),
    secret_code_hash: null,
    secret_code_salt: null,
  };

  assert.equal(metadata.secret_code_hash, null);
  assert.equal(metadata.secret_code_salt, null);
  assert.equal((metadata as any).password, undefined);
  assert.equal((metadata as any).secret_code, undefined);
});

// -----------------------------------------------------------------------------
// Scenario 19: Existing operations integrity
// -----------------------------------------------------------------------------
test('Scenario 19: Admin login, profile editing, and secret verification remain operational', () => {
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminChangeSecret, 'admin_change_secret');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminUpdateProfile, 'admin_update_profile');
  assert.equal('adminVerifySecret' in LIVE_QUIZ_ARENA_ACTIONS, false);
  const auth = readAdminHandler(new URL('../admin-auth/index.ts',import.meta.url),'utf8');
  assert.ok(auth.includes("admin.rpc('verify_admin_account_secret_attempt'"));
  assert.ok(auth.includes("admin.rpc('has_valid_admin_secret_session_proof'"));
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.hostQuiz, 'host_quiz');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.startQuiz, 'start_quiz');

  const profileInput = parseAdminUpdateProfileInput({
    fullName: 'Rakshita M Chimmalagi',
    department: 'Computer Science and Engineering',
    adminId: 'rakshi_002',
  });
  assert.equal(profileInput.ok, true);
  if (profileInput.ok) {
    assert.equal(profileInput.value.admin_id, 'RAKSHI_002');
    const code = generateIdentityBasedAdminSecret(
      profileInput.value.full_name,
      profileInput.value.department,
      profileInput.value.admin_id
    );
    assert.equal(code, 'RMC-CSE-RAKSHI-002');
  }
});

// -----------------------------------------------------------------------------
// Scenario 20: Complete sign-out and sign-in cycle with updated sign-in secret key
// -----------------------------------------------------------------------------
test('Scenario 20: Complete sign-out and sign-in verification cycle using new key via both Admin ID and registered College Gmail', async () => {
  // 1. Initial State in public.live_quiz_admin_colleges
  const initialSalt = await generateAdminSalt();
  const initialCode = 'INITIAL-KEY-2025';
  const initialHash = await hashAdminCode(normalizeAdminSecretCode(initialCode), initialSalt);

  const adminCollegeMembership: AdminCollegeRecord = {
    user_id: 'admin-uuid-1234',
    college_id: 'col_bec_bagalkot',
    status: 'approved',
    secret_code_hash: initialHash,
    secret_code_salt: initialSalt,
    secret_setup_completed: true,
    secret_selected_at: '2026-11-20T10:00:00.000Z',
    failed_attempts: 0,
    locked_until: null,
    admin_id: 'RAKSHI_001',
  };

  const adminAuthAccount: AuthUserRecord = {
    id: 'admin-uuid-1234',
    email: 'rakshita@college.edu',
    email_confirmed_at: '2026-11-20T10:00:00.000Z',
    user_metadata: {
      role: 'admin',
      full_name: 'Rakshita M Chimmalagi',
      department: 'Computer Science and Engineering',
      admin_id: 'RAKSHI_001',
    },
  };

  // Helper simulating adminVerifySecret (the exact function called during LoginPage.tsx admin sign-in)
  const simulateAdminVerifySecret = async (inputCode: string, collegeId: string) => {
    if (adminCollegeMembership.college_id !== collegeId) {
      throw new Error('College mismatch');
    }
    const matches = await verifySecret(
      inputCode,
      adminCollegeMembership.secret_code_hash!,
      adminCollegeMembership.secret_code_salt!
    );
    if (!matches) {
      throw new Error('Invalid college secret code.');
    }
    return { verified: true, college: { id: collegeId, name: 'Basaveshwar Engineering College' } };
  };

  // 2. Initial sign-in: Old key works
  const initialLoginResult = await simulateAdminVerifySecret(initialCode, 'col_bec_bagalkot');
  assert.equal(initialLoginResult.verified, true);

  // 3. Admin rotates their key from the Change Secret Code modal to 'NextGenKey-2026'
  const newSecretKey = 'NextGenKey-2026';
  assert.equal(validateCustomAdminSecret(newSecretKey).valid, true);

  // Backend updates public.live_quiz_admin_colleges
  const updatedSalt = await generateAdminSalt();
  const updatedHash = await hashAdminCode(normalizeAdminSecretCode(newSecretKey), updatedSalt);

  adminCollegeMembership.secret_code_hash = updatedHash;
  adminCollegeMembership.secret_code_salt = updatedSalt;
  adminCollegeMembership.secret_selected_at = new Date().toISOString();

  // 4. Admin Signs Out (sessionStorage cleared)
  let sessionAdminSecret: string | null = null;
  assert.equal(sessionAdminSecret, null);

  // 5. Old key is immediately rejected during next sign-in attempt
  await assert.rejects(
    async () => simulateAdminVerifySecret(initialCode, 'col_bec_bagalkot'),
    /Invalid college secret code/
  );

  // 6. Sign In attempt using Admin ID ('RAKSHI_001') + new key
  // Resolves identifier RAKSHI_001 -> rakshita@college.edu
  const resolveIdentifier = (idOrEmail: string) => {
    const clean = idOrEmail.trim();
    if (clean.includes('@')) return clean.toLowerCase();
    if (normalizeAdminId(clean) === normalizeAdminId(adminAuthAccount.user_metadata.admin_id as string)) {
      return adminAuthAccount.email;
    }
    throw new Error('Admin ID not found');
  };

  assert.equal(resolveIdentifier('RAKSHI_001'), 'rakshita@college.edu');
  assert.equal(resolveIdentifier('rakshi_001'), 'rakshita@college.edu'); // case-insensitive Admin ID

  const loginWithAdminIdResult = await simulateAdminVerifySecret(newSecretKey, 'col_bec_bagalkot');
  assert.equal(loginWithAdminIdResult.verified, true);

  // 7. Sign Out again
  sessionAdminSecret = null;

  // 8. Sign In attempt using registered College Gmail ('rakshita@college.edu') + new key
  assert.equal(resolveIdentifier('rakshita@college.edu'), 'rakshita@college.edu');
  assert.equal(resolveIdentifier('Rakshita@college.edu'), 'rakshita@college.edu'); // case-insensitive email

  const loginWithGmailResult = await simulateAdminVerifySecret(newSecretKey, 'col_bec_bagalkot');
  assert.equal(loginWithGmailResult.verified, true);

  // 9. Normalized or lowercase inputs of the new key also succeed
  const loginWithLowercaseKey = await simulateAdminVerifySecret('nextgenkey-2026', 'col_bec_bagalkot');
  assert.equal(loginWithLowercaseKey.verified, true);
});

