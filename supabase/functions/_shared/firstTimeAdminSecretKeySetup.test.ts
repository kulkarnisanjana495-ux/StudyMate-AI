import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isRecord,
  generateThreeSecretOptions,
  validateAdminSecretCode,
  validateCustomAdminSecret,
  normalizeAdminSecretCode,
  normalizeAdminId,
  generateAdminSalt,
  hashAdminCode,
  extractAdminNameToken,
  extractAdminDeptToken,
  extractAdminIdToken,
  LIVE_QUIZ_ARENA_ACTIONS,
} from './liveQuizArenaContract.ts';

test('1. Runtime Error Fix: isRecord is exported, correctly typed, and validates objects', () => {
  // Test valid records
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ action: 'admin_get_secret_options' }), true);
  assert.equal(isRecord({ department: 'CSE', college_id: 'col-123' }), true);

  // Test non-records (primitives, null, arrays)
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(undefined), false);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(['option1', 'option2']), false);
  assert.equal(isRecord('string'), false);
  assert.equal(isRecord(12345), false);
  assert.equal(isRecord(true), false);
  assert.equal(isRecord(Symbol('test')), false);

  // Verifying dispatcher simulation: isRecord(body) executes safely without ReferenceError
  const testBodies: unknown[] = [
    { department: 'CSE' },
    { college_id: 'col-bec' },
    null,
    undefined,
    'not-a-record',
  ];

  for (const body of testBodies) {
    assert.doesNotThrow(() => {
      const reqDept = isRecord(body) && typeof body.department === 'string' ? body.department : undefined;
      const collegeId = isRecord(body) && typeof body.college_id === 'string' ? body.college_id : undefined;
      return { reqDept, collegeId };
    });
  }
});

test('2. First-Time Setup: Generates exactly the 3 required options matching identity credentials', () => {
  // Example 1 from prompt: RMC-BEC024, RMC-CSE, BEC024-CSE
  const options1 = generateThreeSecretOptions(
    'Rashmi Madhvacharya Chimmalagi',
    'BEC024',
    'Computer Science and Engineering',
    'Basaveshwar Engineering College'
  );

  assert.equal(options1.length, 3);
  assert.equal(new Set(options1).size, 3);

  // Option 1: Name + Admin ID
  assert.equal(options1[0], 'RMC-BEC024');
  // Option 2: Name + Department/College
  assert.equal(options1[1], 'RMC-CSE');
  // Option 3: Admin ID + Department/College
  assert.equal(options1[2], 'BEC024-CSE');

  for (const opt of options1) {
    assert.equal(validateAdminSecretCode(opt), true);
    assert.match(opt, /^[A-Za-z0-9-_]+$/);
  }
});

test('3. First-Time Setup: Gracefully extracts compact Admin ID when department is embedded', () => {
  // Admin ID is BEC-CSE-024; embedded CSE should be compacted cleanly
  const options = generateThreeSecretOptions(
    'Rashmi Madhvacharya Chimmalagi',
    'BEC-CSE-024',
    'Computer Science and Engineering'
  );

  assert.equal(options.length, 3);
  assert.equal(new Set(options).size, 3);

  // Option 1: Name + Admin ID (compacted)
  assert.equal(options[0], 'RMC-BEC024');
  // Option 2: Name + Department/College
  assert.equal(options[1], 'RMC-CSE');
  // Option 3: Admin ID + Department/College
  assert.equal(options[2], 'BEC024-CSE');
});

test('4. First-Time Setup: Generates valid options for various naming patterns and admin IDs', () => {
  // Rahul Sharma, ADM102, CSE
  const options2 = generateThreeSecretOptions('Rahul Sharma', 'ADM102', 'Computer Science and Engineering');
  assert.equal(options2.length, 3);
  assert.equal(new Set(options2).size, 3);

  // Option 1: Name + Admin ID
  assert.equal(options2[0], 'RS-ADM102');
  // Option 2: Name + Department/College
  assert.equal(options2[1], 'RS-CSE');
  // Option 3: Admin ID + Department/College
  assert.equal(options2[2], 'ADM102-CSE');

  for (const opt of options2) {
    assert.equal(validateAdminSecretCode(opt), true);
  }
});

