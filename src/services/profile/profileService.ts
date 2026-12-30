import { supabase, isSupabaseConfigured } from '../../lib/supabase';
import { isValidProfileUserId, type Profile, type ProfileUpdateInput, type PublicProfile } from '../../types/profile';
import { isProfileComplete } from '../../types/profile';
import { findCollegeByName } from '../college/collegeService';

export { isProfileComplete };

const profileIdentityColumns = 'id, name, college_name, college_id, usn, department, year_of_study, branch, division, semester, academic_verified, email, avatar_url, created_at, updated_at';
const profileCollegeColumns = 'id, name, college_name, college_id, year_of_study, semester, email, avatar_url, created_at, updated_at';
const profileLegacyColumns = 'id, name, college_name, year_of_study, semester, email, avatar_url, created_at, updated_at';

let arenaProfileColumnsSupported: boolean | null = null;

function isMissingArenaProfileColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  if (error.code === '42703') return true;
  const message = error?.message?.toLowerCase() || '';
  return ['usn', 'department', 'branch', 'division', 'academic_verified'].some((column) => message.includes(column));
}

/**
 * Resolves an avatar reference into a displayable URL.
 * If the reference is a storage path (e.g. "USER_ID/profile.jpg"), generates a signed URL from the private 'avatars' bucket.
 * If the reference is an external URL (e.g. from Google or GitHub), returns it.
 * If signed URL creation fails or no photo exists, falls back to the provided fallback URL or null.
 */
