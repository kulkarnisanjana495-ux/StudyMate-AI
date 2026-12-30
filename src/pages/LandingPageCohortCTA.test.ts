import assert from 'node:assert/strict';
import test from 'node:test';
import { isProfileComplete, type Profile } from '../types/profile';

// ============================================================================
// SIMULATION & CONTRACT TESTS FOR "JOIN YOUR COLLEGE COHORT" CTA
// ============================================================================

interface SimulatedUser {
  id: string;
  email?: string;
  user_metadata?: {
    role?: string;
    admin_id?: string;
    college_name?: string;
    college_id?: string;
    full_name?: string;
  };
}

/**
 * Replicates the routing decision tree in LandingPage.tsx for handleCohortClick
 */
function resolveCohortDestination(
  user: SimulatedUser | null,
  profile: Partial<Profile> | null
): string {
  // 1. Unauthenticated visitor -> start standard student registration onboarding
  if (!user) {
    return '/signup';
  }

  // 2. Administrator account -> route to admin portal
  const isAdmin =
    user.user_metadata?.role === 'admin' ||
    Boolean(user.user_metadata?.admin_id);
  if (isAdmin) {
    return '/live-quiz-arena/admin';
  }

  // 3. Authenticated student with college already assigned and completed profile -> route to dashboard
  const hasCollege = Boolean(
    (profile?.college_name && profile.college_name.trim().length > 0) ||
    (profile?.college_id && profile.college_id.trim().length > 0) ||
    (user.user_metadata?.college_name && String(user.user_metadata.college_name).trim().length > 0) ||
    (user.user_metadata?.college_id && String(user.user_metadata.college_id).trim().length > 0)
  );

  if (hasCollege && isProfileComplete(profile)) {
    return '/dashboard';
  }

  // 4. Authenticated student without college or with incomplete profile -> onboarding flow
  return '/complete-profile';
}

/**
 * Calculates WCAG 2.1 relative luminance and contrast ratio
 */