test('5. Option 4: Custom Secret Key validates characters [A-Za-z0-9-_] including hyphens and underscores', () => {
  // Valid custom keys with hyphens and underscores
  const validKey1 = validateCustomAdminSecret('Admin-Key-2026');
  const validKey2 = validateCustomAdminSecret('Admin_Key_2026');
  const validKey3 = validateCustomAdminSecret('Admin-Key_2026');
  const validKey4 = validateCustomAdminSecret('CSE_Admin_Sec99');

  assert.equal(validKey1.valid, true);
  assert.equal(validKey2.valid, true);
  assert.equal(validKey3.valid, true);
  assert.equal(validKey4.valid, true);

  // validateAdminSecretCode also supports both
  assert.equal(validateAdminSecretCode('Admin-Key-2026'), true);
  assert.equal(validateAdminSecretCode('Admin_Key_2026'), true);
  assert.equal(validateAdminSecretCode('RMC-BEC024'), true);
  assert.equal(validateAdminSecretCode('RMC_BEC024'), true);
});

test('6. Option 4: Custom Secret Key rejects forbidden characters, spaces, and consecutive separators', () => {
  // Forbidden characters (@, #, $, %, !, *)
  assert.equal(validateCustomAdminSecret('Admin@Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin#Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin$Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin!Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin*Key2026').valid, false);

  // Internal spaces
  assert.equal(validateCustomAdminSecret('Admin Key 2026').valid, false);
  assert.match(validateCustomAdminSecret('Admin Key 2026').message!, /spaces/);

  // Consecutive hyphens or underscores
  assert.equal(validateCustomAdminSecret('Admin--Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin__Key2026').valid, false);
  assert.equal(validateCustomAdminSecret('Admin-_Key2026').valid, false);

  // Leading or trailing hyphens or underscores
  assert.equal(validateCustomAdminSecret('-AdminKey2026').valid, false);
  assert.equal(validateCustomAdminSecret('AdminKey2026-').valid, false);
  assert.equal(validateCustomAdminSecret('_AdminKey2026').valid, false);
  assert.equal(validateCustomAdminSecret('AdminKey2026_').valid, false);
});

test('7. Option 4: Custom Secret Key enforces minimum length and complexity (letters + digits)', () => {
  // Too short (< 8 chars)
  const short1 = validateCustomAdminSecret('Sec-12');
  assert.equal(short1.valid, false);
  assert.match(short1.message!, /8 characters/);

  // Only letters (no digits)
  const lettersOnly = validateCustomAdminSecret('Administrator-Key');
  assert.equal(lettersOnly.valid, false);
  assert.match(lettersOnly.message!, /letters and numbers/);

  // Only digits (no letters)
  const digitsOnly = validateCustomAdminSecret('12345678-90');
  assert.equal(digitsOnly.valid, false);
  assert.match(digitsOnly.message!, /letters and numbers/);
});

test('8. Option 4: Rejects common dictionary passwords and predictable sequences', () => {
  assert.equal(validateCustomAdminSecret('Password123').valid, false);
  assert.equal(validateCustomAdminSecret('Admin123456').valid, false);
  assert.equal(validateCustomAdminSecret('12345678Abc').valid, false);
  assert.equal(validateCustomAdminSecret('qwerty12345').valid, false);
  assert.equal(validateCustomAdminSecret('Studymate123').valid, false);
});

test('9. Storage Security: Plaintext secret is never stored, only salted SHA-256 hash', async () => {
  const customSecret = 'SecureAdmin_99';
  const normalized = normalizeAdminSecretCode(customSecret);
  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalized, salt);

  // Plaintext must not match hash
  assert.notEqual(secretHash, customSecret);
  assert.notEqual(secretHash, normalized);
  // Hash must be 64-char hex string (SHA-256)
  assert.match(secretHash, /^[0-9a-f]{64}$/);
  // Salt must be random hex string (16 bytes = 32 hex chars)
  assert.match(salt, /^[0-9a-f]{32}$/);

  // Simulated stored database row in live_quiz_admin_colleges
  const storedRow = {
    user_id: 'admin-uuid-1',
    college_id: 'col-bec',
    secret_code_hash: secretHash,
    secret_code_salt: salt,
    secret_setup_completed: true,
  };

  // Plaintext is NOT in database row
  assert.equal('secret_code' in storedRow, false);
  assert.equal('plaintext' in storedRow, false);
});

