import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  User,
  Mail,
  GraduationCap,
  Layers,
  Lock,
  Eye,
  EyeOff,
  Camera,
  CheckCircle2,
  Sparkles,
  Upload,
  Hash,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { updateProfile, uploadAvatar } from '../services/profile/profileService';
import { updatePassword } from '../services/auth/authService';
import { submitStudentAcademicRequest } from '../services/liveQuizArena/liveQuizArenaService';
import { findCollegeByName } from '../services/college/collegeService';
import { isProfileComplete } from '../types/profile';
import {
  YEAR_OPTIONS,
  getSemestersForYear,
  isSemesterValidForYear,
  normalizeSemester,
} from '../constants/academic';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { CollegeSelector } from '../components/CollegeSelector';
import { DepartmentSelector } from '../components/DepartmentSelector';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Alert } from '../components/ui/Alert';

export const CompleteProfilePage: React.FC = () => {
  const { user, profile, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Form states
  const [name, setName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [department, setDepartment] = useState('');
  const [isCustomDepartment, setIsCustomDepartment] = useState(false);
  const [usn, setUsn] = useState('');
  const [division, setDivision] = useState('');
  const [yearOfStudy, setYearOfStudy] = useState('');
  const [semester, setSemester] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // If already profile-complete, redirect to dashboard
  useEffect(() => {
    if (profile && isProfileComplete(profile)) {
      navigate('/dashboard', { replace: true });
    }
  }, [profile, navigate]);

  // Pre-populate fields from authenticated user and profile
  useEffect(() => {
    if (user) {
      const initialEmail = user.email || '';
      setEmail(initialEmail);

      const oauthName =
        user.user_metadata?.full_name ||
        user.user_metadata?.name ||
        user.user_metadata?.user_name ||
        (initialEmail ? initialEmail.split('@')[0] : '');

      setName(profile?.name || oauthName);
      setCollegeName(profile?.college_name || '');
      setCollegeId(profile?.college_id || null);
      setDepartment(profile?.department || profile?.branch || '');
      setUsn(profile?.usn || '');
      setDivision(profile?.division || '');

      // Match year of study
      const rawYear = profile?.year_of_study || '';
      let matchedYear = '';
      if (rawYear) {
        if ((YEAR_OPTIONS as readonly string[]).includes(rawYear)) {
          matchedYear = rawYear;
        } else if (rawYear.includes('1')) {
          matchedYear = '1st Year (Engineering)';
        } else if (rawYear.includes('2')) {
          matchedYear = '2nd Year (Engineering)';
        } else if (rawYear.includes('3')) {
          matchedYear = '3rd Year (Engineering)';
        } else if (rawYear.includes('4')) {
          matchedYear = '4th Year (Engineering)';
        }
      }
      setYearOfStudy(matchedYear);

      // Match semester
      if (matchedYear && profile?.semester) {
        const availableSems = getSemestersForYear(matchedYear);
        const rawSem = profile.semester;
        const normSem = normalizeSemester(rawSem);
        const found = availableSems.find(
          (s) => s.toLowerCase() === rawSem.toLowerCase() || normalizeSemester(s) === normSem
        );
        setSemester(found || '');
      } else {
        setSemester('');
      }

      setAvatarPreview(profile?.avatar_url || user.user_metadata?.avatar_url || user.user_metadata?.picture || null);
    }
  }, [user, profile]);

  const provider = user?.app_metadata?.provider || 'oauth';
  const isEmailUser = provider === 'email';
  const isOAuthUser = !isEmailUser;

  const handleYearChange = (newYear: string) => {
    setYearOfStudy(newYear);
    if (!isSemesterValidForYear(newYear, semester)) {
      setSemester('');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!user) {
      setFeedback({ type: 'error', message: 'Please sign in before uploading a profile photo.' });
      return;
    }

    if (!file.type.startsWith('image/')) {
      setFeedback({ type: 'error', message: 'Only image files are accepted. Please select a JPG, PNG, or WEBP file.' });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const allowedExtensions = ['jpg', 'jpeg', 'png', 'webp'];
    const fileExtension = file.name.split('.').pop()?.toLowerCase() || '';
    if (!allowedExtensions.includes(fileExtension)) {
      setFeedback({ type: 'error', message: 'Unsupported format. Allowed formats: JPG, JPEG, PNG, and WEBP.' });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ type: 'error', message: 'Profile photo file size exceeds 5 MB. Please select a smaller image.' });
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      setUploadingPhoto(true);
      setFeedback(null);
      const publicUrl = await uploadAvatar(user.id, file);
      setAvatarPreview(publicUrl);
      await refreshProfile();
      setFeedback({ type: 'success', message: 'Profile photo updated successfully!' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to upload photo.';
      setFeedback({ type: 'error', message: msg });
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    // Validate Full Name
    if (!name.trim()) {
      setFeedback({ type: 'error', message: 'Full name is required.' });
      return;
    }

    // Validate College Name
    if (!collegeName.trim()) {
      setFeedback({ type: 'error', message: 'Please select or enter your college name.' });
      return;
    }

    // Validate Custom Department if selected
    if (isCustomDepartment && !department.trim()) {
      setFeedback({ type: 'error', message: 'Please enter your department name.' });
      return;
    }

    // Validate Year of Study
    if (!yearOfStudy) {
      setFeedback({ type: 'error', message: 'Please select your Year of Study.' });
      return;
    }

    // Validate Semester
    if (!semester) {
      setFeedback({ type: 'error', message: 'Please select your Semester.' });
      return;
    }

    if (!isSemesterValidForYear(yearOfStudy, semester)) {
      setFeedback({
        type: 'error',
        message: 'The selected semester is not valid for your Year of Study.',
      });
      return;
    }

    // Password validation for OAuth users or if user entered a new password
    const hasExistingPassword = isEmailUser;
    const requiresPassword = isOAuthUser && !hasExistingPassword;
    const hasEnteredPassword = Boolean(password || confirmPassword);

    if (requiresPassword || hasEnteredPassword) {
      if (!password) {
        setFeedback({
          type: 'error',
          message: 'Please create a password for your StudyMate account.',
        });
        return;
      }

      if (password.length < 6) {
        setFeedback({
          type: 'error',
          message: 'Password must be at least 6 characters long.',
        });
        return;
      }

      if (password !== confirmPassword) {
        setFeedback({
          type: 'error',
          message: 'Passwords do not match. Please verify both password fields.',
        });
        return;
      }
    }

    try {
      setSaving(true);
      setFeedback(null);

      // 1. If password is required or was updated, set it via Supabase Auth
      if (requiresPassword || hasEnteredPassword) {
        await updatePassword(password);
      }

      const resolvedCollegeId =
        collegeId ||
        (collegeName.trim() ? findCollegeByName(collegeName.trim())?.id : undefined) ||
        null;

      // 2. Save academic credentials & name to public.profiles
      await updateProfile(user.id, {
        name: name.trim(),
        college_name: collegeName.trim(),
        college_id: resolvedCollegeId,
        year_of_study: yearOfStudy,
        semester,
        department: department.trim(),
        branch: department.trim(),
        usn: usn.trim().toUpperCase(),
        division: division.trim().toUpperCase(),
      });

      // 3. Submit academic request for administrator verification when complete Live Quiz cohort details are supplied
      const cleanDept = department.trim();
      const cleanUsn = usn.trim().toUpperCase();
      const cleanDiv = division.trim().toUpperCase();
      if (resolvedCollegeId && cleanDept && cleanUsn && cleanDiv) {
        await submitStudentAcademicRequest({
          college_id: resolvedCollegeId,
          college_name: collegeName.trim(),
          full_name: name.trim(),
          usn: cleanUsn,
          department: cleanDept,
          year_of_study: yearOfStudy,
          branch: cleanDept,
          division: cleanDiv,
          semester,
        });
      }

      await refreshProfile();

      setFeedback({
        type: 'success',
        message: 'Profile completed successfully! Redirecting to your dashboard...',
      });

      // Navigate to dashboard
      setTimeout(() => {
        navigate('/dashboard', { replace: true });
      }, 500);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to complete profile.';
      setFeedback({ type: 'error', message: msg });
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl lg:max-w-4xl mx-auto py-4 sm:py-8 space-y-6">
      {feedback && (
        <Alert variant={feedback.type} onDismiss={() => setFeedback(null)}>
          {feedback.message}
        </Alert>
      )}

      {/* Main Profile Completion Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-10 shadow-sm space-y-8 transition-colors">
        {/* Header */}
        <div className="text-center space-y-2.5 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 text-xs font-semibold border border-indigo-200 dark:border-indigo-800/60">
            <Sparkles className="w-3.5 h-3.5" />
            <span>One-Time Academic Setup</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Complete Your Student Profile
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-xl mx-auto leading-relaxed">
            Provide your academic cohort and institution details to personalize your StudyMate AI learning workspace.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-8">
          {/* Profile Photo (Optional) */}
          <div className="flex flex-col sm:flex-row items-center gap-5 p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700/60 transition-colors">
            <div className="relative group shrink-0">
              <ProfileAvatar
                name={name || user?.email}
                avatarUrl={avatarPreview}
                size="xl"
                className="w-20 h-20 text-xl border-4 border-white dark:border-slate-800 shadow-md ring-2 ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingPhoto}
                className="absolute inset-0 rounded-full bg-slate-950/70 opacity-0 group-hover:opacity-100 flex flex-col items-center justify-center text-white transition-opacity cursor-pointer text-[10px] font-semibold"
                title="Change Avatar"
              >
                {uploadingPhoto ? (
                  <span className="animate-spin text-sm">⌛</span>
                ) : (
                  <>
                    <Camera className="w-5 h-5 mb-0.5" />
                    <span>Upload</span>
                  </>
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                onChange={handleFileUpload}
                className="hidden"
              />
            </div>

            <div className="text-center sm:text-left space-y-1.5 flex-1 min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Profile Photo (Optional)
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {avatarPreview
                  ? 'Your profile photo is set. You can change it anytime or keep your initials.'
                  : 'Display your student initials or upload a custom photo to personalize your profile.'}
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center sm:justify-start gap-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  isLoading={uploadingPhoto}
                  leftIcon={<Upload className="w-3.5 h-3.5" />}
                  className="border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs"
                >
                  {avatarPreview ? 'Change Photo' : 'Upload Photo'}
                </Button>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Max 5 MB (JPG, PNG, WEBP)
                </span>
              </div>
            </div>
          </div>

          {/* Section 1: Academic Credentials */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
              <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Academic Credentials
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Full Name */}
              <Input
                label="Full Name"
                placeholder="Enter your full name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                leftIcon={<User className="w-4 h-4 text-slate-400" />}
                required
              />

              {/* Email (Read-Only) */}
              <Input
                label="Email"
                placeholder="Enter your email address"
                value={email}
                disabled
                leftIcon={<Mail className="w-4 h-4 text-slate-400" />}
                helperText="Populated from your verified account (read-only)."
              />

              {/* College Name - Searchable Combobox */}
              <div className="md:col-span-2">
                <CollegeSelector
                  label="College Name"
                  required
                  value={collegeName}
                  collegeId={collegeId}
                  onChange={(selectedName, selectedId) => {
                    setCollegeName(selectedName);
                    setCollegeId(selectedId || null);
                  }}
                  helperText="Search engineering colleges by name, abbreviation (BEC, RVCE, NITK), city, or state."
                />
              </div>

              {/* Department */}
              <div>
                <DepartmentSelector
                  label="Department"
                  value={department}
                  isCustomSelected={isCustomDepartment}
                  onChange={(nextDepartment, isCustom) => {
                    setDepartment(nextDepartment);
                    setIsCustomDepartment(isCustom);
                  }}
                  placeholder="Search or select your department"
                  customPlaceholder="Enter your department name"
                  helperText="Search your engineering department or select Other / Custom Department."
                />
              </div>
              <Input
                label="University Seat Number (USN)"
                placeholder="Enter your USN"
                value={usn}
                onChange={(e) => setUsn(e.target.value.toUpperCase())}
                leftIcon={<Hash className="w-4 h-4 text-slate-400" />}
                helperText="Your official university roll or seat number."
              />

              {/* Division */}
              <div className="md:col-span-2">
                <label
                  htmlFor="complete-profile-division"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Division / Section
                </label>
                <select
                  id="complete-profile-division"
                  value={division}
                  onChange={(e) => setDivision(e.target.value.toUpperCase())}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm py-2.5 px-3 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20 transition-colors"
                >
                  <option value="">Select your division</option>
                  <option value="A">Division A</option>
                  <option value="B">Division B</option>
                  <option value="C">Division C</option>
                  <option value="D">Division D</option>
                </select>
              </div>

              {/* Year of Study */}
              <div>
                <label
                  htmlFor="complete-profile-year"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Year of Study <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <GraduationCap className="w-4 h-4" />
                  </div>
                  <select
                    id="complete-profile-year"
                    value={yearOfStudy}
                    onChange={(e) => handleYearChange(e.target.value)}
                    required
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm py-2.5 pl-10 pr-3 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20 transition-colors"
                  >
                    <option value="" disabled className="bg-white dark:bg-slate-900 text-slate-400">
                      Select your year
                    </option>
                    {YEAR_OPTIONS.map((yr) => (
                      <option key={yr} value={yr} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Semester (Dynamically depends on Year of Study) */}
              <div>
                <label
                  htmlFor="complete-profile-semester"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Semester <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Layers className="w-4 h-4" />
                  </div>
                  <select
                    id="complete-profile-semester"
                    value={semester}
                    onChange={(e) => setSemester(e.target.value)}
                    disabled={!yearOfStudy}
                    required
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 text-sm py-2.5 pl-10 pr-3 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    <option value="" disabled className="bg-white dark:bg-slate-900 text-slate-400">
                      {yearOfStudy ? 'Select your semester' : 'Select your year first'}
                    </option>
                    {getSemestersForYear(yearOfStudy).map((sem) => (
                      <option key={sem} value={sem} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                        {sem}
                      </option>
                    ))}
                  </select>
                </div>
                {!yearOfStudy && (
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Please select Year of Study first.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Section 2: Create a StudyMate Password */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
              <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Create a StudyMate Password
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {isEmailUser
                ? 'You already set a password during registration. You may enter a new password below, or leave blank to keep your current password.'
                : 'Set a password for your StudyMate account so you can also sign in directly using your email address anytime.'}
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Password */}
              <div>
                <label
                  htmlFor="complete-profile-password"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Password {isOAuthUser && <span className="text-rose-500">*</span>}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="complete-profile-password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter your password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required={isOAuthUser}
                    minLength={6}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20 transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Confirm Password */}
              <div>
                <label
                  htmlFor="complete-profile-confirm-password"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Confirm Password {isOAuthUser && <span className="text-rose-500">*</span>}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="complete-profile-confirm-password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required={isOAuthUser}
                    minLength={6}
                    className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20 transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Submit Action */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <Button
              type="submit"
              size="lg"
              isLoading={saving}
              leftIcon={<CheckCircle2 className="w-5 h-5" />}
              className="w-full bg-gradient-to-r from-indigo-600 via-indigo-500 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-semibold py-3.5 px-6 rounded-xl shadow-lg shadow-indigo-600/25 transition-all text-sm cursor-pointer justify-center border-none"
            >
              {saving ? 'Saving Profile...' : 'Save & Continue to Dashboard'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