export async function getSignedAvatarUrl(
  avatarRef: string | null | undefined,
  fallbackUrl?: string | null,
  expirationSeconds: number = 86400
): Promise<string | null> {
  if (!isSupabaseConfigured()) {
    return fallbackUrl || null;
  }

  if (!avatarRef || !avatarRef.trim()) {
    return fallbackUrl || null;
  }

  const cleanRef = avatarRef.trim();

  // A legacy Supabase URL may contain an expired signed token. Resolve its
  // object path again so each display receives a fresh URL.
  const avatarsMatch = cleanRef.match(/\/storage\/v1\/object\/(?:public|sign)\/avatars\/([^?]+)/);
  if (avatarsMatch?.[1]) {
    try {
      const storagePath = decodeURIComponent(avatarsMatch[1]);
      const { data, error } = await supabase.storage.from('avatars').createSignedUrl(storagePath, expirationSeconds);
      if (!error && data?.signedUrl) return `${data.signedUrl}&t=${Date.now()}`;
      console.warn('Failed to refresh signed avatar URL:', error?.message);
      return fallbackUrl || null;
    } catch (err) {
      console.warn('Error refreshing signed avatar URL:', err);
      return fallbackUrl || null;
    }
  }

  // Keep non-Supabase provider URLs usable for legacy profile records.
  if (cleanRef.startsWith('http://') || cleanRef.startsWith('https://')) return cleanRef;

  // It is a storage path, e.g. "USER_ID/profile.jpg".
  const storagePath = cleanRef.replace(/^avatars\//, '');
  try {
    const { data, error } = await supabase.storage
      .from('avatars')
      .createSignedUrl(storagePath, expirationSeconds);

    if (error || !data?.signedUrl) {
      console.warn('Failed to create signed URL for avatar:', error?.message);
      return fallbackUrl || null;
    }

    return `${data.signedUrl}&t=${Date.now()}`;
  } catch (err) {
    console.warn('Exception creating signed URL for avatar:', err);
    return fallbackUrl || null;
  }
}

/**
 * Extracts the storage path from a URL or returns the path as-is.
 * Ensures public.profiles.avatar_url stores the storage path (e.g. "USER_ID/profile.jpg"),
 * not a temporary signed URL.
 */
export function extractStoragePath(urlOrPath: string | null | undefined): string | null {
  if (!urlOrPath || !urlOrPath.trim()) return null;
  const clean = urlOrPath.trim();

  // If it's a Supabase storage URL:
  const avatarsMatch = clean.match(/\/storage\/v1\/object\/(?:public|sign)\/avatars\/([^?]+)/);
  if (avatarsMatch && avatarsMatch[1]) {
    return decodeURIComponent(avatarsMatch[1]);
  }

  // If it's a prefixed path "avatars/USER_ID/profile.ext"
  if (clean.startsWith('avatars/')) {
    return clean.replace(/^avatars\//, '');
  }

  return clean;
}

/**
 * Merges authoritative student academic information submitted in Live Quiz Arena
 * into the general student profile.
 * - If profile does not have department, usn, division, year, semester, or college, fills from request.
 * - Handles pending verification state so submitted cohort values display with 'Pending Approval'.
 * - Preserves verified administrator data when present.
 */
export function mergeStudentAcademicDetails(
  profile: Profile | null,
  reqData: Record<string, any> | null
): Profile | null {
  if (!profile && !reqData) return null;

  const merged: Profile = profile
    ? { ...profile }
    : {
        id: reqData?.user_id || '',
        name: reqData?.full_name || null,
        college_name: null,
        college_id: reqData?.college_id || null,
        year_of_study: reqData?.year_of_study || null,
        semester: reqData?.semester || null,
        email: reqData?.email || null,
        avatar_url: null,
      };

  if (reqData) {
    if (!merged.college_id && reqData.college_id) {
      merged.college_id = reqData.college_id;
    }
    if (!merged.college_name && reqData.college_id) {
      const matched = findCollegeByName(reqData.college_id);
      if (matched) merged.college_name = matched.name;
    }
    if (!merged.usn && reqData.usn) {
      merged.usn = reqData.usn;
    }
    if (!merged.department && (reqData.department || reqData.branch)) {
      merged.department = reqData.department || reqData.branch;
    }
    if (!merged.branch && (reqData.branch || reqData.department)) {
      merged.branch = reqData.branch || reqData.department;
    }
    if (!merged.division && reqData.division) {
      merged.division = reqData.division;
    }
    if (!merged.year_of_study && reqData.year_of_study) {
      merged.year_of_study = reqData.year_of_study;
    }
    if (!merged.semester && reqData.semester) {
      merged.semester = reqData.semester;
    }

    merged.academic_status = reqData.status as 'pending' | 'approved' | 'rejected';
    merged.academic_rejection_reason = reqData.rejection_reason || null;

    if (reqData.status === 'approved') {
      merged.academic_verified = true;
    } else {
      merged.academic_verified = false;
    }
  } else {
    if (merged.academic_verified === true) {
      merged.academic_status = 'approved';
    } else if (merged.department || merged.usn || merged.division) {
      merged.academic_status = 'pending';
    } else {
      merged.academic_status = 'unsubmitted';
    }
  }

  return merged;
}

export async function fetchProfile(userId: string): Promise<Profile | null> {
  if (!isSupabaseConfigured() || !userId) return null;

  try {
    let data: any = null;
    let error: any = null;

    let result;
    if (arenaProfileColumnsSupported === false) {
      result = await supabase
        .from('profiles')
        .select(profileCollegeColumns)
        .eq('id', userId)
        .maybeSingle();
    } else {
      result = await supabase
        .from('profiles')
        .select(profileIdentityColumns)
        .eq('id', userId)
        .maybeSingle();

      if (isMissingArenaProfileColumn(result.error)) {
        arenaProfileColumnsSupported = false;
        result = await supabase
          .from('profiles')
          .select(profileCollegeColumns)
          .eq('id', userId)
          .maybeSingle();
      } else if (!result.error) {
        arenaProfileColumnsSupported = true;
      }
    }

    if (result.error?.message.includes('college_id')) {
      result = await supabase
        .from('profiles')
        .select(profileLegacyColumns)
        .eq('id', userId)
        .maybeSingle();
    }

    data = result.data;
    error = result.error;
    if (error) {
      console.warn('Profile fetch warning:', error.message);
      return null;
    }

    const profileData = data as Profile | null;

    // Retrieve submitted academic details from live_quiz_student_requests
    try {
      const { data: reqData } = await supabase
        .from('live_quiz_student_requests')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      return mergeStudentAcademicDetails(profileData, reqData);
    } catch {
      return profileData ? mergeStudentAcademicDetails(profileData, null) : null;
    }
  } catch (err) {
    console.error('Error fetching profile:', err);
    return null;
  }
}

export async function fetchAdminProfile(userId: string): Promise<Profile | null> {
  if (!isSupabaseConfigured() || !userId) return null;

  try {
    let result = await supabase
      .from('profiles')
      .select(profileCollegeColumns)
      .eq('id', userId)
      .maybeSingle();

    if (result.error?.message.includes('college_id')) {
      result = await supabase
        .from('profiles')
        .select(profileLegacyColumns)
        .eq('id', userId)
        .maybeSingle();
    }

    if (result.error || !result.data) return null;
    return result.data as Profile;
  } catch (err) {
    console.warn('Error fetching admin profile:', err);
    return null;
  }
}

export async function updateProfile(
  expectedUserId: string,
  updates: ProfileUpdateInput
): Promise<Profile> {
  if (!isSupabaseConfigured()) {
    throw new Error('Account services are temporarily unavailable. Please try again later.');
  }

  // Security enforcement: verify the current authenticated user matches expectedUserId
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error('You must be logged in to update your profile.');
  }

  if (user.id !== expectedUserId) {
    throw new Error('Unauthorized profile modification attempt detected.');
  }

  // Update only permitted fields on user's own record
  const payload: Partial<Profile> = {
    updated_at: new Date().toISOString(),
  };

  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.college_name !== undefined) payload.college_name = updates.college_name.trim();
  if (updates.college_id !== undefined) payload.college_id = updates.college_id;
  if (updates.department !== undefined) payload.department = updates.department.trim();
  if (updates.branch !== undefined) payload.branch = updates.branch.trim();
  if (updates.usn !== undefined) payload.usn = updates.usn.trim();
  if (updates.division !== undefined) payload.division = updates.division.trim();
  if (updates.year_of_study !== undefined) payload.year_of_study = updates.year_of_study;
  if (updates.semester !== undefined) payload.semester = updates.semester;

  // Ensure storage path is saved, not a temporary signed URL
  if (updates.avatar_url !== undefined) {
    payload.avatar_url = extractStoragePath(updates.avatar_url);
  }

  let result;
  if (arenaProfileColumnsSupported === false) {
    result = await supabase
      .from('profiles')
      .update(payload)
      .eq('id', user.id)
      .select(profileCollegeColumns)
      .single();
  } else {
    result = await supabase
      .from('profiles')
      .update(payload)
      .eq('id', user.id)
      .select(profileIdentityColumns)
      .single();

    if (isMissingArenaProfileColumn(result.error)) {
      arenaProfileColumnsSupported = false;
      result = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', user.id)
        .select(profileCollegeColumns)
        .single();
    } else if (!result.error) {
      arenaProfileColumnsSupported = true;
    }
  }

  if (result.error?.message.includes('college_id')) {
    result = await supabase
      .from('profiles')
      .update(payload)
      .eq('id', user.id)
      .select(profileLegacyColumns)
      .single();
  }

  if (result.error) {
    throw new Error(`Failed to update profile: ${result.error.message}`);
  }

  const updatedProfile = result.data as Profile;

  return updatedProfile;
}