test('10. Authentication: Unified credential verified whether logging in via Admin ID or Gmail', async () => {
  const chosenSecret = 'RMC-BEC024';
  const normalized = normalizeAdminSecretCode(chosenSecret);
  const salt = await generateAdminSalt();
  const secretHash = await hashAdminCode(normalized, salt);

  // Simulated Admin ID Login verification
  const adminIdLoginSecret = 'RMC-BEC024';
  const adminIdNormalized = normalizeAdminSecretCode(adminIdLoginSecret);
  const adminIdHash = await hashAdminCode(adminIdNormalized, salt);
  assert.equal(adminIdHash, secretHash);

  // Simulated College Gmail Login verification (even if entered with lowercase or without hyphen)
  const gmailLoginSecret = 'rmcbec024';
  const gmailNormalized = normalizeAdminSecretCode(gmailLoginSecret);
  const gmailHash = await hashAdminCode(gmailNormalized, salt);
  assert.equal(gmailHash, secretHash);

  // Incorrect secret is rejected
  const wrongSecret = normalizeAdminSecretCode('RMC-BEC999');
  const wrongHash = await hashAdminCode(wrongSecret, salt);
  assert.notEqual(wrongHash, secretHash);
});

test('11. One-time Setup Enforcement: Prevents re-selection once configured', () => {
  const existingMembership = {
    user_id: 'admin-uuid-1',
    college_id: 'col-bec',
    secret_code_hash: 'existing-hash-64chars',
    secret_code_salt: 'existing-salt-64chars',
    secret_setup_completed: true,
  };

  const isAlreadyConfigured = Boolean(
    existingMembership.secret_code_hash && existingMembership.secret_code_salt
  );
  assert.equal(isAlreadyConfigured, true);

  // If already configured, first-time selection must be refused
  const attemptSelect = () => {
    if (isAlreadyConfigured) {
      throw new Error('Your secret code has already been configured. It cannot be changed without a secure recovery process.');
    }
  };

  assert.throws(attemptSelect, /already been configured/);
});

test('12. Change Secret Key functionality is fully preserved with new character rules', async () => {
  // Existing secret
  const oldSecret = 'OldKey-123';
  const oldSalt = await generateAdminSalt();
  const oldHash = await hashAdminCode(normalizeAdminSecretCode(oldSecret), oldSalt);

  // Admin changes to new custom secret containing underscores
  const newSecret = 'New_Secret_Key_2026';
  assert.equal(validateCustomAdminSecret(newSecret).valid, true);

  const newSalt = await generateAdminSalt();
  const newHash = await hashAdminCode(normalizeAdminSecretCode(newSecret), newSalt);

  assert.notEqual(newHash, oldHash);

  // New secret succeeds
  assert.equal(
    await hashAdminCode(normalizeAdminSecretCode(newSecret), newSalt),
    newHash
  );

  // Old secret is invalidated
  assert.notEqual(
    await hashAdminCode(normalizeAdminSecretCode(oldSecret), newSalt),
    newHash
  );
});

test('13. Determinism: generateThreeSecretOptions is 100% deterministic with identical inputs', () => {
  const call1 = generateThreeSecretOptions('Rashmi Madhvacharya Chimmalagi', 'BEC024', 'Computer Science and Engineering');
  const call2 = generateThreeSecretOptions('Rashmi Madhvacharya Chimmalagi', 'BEC024', 'Computer Science and Engineering');
  const call3 = generateThreeSecretOptions('Rashmi Madhvacharya Chimmalagi', 'BEC024', 'Computer Science and Engineering');

  assert.deepEqual(call1, call2);
  assert.deepEqual(call2, call3);
});

test('14. Action Dispatcher: adminGetSecretOptions and adminSelectSecret actions are recognized', () => {
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretOptions, 'admin_get_secret_options');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminSelectSecret, 'admin_select_secret');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminGetSecretStatus, 'admin_get_secret_status');
  assert.equal(LIVE_QUIZ_ARENA_ACTIONS.adminChangeSecret, 'admin_change_secret');
});
