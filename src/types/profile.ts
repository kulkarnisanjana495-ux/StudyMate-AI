export interface Profile {
  id: string;
  name: string | null;
  college_name: string | null;
  college_id?: string | null;
  usn?: string | null;
  department?: string | null;
  year_of_study: string | null;
  branch?: string | null;
  division?: string | null;
  semester: string | null;
  email: string | null;
  avatar_url: string | null;
  academic_verified?: boolean | null;
  academic_status?: 'unsubmitted' | 'pending' | 'approved' | 'rejected' | null;
  academic_rejection_reason?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ProfileUpdateInput {
  name?: string;
  college_name?: string;
  college_id?: string | null;
  usn?: string;
  department?: string;
  year_of_study?: string;
  branch?: string;
  division?: string;
  semester?: string;
  avatar_url?: string;
}

/** Whitelisted fields returned to authenticated viewers for another student's profile. */
export interface PublicProfile {
  id: string;
  name: string | null;
  college_name: string | null;
  year_of_study: string | null;
  semester: string | null;
  avatar_url: string | null;
}

export function isValidProfileUserId(userId: string): boolean {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(userId);
}

/**
 * Checks whether required academic profile information is complete.
 * Name, College (either college_name or college_id), Year of Study, and Semester are required.
 * Profile photo (avatar) is optional.
 */
export function isProfileComplete(profile: Partial<Profile> | null | undefined): boolean {
  if (!profile) return false;
  const hasName = Boolean(profile.name && profile.name.trim().length > 0);
  const hasCollege = Boolean(
    (profile.college_name && profile.college_name.trim().length > 0) ||
    (profile.college_id && profile.college_id.trim().length > 0)
  );
  const hasYear = Boolean(profile.year_of_study && profile.year_of_study.trim().length > 0);
  const hasSemester = Boolean(profile.semester && profile.semester.trim().length > 0);

  return hasName && hasCollege && hasYear && hasSemester;
}
