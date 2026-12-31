import React, { useState, useRef, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, Lock, User, Eye, EyeOff, UserPlus, GraduationCap, ShieldCheck, Building, MapPin, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { signInWithGoogle, signInWithGithub, signUpWithEmail } from '../services/auth/authService';
import { beginAdminAccountRegistration, completeAdminAccountRegistration } from '../services/auth/adminAuthService';
import { checkAdminIdAvailability, saveAdminLocalMapping } from '../services/liveQuizArena/liveQuizArenaService';
import { normalizeAdminId } from '../../supabase/functions/_shared/liveQuizArenaContract';
import { Button } from '../components/ui/Button';
import { searchColleges } from '../services/college/collegeService';
import type { EngineeringCollege } from '../types/college';
import { Alert } from '../components/ui/Alert';
import { BackButton } from '../components/BackButton';
import { DepartmentSelector } from '../components/DepartmentSelector';

export const AdminSignupPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();

  // Exactly six form fields
  const [fullName, setFullName] = useState('');
  const [adminId, setAdminId] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [department, setDepartment] = useState('');
  const [isCustomDepartment, setIsCustomDepartment] = useState(false);
  const [email, setEmail] = useState('');
  const [provider, setProvider] = useState(() => {
    const requested = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get('provider');
    return requested === 'google' || requested === 'github' ? requested : 'email';
  });
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // UI state
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // College autocomplete suggestions
  const [collegeSuggestions, setCollegeSuggestions] = useState<EngineeringCollege[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const collegeWrapperRef = useRef<HTMLDivElement>(null);
  const signupInProgressRef = useRef(false);

  // Preserve internal college invitation code if passed in URL query
  const searchStr = typeof window !== 'undefined' ? window.location.search : '';
  const queryInvite =
    new URLSearchParams(searchStr).get('invitation') ||
    new URLSearchParams(searchStr).get('code') ||
    new URLSearchParams(searchStr).get('invitation_code') ||
    '';

  useEffect(() => {
    if (user && !signupInProgressRef.current) {
      if ((sessionStorage.getItem('admin_oauth_intent') && user.email && sessionStorage.getItem('pending_admin_email')?.trim().toLowerCase() === user.email.toLowerCase())) {
        navigate('/auth/callback?admin=true', { replace: true });
      } else if (user.app_metadata?.account_role === 'admin') {
        navigate('/live-quiz-arena/admin', { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    }
  }, [user, navigate]);

  // Click outside listener to dismiss college suggestions dropdown
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (collegeWrapperRef.current && !collegeWrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const handleCollegeNameChange = async (value: string) => {
    setCollegeName(value);
    const trimmed = value.trim();
    if (trimmed.length >= 2) {
      try {
        const results = await searchColleges({ query: trimmed, limit: 6 });
        setCollegeSuggestions(results);
        setShowSuggestions(true);
      } catch {
        setCollegeSuggestions([]);
      }
    } else {
      setCollegeSuggestions([]);
      setShowSuggestions(false);
    }

    setCollegeId(null);
  };

  const handleSelectSuggestion = (col: EngineeringCollege) => {
    setCollegeName(col.name);
    setCollegeId(col.id);
    setShowSuggestions(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Validate 1: Full Name
    if (!fullName.trim()) {
      setError('Please enter your full name.');
      return;
    }

    // Validate 2: Admin ID
    if (!adminId.trim()) {
      setError('Please enter your Admin ID.');
      return;
    }
    const adminIdRegex = /^[a-zA-Z0-9_-]{3,30}$/;
    if (!adminIdRegex.test(adminId.trim())) {
      setError('Admin ID must be 3-30 characters and contain only letters, numbers, hyphens, or underscores.');
      return;
    }

    // Validate 3: College Name
    if (!collegeName.trim()) {
      setError('Please select your registered college from the directory.');
      return;
    }
    if (!collegeId) {
      setError('Select a registered college from the suggestions so its location can be verified.');
      return;
    }

    // Validate 4: Department
    const resolvedDepartment = department.trim();
    if (!resolvedDepartment) {
      setError(
        isCustomDepartment
          ? 'Please enter your department name.'
          : 'Please search and select your department.'
      );
      return;
    }

    // Validate 5: Email
    if (!email.trim()) {
      setError('Please enter your email address.');
      return;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      setError('Please enter a valid email address.');
      return;
    }

    // Validate 5: Password
    if (provider === "email" && password.length < 6) {
      setError('Password must contain at least 6 characters.');
      return;
    }

    // Validate 6: Confirm Password
    if (provider === "email" && password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter.');
      return;
    }

    try {
      signupInProgressRef.current = true;
      setLoading(true);

      const normalizedAdminId = normalizeAdminId(adminId);

      // Validate Admin ID uniqueness
      const isAvailable = await checkAdminIdAvailability(normalizedAdminId);
      if (!isAvailable) {
        setError(`Admin ID "${normalizedAdminId}" is already in use. Please choose a different Admin ID.`);
        setLoading(false);
        return;
      }

      const resolvedCollegeId = collegeId;
      const resolvedCollegeName = collegeName.trim();

      saveAdminLocalMapping({
        adminId: normalizedAdminId,
        email: email.trim(),
        fullName: fullName.trim(),
        collegeName: resolvedCollegeName,
        collegeId: resolvedCollegeId || undefined,
      });

      try {
        sessionStorage.setItem('pending_admin_email', email.trim());
        sessionStorage.setItem('pending_admin_id', normalizedAdminId);
        sessionStorage.setItem('pending_admin_name', fullName.trim());
        sessionStorage.setItem('pending_admin_department', resolvedDepartment);
        sessionStorage.setItem('pending_admin_college_name', resolvedCollegeName);
        sessionStorage.setItem('study_mate_admin_college_name', resolvedCollegeName);
        if (resolvedCollegeId) {
          sessionStorage.setItem('pending_admin_college_id', resolvedCollegeId);
          sessionStorage.setItem('study_mate_admin_college_id', resolvedCollegeId);
        }
        if (queryInvite.trim()) {
          sessionStorage.setItem('pending_admin_invitation', queryInvite.trim());
        }
      } catch {
        // ignore sessionStorage errors
      }

      const { registration_token: adminRegistrationToken } = await beginAdminAccountRegistration({
        email: email.trim(), admin_id: normalizedAdminId, full_name: fullName.trim(),
        department: resolvedDepartment, college_id: resolvedCollegeId || undefined,
        college_name: resolvedCollegeName, invitation_code: queryInvite.trim() || undefined,
      });

      if (provider !== 'email') {
        sessionStorage.setItem('admin_oauth_intent', adminRegistrationToken);
        await (provider === 'google' ? signInWithGoogle : signInWithGithub)('/live-quiz-arena/admin');
        return;
      }
      sessionStorage.removeItem('admin_oauth_intent');
      const { user: registeredUser, session: registeredSession, requiresVerification } =
        await signUpWithEmail({
          email: email.trim(),
          password,
          fullName: fullName.trim(),
          portal: 'admin',
          invitationCode: queryInvite.trim() || undefined,
          adminId: normalizedAdminId,
          collegeId: resolvedCollegeId || undefined,
          collegeName: resolvedCollegeName,
          department: resolvedDepartment,
          adminRegistrationToken,
        });

      if (requiresVerification || !registeredSession || !registeredUser?.email_confirmed_at) {
        navigate(`/auth/verify-email?email=${encodeURIComponent(email.trim())}&admin=true`);
        return;
      }

      // If email was already confirmed in this session
      await completeAdminAccountRegistration();
      navigate('/admin/secret-key-setup', { replace: true });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Admin signup failed. Please try again.';
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-md mx-auto py-8 sm:py-12">
      <div className="mb-4 flex items-center justify-start">
        <BackButton fallback="/" ariaLabel="Back to home" label="Back" onClick={() => navigate('/', { replace: true })} />
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-8 shadow-sm">
        {/* Header */}
        <div className="text-center space-y-2 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-indigo-600 mx-auto flex items-center justify-center text-white shadow-md shadow-indigo-600/20">
            <GraduationCap className="w-6 h-6" />
          </div>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">Admin Portal Signup</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Create an administrator account for your college or institution.
          </p>
        </div>

        {error && (
          <div className="mb-4">
            <Alert variant="error" onDismiss={() => setError(null)}>
              {error}
            </Alert>
          </div>
        )}

        {/* Form - exactly six fields */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Field 1: Full Name */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Full Name <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <User className="w-4 h-4" />
              </div>
              <input
                type="text"
                placeholder="Enter your full name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                autoComplete="name"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          {/* Field 2: Admin ID */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Admin ID <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <input
                type="text"
                placeholder="Enter your Admin ID"
                value={adminId}
                onChange={(e) => setAdminId(e.target.value)}
                required
                autoComplete="username"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          {/* Field 3: College Name */}
          <div ref={collegeWrapperRef} className="relative">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              College Name <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Building className="w-4 h-4" />
              </div>
              <input
                type="text"
                placeholder="Search or select your college"
                value={collegeName}
                onChange={(e) => void handleCollegeNameChange(e.target.value)}
                onFocus={() => {
                  if (collegeSuggestions.length > 0) setShowSuggestions(true);
                }}
                required
                autoComplete="organization"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
              {collegeName && (
                <button
                  type="button"
                  onClick={() => {
                    setCollegeName('');
                    setCollegeId(null);
                    setCollegeSuggestions([]);
                    setShowSuggestions(false);
                  }}
                  className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Clear college name"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            {/* Interactive Suggestions Dropdown */}
            {showSuggestions && collegeSuggestions.length > 0 && (
              <div
                className="absolute z-50 left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden max-h-56 overflow-y-auto"
                onMouseDown={(e) => e.preventDefault()}
              >
                <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-100 dark:border-slate-800 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                  Select your registered college
                </div>
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {collegeSuggestions.map((col) => (
                    <li
                      key={col.id}
                      onClick={() => handleSelectSuggestion(col)}
                      className="p-2.5 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 line-clamp-1">
                          {col.name}
                        </span>
                        {col.abbreviations && col.abbreviations[0] && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-300 shrink-0">
                            {col.abbreviations[0]}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>{col.city}, {col.state}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Choose your college for quiz organization.
            </p>
          </div>

          {/* Field 4: Department */}
          <DepartmentSelector
            label="Department"
            required
            value={department}
            isCustomSelected={isCustomDepartment}
            onChange={(nextDepartment, isCustom) => {
              setDepartment(nextDepartment);
              setIsCustomDepartment(isCustom);
            }}
            placeholder="Search or select your department"
            customPlaceholder="Enter your department name"
            helperText="Type a keyword (e.g., comp, elec) to search full department names, or choose Other / Custom Department."
          />

          {/* Field 5: Email */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Email <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Mail className="w-4 h-4" />
              </div>
              <input
                type="email"
                placeholder="Enter your email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              A verification link will be sent to this email address.
            </p>
          </div>

          <label className="block text-sm">Sign up with the email entered above
            <select className="block rounded border p-2 w-full bg-transparent" value={provider} onChange={e=>setProvider(e.target.value)}>
              <option value="email">Email and password</option>
              <option value="google">Google</option>
              <option value="github">GitHub</option>
            </select>
          </label>
          {provider === 'email' && <>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Password <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showPassword ? 'text' : 'password'}
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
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

          {/* Field 7: Confirm Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Confirm Password <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                <Lock className="w-4 h-4" />
              </div>
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                autoComplete="new-password"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder-slate-400 text-sm py-2.5 pl-10 pr-10 focus:outline-none focus:ring-2 focus:border-indigo-500 focus:ring-indigo-500/20"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          </>}
          <Button
            type="submit"
            variant="primary"
            className="w-full mt-2"
            size="lg"
            isLoading={loading}
            leftIcon={<UserPlus className="w-4 h-4" />}
          >
            {loading ? 'Creating admin account...' : provider === 'google' ? 'Continue with Google' : provider === 'github' ? 'Continue with GitHub' : 'Create Admin Account'}
          </Button>
        </form>

        {/* Footer */}
        <div className="mt-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Already have an account?{' '}
          <Link
            to="/admin/login"
            className="font-semibold text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
          >
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
};