/**
 * Uploads a profile photo to the private 'avatars' bucket.
 * Structure: avatars/{user_id}/profile.{extension}
 * Accepts JPG, JPEG, PNG, and WEBP up to 5 MB.
 * Stores STORAGE PATH in public.profiles.avatar_url.
 * Returns a fresh signed URL for immediate UI display.
 */
export async function uploadAvatar(file: File, expectedUserId?: string): Promise<string>;
export async function uploadAvatar(expectedUserId: string, file: File): Promise<string>;
export async function uploadAvatar(
  firstArg: File | string,
  secondArg?: File | string
): Promise<string> {
  if (!isSupabaseConfigured()) {
    throw new Error('Profile photo upload is temporarily unavailable. Please try again later.');
  }

  let file: File;
  let expectedUserId: string | undefined;

  if (typeof firstArg === 'string') {
    expectedUserId = firstArg;
    if (!(secondArg instanceof File)) {
      throw new Error('Please select an image file to upload.');
    }
    file = secondArg;
  } else {
    file = firstArg;
    if (typeof secondArg === 'string') {
      expectedUserId = secondArg;
    }
  }

  // 1. Validate that a file was selected
  if (!file) {
    throw new Error('Please select an image file to upload.');
  }

  // Before uploading, get the authenticated user
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    throw new Error('Please sign in before uploading a profile photo.');
  }

  if (expectedUserId && user.id !== expectedUserId) {
    throw new Error('Unauthorized avatar upload.');
  }

  // 2. Accept image files only
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Only image files are accepted.');
  }

  // 3. Allow JPG, JPEG, PNG, and WEBP
  const allowedExtensions = ['jpg', 'jpeg', 'png', 'webp'];
  const rawExtension = file.name.split('.').pop()?.toLowerCase() || '';
  if (!allowedExtensions.includes(rawExtension)) {
    throw new Error('Only JPG, JPEG, PNG, and WEBP images are allowed.');
  }

  const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (file.type && !allowedMimeTypes.includes(file.type)) {
    throw new Error('Only JPG, JPEG, PNG, and WEBP images are allowed.');
  }

  // Standardize extension (jpeg -> jpg)
  const extension = rawExtension === 'jpeg' ? 'jpg' : rawExtension;

  // 4. Limit the file size to 5 MB
  const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('Profile photo file size exceeds 5 MB. Please select a smaller image.');
  }

  const { data: currentProfile, error: profileReadError } = await supabase
    .from('profiles')
    .select('avatar_url')
    .eq('id', user.id)
    .maybeSingle();
  if (profileReadError) throw new Error(`Could not read the current profile photo: ${profileReadError.message}`);

  let currentAvatarUrl: string | null = null;
  if (!currentProfile) {
    const { data: newProfile, error: upsertErr } = await supabase
      .from('profiles')
      .upsert({
        id: user.id,
        email: user.email,
        name: user.user_metadata?.full_name || user.user_metadata?.name || '',
        updated_at: new Date().toISOString(),
      })
      .select('avatar_url')
      .maybeSingle();
    if (upsertErr) {
      throw new Error(`Your profile record could not be initialized: ${upsertErr.message}`);
    }
    currentAvatarUrl = newProfile?.avatar_url || null;
  } else {
    currentAvatarUrl = currentProfile.avatar_url;
  }

  const previousPath = extractStoragePath(currentAvatarUrl);
  const filePath = `${user.id}/${crypto.randomUUID()}.${extension}`;
  const contentType = file.type || (extension === 'jpg' ? 'image/jpeg' : `image/${extension}`);

  // Upload to a unique path so a failed profile update never destroys the old photo.
  const { error: uploadError } = await supabase.storage
    .from('avatars')
    .upload(filePath, file, {
      cacheControl: '3600',
      upsert: false,
      contentType,
    });

  if (uploadError) {
    console.error('Storage upload error:', uploadError);
    const msg = uploadError.message?.toLowerCase() || '';
    if (
      msg.includes('bucket not found') ||
      msg.includes('bucket_not_found') ||
      msg.includes('not found') ||
      (uploadError as unknown as { statusCode?: number | string }).statusCode === 404 ||
      (uploadError as unknown as { statusCode?: number | string }).statusCode === '404' ||
      (uploadError as unknown as { status?: number | string }).status === 404
    ) {
      throw new Error('Profile photo upload is temporarily unavailable. Please try again later.');
    }
    throw new Error(`Profile photo upload failed: ${uploadError.message}`);
  }

  try {
    await updateProfile(user.id, { avatar_url: filePath });
  } catch (err) {
    const { error: cleanupError } = await supabase.storage.from('avatars').remove([filePath]);
    const cleanupNote = cleanupError ? ` The new Storage object also could not be removed: ${cleanupError.message}` : '';
    throw new Error(`${err instanceof Error ? err.message : 'The profile photo could not be saved.'}${cleanupNote}`);
  }

  if (previousPath?.startsWith(`${user.id}/`) && previousPath !== filePath) {
    try {
      await removeAvatarObject(user.id, previousPath);
    } catch (cleanupError) {
      console.warn('The new profile photo is active, but the previous Storage object could not be removed:', cleanupError);
    }
  }

  return filePath;
}