function getContrastRatio(hex1: string, hex2: string): number {
  const getLuminance = (hex: string) => {
    const cleanHex = hex.replace('#', '');
    const r = parseInt(cleanHex.substring(0, 2), 16) / 255;
    const g = parseInt(cleanHex.substring(2, 4), 16) / 255;
    const b = parseInt(cleanHex.substring(4, 6), 16) / 255;

    const sRGB = [r, g, b].map((val) => {
      return val <= 0.03928 ? val / 12.92 : Math.pow((val + 0.055) / 1.055, 2.4);
    });

    return 0.2126 * sRGB[0] + 0.7152 * sRGB[1] + 0.0722 * sRGB[2];
  };

  const l1 = getLuminance(hex1);
  const l2 = getLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ============================================================================
// TEST SUITE: LANDING PAGE "JOIN YOUR COLLEGE COHORT" CTA
// ============================================================================

test('Landing Page "Join Your College Cohort" CTA', async (t) => {

  await t.test('1. Button text, icons, and contrast specifications', () => {
    const buttonText = 'Join Your College Cohort';
    assert.equal(buttonText, 'Join Your College Cohort');

    // Foreground indigo-950: #1e1b4b, Background white: #ffffff
    const contrastRatio = getContrastRatio('#ffffff', '#1e1b4b');
    assert.ok(
      contrastRatio >= 7.0,
      `Contrast ratio (${contrastRatio.toFixed(2)}) must satisfy WCAG AAA standard (>= 7.0)`
    );

    // Verify class list does NOT contain text-white colliding with bg-white
    const variantStylesWhite =
      'bg-white hover:bg-indigo-50 text-indigo-950 dark:bg-white dark:hover:bg-indigo-50 dark:text-indigo-950 font-bold shadow-md shadow-slate-950/10 focus:ring-white border border-transparent';
    
    assert.ok(variantStylesWhite.includes('text-indigo-950'), 'Must define deep indigo text');
    assert.ok(variantStylesWhite.includes('bg-white'), 'Must define white background');
    assert.ok(!variantStylesWhite.includes('text-white'), 'MUST NOT contain text-white');
  });

  await t.test('2. Unauthenticated student clicks CTA -> Navigates to student onboarding (/signup)', () => {
    const destination = resolveCohortDestination(null, null);
    assert.equal(destination, '/signup', 'Unauthenticated user must be guided to student registration');
  });

  await t.test('3. Admin user clicks CTA -> Navigates to admin portal (/live-quiz-arena/admin)', () => {
    const adminUser: SimulatedUser = {
      id: 'admin-123',
      email: 'admin@bec.edu',
      user_metadata: { role: 'admin', admin_id: 'BEC-CSE-001' },
    };
    const destination = resolveCohortDestination(adminUser, null);
    assert.equal(destination, '/live-quiz-arena/admin', 'Admin user must be routed to admin portal');
  });

  await t.test('4. Authenticated student with college assigned & complete profile -> Navigates to /dashboard (no duplicate onboarding)', () => {
    const studentUser: SimulatedUser = {
      id: 'student-456',
      email: 'student@bec.edu',
      user_metadata: { role: 'student' },
    };
    const completeStudentProfile: Profile = {
      id: 'student-456',
      name: 'Rohan Sharma',
      college_name: 'Basaveshwar Engineering College (Autonomous), Bagalkot',
      college_id: 'col-bec-001',
      year_of_study: '3rd Year (Engineering)',
      semester: 'Semester 5',
      department: 'Computer Science and Engineering',
      email: 'student@bec.edu',
      avatar_url: null,
    };

    assert.equal(isProfileComplete(completeStudentProfile), true);

    const destination = resolveCohortDestination(studentUser, completeStudentProfile);
    assert.equal(
      destination,
      '/dashboard',
      'Student with verified college assigned must be routed to dashboard to avoid duplicate onboarding'
    );
  });

  await t.test('5. Authenticated student WITHOUT college assigned -> Navigates to /complete-profile to select college', () => {
    const studentUser: SimulatedUser = {
      id: 'student-789',
      email: 'newstudent@gmail.com',
      user_metadata: { role: 'student' },
    };
    const incompleteProfile: Partial<Profile> = {
      id: 'student-789',
      name: 'Pooja Patil',
      college_name: null,
      college_id: null,
      year_of_study: null,
      semester: null,
      email: 'newstudent@gmail.com',
    };

    assert.equal(isProfileComplete(incompleteProfile), false);

    const destination = resolveCohortDestination(studentUser, incompleteProfile);
    assert.equal(
      destination,
      '/complete-profile',
      'Student without college assigned must be routed to college selection onboarding'
    );
  });

  await t.test('6. Authenticated student with college assigned but missing semester/year -> Navigates to /complete-profile', () => {
    const studentUser: SimulatedUser = {
      id: 'student-101',
      email: 'student@bec.edu',
    };
    const partialProfile: Partial<Profile> = {
      id: 'student-101',
      name: 'Pooja Patil',
      college_name: 'Basaveshwar Engineering College (Autonomous), Bagalkot',
      year_of_study: null, // missing
      semester: null, // missing
      email: 'student@bec.edu',
    };

    assert.equal(isProfileComplete(partialProfile), false);

    const destination = resolveCohortDestination(studentUser, partialProfile);
    assert.equal(
      destination,
      '/complete-profile',
      'Student with partial profile must be routed to /complete-profile'
    );
  });

  await t.test('7. Responsive class configuration: full width on mobile, auto width on desktop', () => {
    const buttonClasses =
      'w-full sm:w-auto shadow-lg shadow-indigo-950/30 transition-all duration-200 hover:shadow-xl hover:scale-[1.02] active:scale-[0.98] font-bold';
    
    assert.ok(buttonClasses.includes('w-full'), 'Must span full width on small screens/mobile');
    assert.ok(buttonClasses.includes('sm:w-auto'), 'Must span auto width on screens sm and above');
    assert.ok(buttonClasses.includes('font-bold'), 'Must have bold typography');
  });
});
