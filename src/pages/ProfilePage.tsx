import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
  User,
  Mail,
  GraduationCap,
  Layers,
  Edit3,
  Save,
  X,
  Camera,
  CheckCircle2,
  Building,
  Upload,
  Trash2,
  KeyRound,
  LogOut,
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  Clock,
  BookOpen,
  Hash,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { deleteAvatar, updateProfile, uploadAvatar } from '../services/profile/profileService';
import { updatePassword } from '../services/auth/authService';
import {
  submitStudentAcademicRequest,
  getStudentAcademicRequest,
  type LiveQuizStudentAcademicRequest,
} from '../services/liveQuizArena/liveQuizArenaService';
import type { ProfileUpdateInput } from '../types/profile';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Alert } from '../components/ui/Alert';
import { Modal } from '../components/ui/Modal';
import { SignOutConfirmModal } from '../components/ui/SignOutConfirmModal';
import { BackButton } from '../components/BackButton';
import { DepartmentSelector } from '../components/DepartmentSelector';
import { findCollegeByName } from '../services/college/collegeService';

export const ProfilePage: React.FC = () => {
  const { user, profile, refreshProfile, signOut } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [deletingPhoto, setDeletingPhoto] = useState(false);
  const [confirmDeletePhoto, setConfirmDeletePhoto] = useState(false);
  const [isSignOutModalOpen, setIsSignOutModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Change Password Modal State
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordModalFeedback, setPasswordModalFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Live Quiz Arena academic request state
  const [academicRequest, setAcademicRequest] = useState<LiveQuizStudentAcademicRequest | null>(null);
  const [colleges, setColleges] = useState<Array<{ id: string; name: string; code?: string }>>([]);

  const loadAcademicRequest = useCallback(async () => {
    if (!user?.id || user.user_metadata?.role === 'admin') return;
    try {
      const res = await getStudentAcademicRequest();
      setAcademicRequest(res.request);
      if (res.colleges) setColleges(res.colleges);
    } catch {
      // Ignore if unavailable
    }
  }, [user?.id, user?.user_metadata?.role]);

  useEffect(() => {
    void loadAcademicRequest();
  }, [loadAcademicRequest, profile?.updated_at]);

  // Resolve effective academic display values from profile or Live Quiz Arena request
  const displayDepartment =
    profile?.department ||
    profile?.branch ||
    academicRequest?.department ||
    academicRequest?.branch ||
    '';

  const displayUsn = profile?.usn || academicRequest?.usn || '';

  const displayDivision = profile?.division || academicRequest?.division || '';

  const displayCollegeName =
    profile?.college_name ||
    (academicRequest?.college_id
      ? colleges.find((c) => c.id === academicRequest.college_id)?.name ||
        findCollegeByName(academicRequest.college_id)?.name ||
        academicRequest.college_id
      : '') ||
    '';

  const displayYear =
    profile?.year_of_study ||
    (academicRequest?.year_of_study
      ? academicRequest.year_of_study.includes('Year')
        ? academicRequest.year_of_study
        : `${academicRequest.year_of_study} Year`
      : '');

  const displaySemester =
    profile?.semester ||
    (academicRequest?.semester
      ? academicRequest.semester.includes('Semester')
        ? academicRequest.semester
        : `Semester ${academicRequest.semester}`
      : '');

  const isAcademicVerified = Boolean(
    academicRequest
      ? academicRequest.status === 'approved'
      : profile?.academic_verified === true
  );

  const isAcademicRejected =
    !isAcademicVerified &&
    (academicRequest?.status === 'rejected' || profile?.academic_status === 'rejected');

  const isAcademicPending =
    !isAcademicVerified &&
    !isAcademicRejected &&
    (academicRequest?.status === 'pending' ||
      profile?.academic_status === 'pending' ||
      Boolean(displayDepartment || displayUsn || displayDivision));

  // College details for display mode
  const profileCollegeDetails = displayCollegeName ? findCollegeByName(displayCollegeName) : null;

  // Form State
  const [name, setName] = useState('');
  const [avatarUrlInput, setAvatarUrlInput] = useState('');
  const [usn, setUsn] = useState('');
  const [department, setDepartment] = useState('');
  const [division, setDivision] = useState('');

  // Initialize fields from profile or academicRequest or user
  useEffect(() => {
    if (profile || academicRequest) {
      setName(profile?.name || user?.user_metadata?.full_name || user?.user_metadata?.name || '');
      setAvatarUrlInput(profile?.avatar_url || '');
      setUsn(profile?.usn || academicRequest?.usn || '');
      setDepartment(profile?.department || profile?.branch || academicRequest?.department || academicRequest?.branch || '');
      setDivision(profile?.division || academicRequest?.division || '');
    } else if (user) {
      setName(user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0] || '');
      setAvatarUrlInput('');
      setUsn('');
      setDepartment('');
      setDivision('');
    }
  }, [profile, academicRequest, user]);

  // Check URL query param ?edit=true
  useEffect(() => {
    if (searchParams.get('edit') === 'true') {
      setIsEditing(true);
    }
  }, [searchParams]);

  const handleStartEditing = () => {
    setIsEditing(true);
    setSearchParams({ edit: 'true' });
  };

  const handleCancelEditing = () => {
    setIsEditing(false);
    setSearchParams({});
    setFeedback(null);
    if (profile || academicRequest) {
      setName(profile?.name || '');
      setAvatarUrlInput(profile?.avatar_url || '');
      setUsn(profile?.usn || academicRequest?.usn || '');
      setDepartment(profile?.department || profile?.branch || academicRequest?.department || academicRequest?.branch || '');
      setDivision(profile?.division || academicRequest?.division || '');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (!name.trim()) {
      setFeedback({ type: 'error', message: 'Full name cannot be blank.' });
      return;
    }

    try {
      setSaving(true);
      setFeedback(null);

      const updateData: ProfileUpdateInput = {
        name: name.trim(),
      };

      if (!isAcademicVerified) {
        if (usn.trim()) updateData.usn = usn.trim().toUpperCase();
        if (department.trim()) {
          updateData.department = department.trim();
          updateData.branch = department.trim();
        }
        if (division.trim()) updateData.division = division.trim().toUpperCase();
      }

      await updateProfile(user.id, updateData);

      // If unverified and full cohort academic fields are present, sync to Live Quiz Arena verification queue
      let syncWarning = '';
      if (!isAcademicVerified && (updateData.usn || updateData.department || updateData.division)) {
        const collegeIdToSync =
          profile?.college_id ||
          academicRequest?.college_id ||
          (displayCollegeName ? findCollegeByName(displayCollegeName)?.id : '') ||
          '';

        const yearToSync = displayYear || profile?.year_of_study || academicRequest?.year_of_study || '';
        const semesterToSync = displaySemester || profile?.semester || academicRequest?.semester || '';
        const finalUsn = updateData.usn || displayUsn;
        const finalDept = updateData.department || displayDepartment;
        const finalDivision = updateData.division || displayDivision;

        if (collegeIdToSync && finalUsn && finalDept && finalDivision && yearToSync && semesterToSync) {
          try {
            const syncRes = await submitStudentAcademicRequest({
              college_id: collegeIdToSync,
              college_name: displayCollegeName || undefined,
              full_name: name.trim(),
              usn: finalUsn,
              department: finalDept,
              year_of_study: yearToSync,
              branch: finalDept,
              division: finalDivision,
              semester: semesterToSync,
            });
            setAcademicRequest(syncRes);
          } catch (syncErr: unknown) {
            syncWarning = syncErr instanceof Error ? syncErr.message : 'Academic verification request could not be synced.';
          }
        }
      }

      await refreshProfile();
      await loadAcademicRequest();
      if (syncWarning) {
        setFeedback({
          type: 'error',
          message: `Basic profile saved, but Live Quiz cohort verification submission failed: ${syncWarning}`,
        });
      } else {
        setFeedback({ type: 'success', message: 'Student profile updated successfully!' });
        setIsEditing(false);
        setSearchParams({});
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update profile.';
      setFeedback({ type: 'error', message: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!user) {
      setFeedback({
        type: 'error',
        message: 'Please sign in before uploading a profile photo.',
      });
      return;
    }

    // Client-side quick validation: only JPG, JPEG, PNG, WEBP and <= 5 MB
    const allowedExtensions = ['jpg', 'jpeg', 'png', 'webp'];
    const fileExtension = file.name.split('.').pop()?.toLowerCase() || '';
    if (!allowedExtensions.includes(fileExtension)) {
      setFeedback({
        type: 'error',
        message: 'Unsupported image format. Allowed formats are JPG, JPEG, PNG, and WEBP.',
      });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFeedback({
        type: 'error',
        message: 'Profile photo file size exceeds 5 MB. Please select a smaller image.',
      });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      setUploadingPhoto(true);
      setFeedback(null);
      const newUrl = await uploadAvatar(file, user.id);
      setAvatarUrlInput(newUrl);
      await refreshProfile();
      setFeedback({
        type: 'success',
        message: 'Profile photo uploaded and updated successfully!',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Photo upload failed.';
      setFeedback({
        type: 'error',
        message: msg,
      });
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDeleteAvatar = async () => {
    if (!user) {
      setFeedback({ type: 'error', message: 'Please sign in before deleting a profile photo.' });
      return;
    }
    try {
      setDeletingPhoto(true);
      setFeedback(null);
      await deleteAvatar(user.id);
      setAvatarUrlInput('');
      setConfirmDeletePhoto(false);
      await refreshProfile();
      setFeedback({ type: 'success', message: 'Profile photo deleted successfully.' });
    } catch (err: unknown) {
      setFeedback({ type: 'error', message: err instanceof Error ? err.message : 'Profile photo could not be deleted.' });
    } finally {
      setDeletingPhoto(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      setPasswordModalFeedback({
        type: 'error',
        message: 'Password must be at least 6 characters long.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordModalFeedback({
        type: 'error',
        message: 'Passwords do not match.',
      });
      return;
    }

    try {
      setSavingPassword(true);
      setPasswordModalFeedback(null);
      await updatePassword(newPassword);
      setFeedback({
        type: 'success',
        message: 'Password updated successfully!',
      });
      setIsPasswordModalOpen(false);
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update password.';
      setPasswordModalFeedback({ type: 'error', message: msg });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleLogout = () => {
    setIsSignOutModalOpen(true);
  };

  const handleConfirmSignOut = async () => {
    await signOut();
    setIsSignOutModalOpen(false);
    navigate('/login', { replace: true });
  };

  const displayName = profile?.name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'Student';
  const displayEmail = profile?.email || user?.email || '';
  const isEmailVerified = Boolean(user?.email_confirmed_at);

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Back Navigation Button */}
      <SignOutConfirmModal
        isOpen={isSignOutModalOpen}
        onClose={() => setIsSignOutModalOpen(false)}
        onConfirm={handleConfirmSignOut}
      />
      <div className="flex items-center justify-start">
        {isEditing ? (
          <BackButton
            label="Back to Profile"
            onClick={handleCancelEditing}
            fallback="/profile"
          />
        ) : (
          <BackButton
            fallback="/dashboard"
            label="Back to Dashboard"
          />
        )}
      </div>

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Student Profile
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Manage your verified academic credentials and university affiliations.
          </p>
        </div>

        {!isEditing && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleStartEditing}
              leftIcon={<Edit3 className="w-4 h-4" />}
            >
              Edit Profile
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setPasswordModalFeedback(null);
                setNewPassword('');
                setConfirmNewPassword('');
                setIsPasswordModalOpen(true);
              }}
              leftIcon={<KeyRound className="w-4 h-4 text-indigo-500" />}
            >
              Change Password
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              leftIcon={<LogOut className="w-4 h-4 text-rose-500" />}
            >
              Logout
            </Button>
          </div>
        )}
      </div>

      {feedback && (
        <Alert variant={feedback.type} onDismiss={() => setFeedback(null)}>
          {feedback.message}
        </Alert>
      )}

      {/* Main Profile Card */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        {/* Banner with Avatar */}
        <div className="bg-gradient-to-r from-indigo-700 via-indigo-800 to-violet-900 p-6 sm:p-8 text-white relative">
          <div className="flex flex-col sm:flex-row items-center sm:items-end gap-5">
            {/* Avatar with optional change overlay */}
            <div className="relative group">
              <ProfileAvatar
                name={displayName}
                avatarUrl={profile?.avatar_url || avatarUrlInput}
                size="xl"
                className="border-4 border-white/20 shadow-xl"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingPhoto}
                className="absolute inset-0 rounded-full bg-slate-950/60 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white transition-opacity cursor-pointer text-[10px] font-semibold"
                title="Change Avatar"
              >
                {uploadingPhoto ? (
                  <span className="animate-spin">⌛</span>
                ) : (
                  <>
                    <Camera className="w-5 h-5 mb-0.5" />
                    <span>Upload</span>
                  </>
                )}
              </button>

              {profile?.avatar_url && <button
                type="button"
                onClick={() => { setFeedback(null); setConfirmDeletePhoto(true); }}
                disabled={uploadingPhoto || deletingPhoto}
                className="absolute -right-1 -bottom-1 z-10 w-8 h-8 rounded-full inline-flex items-center justify-center bg-white text-rose-600 shadow-md border border-rose-100 hover:bg-rose-50 disabled:opacity-60"
                title="Delete profile photo"
                aria-label="Delete profile photo"
              ><Trash2 className="w-4 h-4" /></button>}

              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                onChange={handleFileUpload}
                className="hidden"
              />
            </div>

            {/* Profile Header Details */}
            <div className="text-center sm:text-left space-y-1">
              <div className="flex items-center justify-center sm:justify-start gap-2">
                <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
                  {displayName}
                </h2>
                {isEmailVerified && (
                  <span
                    title="Verified University Student"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30"
                  >
                    <CheckCircle2 className="w-3 h-3 text-emerald-300" />
                    Verified
                  </span>
                )}
              </div>
              <p className="text-xs text-indigo-200 flex items-center justify-center sm:justify-start gap-1.5">
                <Mail className="w-3.5 h-3.5 opacity-80" />
                <span>{displayEmail}</span>
              </p>
              <p className="text-[11px] text-indigo-300/80">
                {displayCollegeName || 'College not registered'} • {displayYear || 'Year not set'}
              </p>
            </div>
          </div>
        </div>

        {/* Profile Content: View or Edit Form */}
        <div className="p-6 sm:p-8">
          {isEditing ? (
            /* Edit Form */
            <form onSubmit={handleSaveProfile} className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Full Name */}
                <Input
                  label="Student Full Name"
                  placeholder="e.g. Rashmi Chimmalagi"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  leftIcon={<User className="w-4 h-4" />}
                  required
                />

                {/* Email (Read Only per specifications) */}
                <Input
                  label="Email Address (Read-Only)"
                  value={displayEmail}
                  disabled
                  leftIcon={<Mail className="w-4 h-4" />}
                  helperText="Your registered email address is used to sign in."
                />

                {/* Department */}
                <div>
                  <DepartmentSelector
                    label="Department"
                    value={department}
                    disabled={isAcademicVerified}
                    onChange={(nextDept) => setDepartment(nextDept)}
                    placeholder="Search or select your department"
                    customPlaceholder="Enter your department name"
                    helperText={isAcademicVerified ? 'Verified by college administrator (locked).' : 'Search your department or select Other / Custom Department.'}
                  />
                </div>
                {/* USN */}
                <Input
                  label="University Seat Number (USN)"
                  placeholder="Enter your USN"
                  value={usn}
                  disabled={isAcademicVerified}
                  onChange={(e) => setUsn(e.target.value.toUpperCase())}
                  leftIcon={<Hash className="w-4 h-4" />}
                  helperText={isAcademicVerified ? 'Verified by college administrator (locked).' : 'Enter your official university USN.'}
                />

                {/* Division */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Division / Section
                  </label>
                  <select
                    value={division}
                    disabled={isAcademicVerified}
                    onChange={(e) => setDivision(e.target.value.toUpperCase())}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-60"
                  >
                    <option value="">Select your division</option>
                    <option value="A">Division A</option>
                    <option value="B">Division B</option>
                    <option value="C">Division C</option>
                    <option value="D">Division D</option>
                  </select>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {isAcademicVerified ? 'Verified by college administrator (locked).' : 'Select your class section.'}
                  </p>
                </div>

                <div className="md:col-span-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-4 text-xs leading-relaxed text-indigo-900 dark:border-indigo-900/50 dark:bg-indigo-950/30 dark:text-indigo-200">
                  {isAcademicVerified
                    ? 'Your academic credentials (College, USN, Department, Year, Semester, Division) are verified by your college administrator and cannot be modified directly. Contact your administrator if you need corrections.'
                    : 'Your submitted academic credentials are saved and pending administrator verification. You can update your department, USN, or division before verification.'}
                </div>

                {/* Avatar Upload */}
                <div className="md:col-span-2 space-y-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Avatar Photo</label>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => fileInputRef.current?.click()}
                      isLoading={uploadingPhoto}
                      leftIcon={<Upload className="w-4 h-4" />}
                    >
                      Upload New Photo (Storage)
                    </Button>
                    <span className="text-[11px] text-slate-400">
                      Max file size: 5 MB (JPG, PNG, WEBP)
                    </span>
                  </div>

                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancelEditing}
                  leftIcon={<X className="w-4 h-4" />}
                >
                  Cancel
                </Button>

                <Button
                  type="submit"
                  variant="primary"
                  isLoading={saving}
                  leftIcon={<Save className="w-4 h-4" />}
                >
                  {saving ? 'Saving profile...' : 'Save Profile Changes'}
                </Button>
              </div>
            </form>
          ) : (
            /* View Details */
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Academic Verification Status */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-2 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                      <ShieldCheck className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
                      <span>Academic Verification Status</span>
                    </div>
                    {isAcademicVerified ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-1 rounded-full border border-emerald-200 dark:border-emerald-800">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        Verified Academic Profile
                      </span>
                    ) : isAcademicPending ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 px-3 py-1 rounded-full border border-amber-200 dark:border-amber-800">
                        <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        Academic Verification: Pending Approval
                      </span>
                    ) : isAcademicRejected ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 px-3 py-1 rounded-full border border-red-200 dark:border-red-800">
                        <X className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                        Academic Verification: Rejected
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-3 py-1 rounded-full border border-slate-300 dark:border-slate-700">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        Academic Details Not Submitted
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {isAcademicVerified
                      ? 'Your academic credentials have been verified by your college administrator. Your department and cohort details are authoritative and locked for secure live quiz participation.'
                      : isAcademicPending
                        ? 'Your cohort details have been submitted and are awaiting review and approval by your college administrator. You can discover matching live quizzes in the arena; quiz participation will unlock once approved.'
                        : isAcademicRejected
                          ? `Your academic verification was rejected: ${academicRequest?.rejection_reason || profile?.academic_rejection_reason || 'Information could not be verified'}. Please update your details and resubmit.`
                          : 'Submit your USN, department, and college cohort details in Live Quiz Arena or edit your profile to get verified by your college administrator.'}
                  </p>
                </div>

                {/* Full Name */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                    <User className="w-3.5 h-3.5" />
                    <span>Student Name</span>
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {profile?.name || 'Not provided'}
                  </p>
                </div>

                {/* Email */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                    <Mail className="w-3.5 h-3.5" />
                    <span>Email Address</span>
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {displayEmail || 'Not provided'}
                  </p>
                </div>

                {/* College Name */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1.5 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                      <Building className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
                      <span>College / Institution</span>
                    </div>
                    {profileCollegeDetails?.aishe_code && (
                      <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/50 px-2 py-0.5 rounded-full border border-indigo-200/60 dark:border-indigo-800/60">
                        AISHE: {profileCollegeDetails.aishe_code}
                      </span>
                    )}
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {displayCollegeName || (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        No college added yet
                      </span>
                    )}
                  </p>
                  {profileCollegeDetails && (
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 flex-wrap pt-0.5">
                      <span>{profileCollegeDetails.city}, {profileCollegeDetails.state}</span>
                      <span>•</span>
                      <span className="text-indigo-600 dark:text-indigo-400 font-medium">{profileCollegeDetails.college_type}</span>
                    </div>
                  )}
                </div>

                {/* Department */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                      <BookOpen className="w-3.5 h-3.5 text-indigo-500" />
                      <span>Department</span>
                    </div>
                    {displayDepartment && (
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                          isAcademicVerified
                            ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200/50 dark:border-emerald-900/50'
                            : 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200/50 dark:border-amber-900/50'
                        }`}
                      >
                        {isAcademicVerified ? 'Verified' : 'Pending Approval'}
                      </span>
                    )}
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {displayDepartment || (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        Not specified
                      </span>
                    )}
                  </p>
                </div>

                {/* USN */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                      <Hash className="w-3.5 h-3.5 text-indigo-500" />
                      <span>University Seat Number (USN)</span>
                    </div>
                    {displayUsn && (
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                          isAcademicVerified
                            ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200/50 dark:border-emerald-900/50'
                            : 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200/50 dark:border-amber-900/50'
                        }`}
                      >
                        {isAcademicVerified ? 'Verified' : 'Pending Approval'}
                      </span>
                    )}
                  </div>
                  <p className="text-base font-bold font-mono text-slate-900 dark:text-white">
                    {displayUsn || (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        Not assigned
                      </span>
                    )}
                  </p>
                </div>

                {/* Year of Study */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                    <GraduationCap className="w-3.5 h-3.5" />
                    <span>Year of Study</span>
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {displayYear || (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        Not specified
                      </span>
                    )}
                  </p>
                </div>

                {/* Semester */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                    <Layers className="w-3.5 h-3.5" />
                    <span>Current Semester</span>
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {displaySemester || (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        Not specified
                      </span>
                    )}
                  </p>
                </div>

                {/* Division */}
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                      <Layers className="w-3.5 h-3.5 text-indigo-500" />
                      <span>Division / Section</span>
                    </div>
                    {displayDivision && (
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded border ${
                          isAcademicVerified
                            ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200/50 dark:border-emerald-900/50'
                            : 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border-amber-200/50 dark:border-amber-900/50'
                        }`}
                      >
                        {isAcademicVerified ? 'Verified' : 'Pending Approval'}
                      </span>
                    )}
                  </div>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {displayDivision ? `Division ${displayDivision}` : (
                      <span className="text-slate-400 dark:text-slate-500 text-sm italic font-normal">
                        Not specified
                      </span>
                    )}
                  </p>
                </div>

              </div>

            </div>
          )}
        </div>
      </div>

      <Modal
        isOpen={confirmDeletePhoto}
        onClose={() => !deletingPhoto && setConfirmDeletePhoto(false)}
        title="Delete this profile photo?"
        description="The image will be permanently removed from Storage and your profile photo will be cleared."
        maxWidth="sm"
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" disabled={deletingPhoto} onClick={() => setConfirmDeletePhoto(false)}>Cancel</Button>
          <Button type="button" variant="danger" isLoading={deletingPhoto} leftIcon={<Trash2 className="w-4 h-4" />} onClick={() => void handleDeleteAvatar()}>Delete photo</Button>
        </div>
      </Modal>



      {/* Change Password Modal */}
      <Modal
        isOpen={isPasswordModalOpen}
        onClose={() => setIsPasswordModalOpen(false)}
        title="Change Password"
        description="Change the password you use to sign in to StudyMate AI."
      >
        <form onSubmit={handlePasswordChange} className="space-y-4 pt-2">
          {passwordModalFeedback && (
            <Alert
              variant={passwordModalFeedback.type}
              onDismiss={() => setPasswordModalFeedback(null)}
            >
              {passwordModalFeedback.message}
            </Alert>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              New Password *
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showNewPassword ? 'text' : 'password'}
                placeholder="Enter new password (min. 6 chars)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={6}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Confirm New Password *
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showConfirmNewPassword ? 'text' : 'password'}
                placeholder="Confirm new password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                required
                minLength={6}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => setShowConfirmNewPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showConfirmNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsPasswordModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              isLoading={savingPassword}
              leftIcon={<KeyRound className="w-4 h-4" />}
            >
              Update Password
            </Button>
          </div>
        </form>
      </Modal>


    </div>
  );
};