/** Fetch only fields approved for display to other signed-in students. */
export async function fetchPublicProfiles(userIds: string[]): Promise<PublicProfile[]> {
  const uniqueIds = [...new Set(userIds.filter(Boolean))];
  if (!uniqueIds.length) return [];

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) throw new Error('Sign in to view student profiles.');

  const profiles: PublicProfile[] = [];
  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const { data, error } = await supabase.rpc('get_public_profiles', {
      requested_user_ids: uniqueIds.slice(offset, offset + 100),
    });
    if (error) throw new Error(`Could not load uploader profiles: ${error.message}`);
    profiles.push(...((data || []) as PublicProfile[]));
  }
  return profiles;
}

export async function fetchPublicProfile(userId: string): Promise<PublicProfile | null> {
  if (!isValidProfileUserId(userId)) return null;
  const profiles = await fetchPublicProfiles([userId]);
  return profiles[0] || null;
}

async function removeAvatarObject(userId: string, storagePath: string): Promise<void> {
  if (!storagePath.startsWith(`${userId}/`)) {
    throw new Error('The avatar Storage path does not belong to the authenticated user.');
  }

  const { data: removed, error: removeError } = await supabase.storage
    .from('avatars')
    .remove([storagePath]);
  if (!removeError && removed?.some((object) => object.name === storagePath)) return;

  const [folder, fileName] = [storagePath.slice(0, storagePath.lastIndexOf('/')), storagePath.split('/').pop() || ''];
  const { data: remaining, error: checkError } = await supabase.storage
    .from('avatars')
    .list(folder, { search: fileName, limit: 100 });
  if (checkError) {
    throw new Error(`Could not confirm avatar removal: ${removeError?.message || checkError.message}`);
  }
  if ((remaining || []).some((file) => file.name === fileName)) {
    throw new Error(`The avatar file could not be removed: ${removeError?.message || 'Storage still contains the object.'}`);
  }
}

export async function deleteAvatar(expectedUserId: string): Promise<void> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) throw new Error('Please sign in before deleting a profile photo.');
  if (authData.user.id !== expectedUserId) throw new Error('You can only delete your own profile photo.');

  const { data: currentProfile, error: profileReadError } = await supabase
    .from('profiles')
    .select('avatar_url')
    .eq('id', expectedUserId)
    .maybeSingle();
  if (profileReadError) throw new Error(`Could not read the current profile photo: ${profileReadError.message}`);
  if (!currentProfile) throw new Error('Your profile record was not found.');

  const storagePath = extractStoragePath(currentProfile.avatar_url);
  if (storagePath?.startsWith(`${expectedUserId}/`)) {
    await removeAvatarObject(expectedUserId, storagePath);
  }

  try {
    await updateProfile(expectedUserId, { avatar_url: '' });
  } catch (err) {
    throw new Error(
      `The Storage photo was removed, but profiles.avatar_url could not be cleared. ` +
      `${err instanceof Error ? err.message : 'Profile update failed.'} Retry deleting the photo.`
    );
  }
}

