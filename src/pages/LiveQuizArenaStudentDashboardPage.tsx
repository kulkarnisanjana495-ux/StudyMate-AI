import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FileQuestion,
  Grid,
  HelpCircle,
  KeyRound,
  Keyboard,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { CollegeSelector } from '../components/CollegeSelector';
import { DepartmentSelector } from '../components/DepartmentSelector';
import { findDepartmentCatalogMatch } from '../constants/departments';
import { LiveQuizQrScannerModal } from '../components/liveQuizArena/LiveQuizQrScannerModal';
import { findCollegeByName } from '../services/college/collegeService';
import {
  YEAR_OPTIONS,
  getSemestersForYear,
  isSemesterValidForYear,
  normalizeSemester,
} from '../constants/academic';
import {
  getStudentAcademicRequest,
  joinAvailableLiveQuiz,
  joinLiveQuiz,
  listAvailableLiveQuizzes,
  submitStudentAcademicRequest,
  getLiveQuizStudentResults,
  studentReopenAttempt,
  type LiveQuizAvailableItem,
  type LiveQuizStudentAcademicRequest,
  type LiveQuizStudentResultListItem,
  subscribeToLiveQuizzes,
} from '../services/liveQuizArena/liveQuizArenaService';
import { supabase } from '../lib/supabase';

function audienceText(values: string[]): string {
  return values.length ? values.join(', ') : 'Any';
}

function formatDateTimeRange(startIso: string, endIso: string): string {
  try {
    const start = new Date(startIso);
    const end = new Date(endIso);
    const isSameDay = start.toDateString() === end.toDateString();

    const startStr =
      start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
      ', ' +
      start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    const endStr = isSameDay
      ? end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
      : end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
        ', ' +
        end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    return `${startStr} – ${endStr}`;
  } catch {
    return `${startIso} – ${endIso}`;
  }
}

export const LiveQuizArenaStudentDashboardPage: React.FC = () => {
  const { user, profile, refreshProfile } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [quizzes, setQuizzes] = useState<LiveQuizAvailableItem[]>([]);
  const [studentResults, setStudentResults] = useState<LiveQuizStudentResultListItem[]>([]);
  const [profileReady, setProfileReady] = useState(false);
  const [academicVerified, setAcademicVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [joiningQuizId, setJoiningQuizId] = useState('');
  const [joinCode, setJoinCode] = useState(searchParams.get('code') || '');
  const [usn, setUsn] = useState('');
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [requestSuccess, setRequestSuccess] = useState('');
  const [academicRequest, setAcademicRequest] = useState<LiveQuizStudentAcademicRequest | null>(null);
  const [colleges, setColleges] = useState<Array<{ id: string; name: string; aishe_code?: string; code?: string }>>([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [submittingRequest, setSubmittingRequest] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [reopenableQuiz, setReopenableQuiz] = useState<LiveQuizStudentResultListItem | null>(null);
  const [showResumeModal, setShowResumeModal] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState('');

  // Code entry modal state when joining from quiz cards
  const [modalQuiz, setModalQuiz] = useState<LiveQuizAvailableItem | null>(null);
  const [modalCode, setModalCode] = useState('');
  const [modalCodeError, setModalCodeError] = useState('');
  const [modalJoining, setModalJoining] = useState(false);

  // Expand / Filter / Search State for Explore More section
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeFilter, setActiveFilter] = useState<'all' | 'live' | 'upcoming' | 'completed' | 'expired'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Modal form states
  const [formName, setFormName] = useState('');
  const [formCollegeName, setFormCollegeName] = useState('');
  const [formCollegeId, setFormCollegeId] = useState<string | null>(null);
  const [hostId, setHostId] = useState('');
  const [formUsn, setFormUsn] = useState('');
  const [formDepartment, setFormDepartment] = useState('');
  const [isCustomDepartment, setIsCustomDepartment] = useState(false);
  const [formYear, setFormYear] = useState('');
  const [formSemester, setFormSemester] = useState('');
  const [formDivision, setFormDivision] = useState('');

  // Check if profile already contains a registered division
  const existingDivision = (profile?.division && profile.division.trim().length > 0) ? profile.division.trim().toUpperCase() : null;

  // Resolve registered college ID
  const resolvedCollegeId =
    academicRequest?.college_id ||
    profile?.college_id ||
    (profile?.college_name ? (colleges.find((c) => c.name.toLowerCase() === profile.college_name?.toLowerCase())?.id || findCollegeByName(profile.college_name)?.id) : null) ||
    '';

  // Registered display values from authenticated profile
  const registeredCollegeName =
    profile?.college_name ||
    colleges.find((c) => c.id === resolvedCollegeId)?.name ||
    (resolvedCollegeId ? findCollegeByName(resolvedCollegeId)?.name : null) ||
    resolvedCollegeId ||
    '';

  const registeredDepartment = profile?.department || profile?.branch || academicRequest?.department || academicRequest?.branch || '';
  const registeredYear = profile?.year_of_study || academicRequest?.year_of_study || '';
  const registeredSemester = profile?.semester || academicRequest?.semester || '';

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [academicData, result, studentResultsData] = await Promise.all([
        getStudentAcademicRequest().catch(() => ({ request: null, colleges: [] })),
        listAvailableLiveQuizzes(),
        getLiveQuizStudentResults().catch(() => ({ results: [] })),
      ]);
      setAcademicRequest(academicData.request);
      setColleges(academicData.colleges);
      setProfileReady(result.profile_ready);
      setAcademicVerified(
        academicData.request
          ? academicData.request.status === 'approved'
          : (result.academic_verified === true || profile?.academic_verified === true)
      );
      setQuizzes(result.quizzes);
      setStudentResults(studentResultsData.results || []);
      const reopenable = studentResultsData.results.find((item) => item.reopen_available && item.attempt_id);
      setReopenableQuiz(reopenable || null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Available quizzes could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [profile]);

  const handleResumeQuiz = async () => {
    if (!reopenableQuiz?.attempt_id) return;
    setResuming(true);
    setResumeError('');
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch((fsErr) => {
          console.warn('Fullscreen request blocked or failed:', fsErr);
        });
      }
      await studentReopenAttempt(reopenableQuiz.attempt_id);
      navigate(`/live-quiz-arena/quizzes/${reopenableQuiz.quiz.id}/attempt`, { replace: true });
    } catch (err) {
      setResumeError(err instanceof Error ? err.message : 'Failed to resume quiz.');
      setResuming(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Realtime subscription to live_quizzes updates so status transitions are reflected immediately
  useEffect(() => {
    let active = true;
    const channel = subscribeToLiveQuizzes(() => {
      if (active) void refresh();
    });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [refresh]);

  // Precise scheduled auto-start timer for upcoming hosted quizzes
  useEffect(() => {
    if (!quizzes.length) return;
    const timeouts: number[] = [];
    const now = Date.now();
    for (const quiz of quizzes) {
      if (quiz.status === 'hosted' && quiz.scheduled_start_at) {
        const startMs = Date.parse(quiz.scheduled_start_at);
        if (startMs > now) {
          const timeout = window.setTimeout(() => {
            void refresh();
          }, (startMs - now) + 150);
          timeouts.push(timeout);
        }
      }
    }
    return () => {
      timeouts.forEach((t) => window.clearTimeout(t));
    };
  }, [quizzes, refresh]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void Promise.all([
        listAvailableLiveQuizzes().catch(() => null),
        getLiveQuizStudentResults().catch(() => null),
      ]).then(([resQuizzes, resResults]) => {
        if (resQuizzes) {
          setProfileReady(resQuizzes.profile_ready);
          setAcademicVerified(
            academicRequest
              ? academicRequest.status === 'approved'
              : (resQuizzes.academic_verified === true || profile?.academic_verified === true)
          );
          setQuizzes(resQuizzes.quizzes);
        }
        if (resResults?.results) {
          setStudentResults(resResults.results);
          const reopenable = resResults.results.find((item) => item.reopen_available && item.attempt_id);
          setReopenableQuiz(reopenable || null);
        }
      });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const code = searchParams.get('code');
    if (code) setJoinCode(code);
  }, [searchParams]);

  useEffect(() => {
    if (!usn) {
      if (profile?.usn) {
        setUsn(profile.usn);
      } else if (academicRequest?.usn) {
        setUsn(academicRequest.usn);
      }
    }
  }, [profile?.usn, academicRequest?.usn, usn]);

  // Populate modal state when opened
  useEffect(() => {
    if (isModalOpen) {
      setModalError('');

      const initialName =
        profile?.name ||
        academicRequest?.full_name ||
        user?.user_metadata?.full_name ||
        user?.user_metadata?.name ||
        '';
      setFormName(initialName);
      setFormCollegeId(resolvedCollegeId || null);
      setFormCollegeName(registeredCollegeName);

      const initialUsn = academicRequest?.usn || profile?.usn || '';
      setFormUsn(initialUsn);

      const initialDept = academicRequest?.department || profile?.department || profile?.branch || '';
      const matchedCatalog = findDepartmentCatalogMatch(initialDept);
      setFormDepartment(matchedCatalog ? matchedCatalog.name : initialDept);
      setIsCustomDepartment(Boolean(initialDept.trim() && !matchedCatalog));

      const rawYear = profile?.year_of_study || academicRequest?.year_of_study || '';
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
      setFormYear(matchedYear);

      const rawSem = profile?.semester || academicRequest?.semester || '';
      if (matchedYear && rawSem) {
        const validSems = getSemestersForYear(matchedYear);
        const normSem = normalizeSemester(rawSem);
        const foundSem = validSems.find(
          (s) => s.toLowerCase() === rawSem.toLowerCase() || normalizeSemester(s) === normSem
        );
        setFormSemester(foundSem || '');
      } else {
        setFormSemester('');
      }

      setFormDivision(existingDivision || academicRequest?.division || '');
    }
  }, [isModalOpen, academicRequest, profile, user, existingDivision, resolvedCollegeId, registeredCollegeName]);

  const join = async (target: { quizId?: string; code?: string }) => {
    setError('');
    setJoiningQuizId(target.quizId || 'code');
    try {
      const cleanCode = (target.code || joinCode).trim().toUpperCase();
      if (!cleanCode) {
        throw new Error('Please enter a valid Live Quiz Code.');
      }
      const effectiveUsn = usn.trim() || profile?.usn?.trim() || academicRequest?.usn?.trim() || '';
      const result = await joinLiveQuiz(cleanCode, effectiveUsn);
      navigate(`/live-quiz-arena/quizzes/${result.quiz_id}/waiting-room`);
    } catch (joinError) {
      setError(joinError instanceof Error ? joinError.message : 'The quiz could not be joined.');
    } finally {
      setJoiningQuizId('');
    }
  };

  const handleModalCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalCodeError('');
    const cleanCode = modalCode.trim().toUpperCase();
    if (!cleanCode) {
      setModalCodeError('Please enter a valid Live Quiz Code.');
      return;
    }
    setModalJoining(true);
    try {
      const effectiveUsn = usn.trim() || profile?.usn?.trim() || academicRequest?.usn?.trim() || '';
      const result = await joinLiveQuiz(cleanCode, effectiveUsn);
      setModalQuiz(null);
      setModalCode('');
      navigate(`/live-quiz-arena/quizzes/${result.quiz_id}/waiting-room`);
    } catch (joinError) {
      setModalCodeError(joinError instanceof Error ? joinError.message : 'The quiz could not be joined.');
    } finally {
      setModalJoining(false);
    }
  };

  const handleAcademicSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRequest) return;
    setModalError('');

    const cleanName = formName.trim();
    if (!cleanName) {
      setModalError('Please enter your full name.');
      return;
    }

    const effectiveCollegeId =
      (academicVerified ? resolvedCollegeId : '') ||
      formCollegeId ||
      resolvedCollegeId ||
      (formCollegeName.trim() ? findCollegeByName(formCollegeName.trim())?.id : '') ||
      '';

    if (!effectiveCollegeId) {
      setModalError('Please select your profile college before submitting.');
      return;
    }

    const cleanUsn = formUsn.trim().toUpperCase();
    if (!cleanUsn || cleanUsn.length < 3 || !/^[A-Za-z0-9][A-Za-z0-9\-\/ ]{1,30}[A-Za-z0-9]$/.test(cleanUsn)) {
      setModalError('Please enter a valid USN (at least 3 alphanumeric characters).');
      return;
    }

    const cleanDepartment = formDepartment.trim();
    if (!cleanDepartment) {
      setModalError(
        isCustomDepartment
          ? 'Please enter your department name.'
          : 'Please search and select your department.'
      );
      return;
    }

    const finalDepartment = cleanDepartment;
    const finalBranch = cleanDepartment;

    if (!formYear) {
      setModalError('Please select your Year of Study.');
      return;
    }

    if (!formSemester) {
      setModalError('Please select your Semester.');
      return;
    }

    if (!isSemesterValidForYear(formYear, formSemester)) {
      setModalError('Selected semester does not match the selected Year of Study.');
      return;
    }

    const finalDivision = (academicVerified && existingDivision)
      ? existingDivision
      : formDivision.trim().toUpperCase();
    if (!finalDivision) {
      setModalError('Please enter your division or section (e.g. A, B).');
      return;
    }

    setSubmittingRequest(true);
    setError('');
    setRequestSuccess('');
    try {
      const res = await submitStudentAcademicRequest({
        host_admin_id: hostId.trim(),
        college_id: effectiveCollegeId,
        college_name: (formCollegeName || registeredCollegeName || '').trim() || undefined,
        full_name: cleanName,
        usn: cleanUsn,
        department: finalDepartment,
        branch: finalBranch,
        year_of_study: formYear,
        division: finalDivision,
        semester: formSemester,
      });
      setAcademicRequest(res);
      setUsn(cleanUsn);
      setIsModalOpen(false);
      await Promise.all([refreshProfile(), refresh()]);
      setRequestSuccess('Academic details saved and submitted for quiz host enrollment.');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Your academic details could not be saved. Please try again.');
    } finally {
      setSubmittingRequest(false);
    }
  };

  // Set of quizzes where student has submitted/completed an attempt
  const completedQuizIds = useMemo(() => {
    return new Set(
      studentResults
        .filter((item) => item.result !== null || item.attempt_id !== null)
        .map((item) => item.quiz.id)
    );
  }, [studentResults]);

  // Dynamic statistics calculated directly from live Supabase data
  const stats = useMemo(() => {
    const now = Date.now();
    let live = 0;
    let upcoming = 0;
    let completedInList = 0;
    const quizIds = new Set<string>();
    const activeLiveQuizzes: LiveQuizAvailableItem[] = [];

    for (const q of quizzes) {
      quizIds.add(q.id);
      const start = Date.parse(q.scheduled_start_at);
      const end = Date.parse(q.scheduled_end_at);
      const isCompleted = completedQuizIds.has(q.id);

      if (isCompleted) {
        completedInList += 1;
      } else if (q.status !== 'cancelled' && q.status !== 'archived') {
        if (q.status === 'live' || (now >= start && now <= end)) {
          live += 1;
          activeLiveQuizzes.push(q);
        } else if (q.status === 'hosted' && now < start) {
          upcoming += 1;
        }
      }
    }

    let missingCompleted = 0;
    for (const completedId of completedQuizIds) {
      if (!quizIds.has(completedId)) {
        missingCompleted += 1;
      }
    }

    return { live, upcoming, completed: completedInList, missingCompleted, activeLiveQuizzes };
  }, [quizzes, completedQuizIds]);

  // Authoritative Featured Quizzes Selection:
  // 1. Live quiz ALWAYS appears first.
  // 2. Second card is next upcoming quiz (or most relevant available).
  // 3. Both cards never duplicated in expanded section.
  const { featuredQuizzes, moreQuizzes } = useMemo(() => {
    const now = Date.now();
    const liveList: LiveQuizAvailableItem[] = [];
    const upcomingList: LiveQuizAvailableItem[] = [];
    const otherList: LiveQuizAvailableItem[] = [];

    for (const q of quizzes) {
      const start = Date.parse(q.scheduled_start_at);
      const end = Date.parse(q.scheduled_end_at);
      const isCompleted = completedQuizIds.has(q.id);

      if (!isCompleted && (q.status === 'live' || (now >= start && now <= end))) {
        liveList.push(q);
      } else if (!isCompleted && q.status === 'hosted' && now < start) {
        upcomingList.push(q);
      } else {
        otherList.push(q);
      }
    }

    upcomingList.sort((a, b) => Date.parse(a.scheduled_start_at) - Date.parse(b.scheduled_start_at));

    let firstCard: LiveQuizAvailableItem | null = null;
    if (liveList.length > 0) {
      firstCard = liveList[0];
    } else if (upcomingList.length > 0) {
      firstCard = upcomingList[0];
    } else if (quizzes.length > 0) {
      firstCard = quizzes[0];
    }

    let secondCard: LiveQuizAvailableItem | null = null;
    if (firstCard) {
      const firstIsLive = liveList.some((q) => q.id === firstCard!.id);
      if (firstIsLive) {
        if (upcomingList.length > 0) {
          secondCard = upcomingList[0];
        } else if (liveList.length > 1) {
          secondCard = liveList[1];
        } else {
          secondCard = otherList.find((q) => q.id !== firstCard!.id) || null;
        }
      } else {
        const remainingUpcoming = upcomingList.filter((q) => q.id !== firstCard!.id);
        if (remainingUpcoming.length > 0) {
          secondCard = remainingUpcoming[0];
        } else {
          secondCard = quizzes.find((q) => q.id !== firstCard!.id) || null;
        }
      }
    }

    const featured = [firstCard, secondCard].filter((q): q is LiveQuizAvailableItem => Boolean(q));
    const featuredSet = new Set(featured.map((q) => q.id));

    // Exclude featured quizzes from the expanded list to guarantee no duplicates
    const remaining = quizzes.filter((q) => !featuredSet.has(q.id));

    return { featuredQuizzes: featured, moreQuizzes: remaining };
  }, [quizzes, completedQuizIds]);

  // Filtered list of remaining quizzes in "Explore More"
  const filteredMoreQuizzes = useMemo(() => {
    const now = Date.now();
    const qClean = searchQuery.trim().toLowerCase();

    return moreQuizzes.filter((quiz) => {
      if (qClean) {
        const matchTitle = quiz.title.toLowerCase().includes(qClean);
        const matchSubject = quiz.subject.toLowerCase().includes(qClean);
        const matchDesc = quiz.description?.toLowerCase().includes(qClean);
        if (!matchTitle && !matchSubject && !matchDesc) return false;
      }

      if (activeFilter === 'all') return true;

      const start = Date.parse(quiz.scheduled_start_at);
      const end = Date.parse(quiz.scheduled_end_at);
      const isCompleted = completedQuizIds.has(quiz.id);

      if (activeFilter === 'completed') {
        return isCompleted;
      }
      if (activeFilter === 'live') {
        return !isCompleted && (quiz.status === 'live' || (now >= start && now <= end));
      }
      if (activeFilter === 'upcoming') {
        return !isCompleted && quiz.status === 'hosted' && now < start;
      }
      if (activeFilter === 'expired') {
        return now > end || quiz.status === 'completed';
      }

      return true;
    });
  }, [moreQuizzes, searchQuery, activeFilter, completedQuizIds]);

  // Modern Card Renderer
  const renderQuizCard = (quiz: LiveQuizAvailableItem, isFeatured: boolean) => {
    const now = Date.now();
    const start = Date.parse(quiz.scheduled_start_at);
    const end = Date.parse(quiz.scheduled_end_at);
    const isCompleted = completedQuizIds.has(quiz.id);
    const isLive = !isCompleted && (quiz.status === 'live' || (now >= start && now <= end));
    const isExpired = now > end || quiz.status === 'completed';
    const isUpcoming = !isCompleted && quiz.status === 'hosted' && now < start;
    const isReopenable = reopenableQuiz?.quiz.id === quiz.id;

    let badgeLabel = 'Upcoming';
    let badgeStyle = 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';

    if (isCompleted) {
      badgeLabel = 'Completed';
      badgeStyle = 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
    } else if (isLive) {
      badgeLabel = 'Live Now';
      badgeStyle = 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900/60 ring-1 ring-rose-500/20';
    } else if (isExpired) {
      badgeLabel = 'Expired';
      badgeStyle = 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';
    } else if (isUpcoming) {
      badgeLabel = 'Upcoming';
      badgeStyle = 'bg-indigo-50 text-indigo-700 border-indigo-200/80 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800';
    }

    return (
      <article
        key={quiz.id}
        className={`relative flex flex-col justify-between rounded-2xl border p-4 sm:p-5 transition-all duration-200 ${
          isLive
            ? 'border-rose-300/80 bg-white shadow-sm ring-1 ring-rose-500/20 dark:border-rose-900/60 dark:bg-slate-900'
            : isFeatured
            ? 'border-indigo-200/70 bg-white shadow-xs dark:border-indigo-950/50 dark:bg-slate-900'
            : 'border-slate-200 bg-white shadow-xs hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
        }`}
      >
        <div>
          {/* Top Badges */}
          <div className="flex items-start justify-between gap-2.5">
            <span
              className="inline-flex items-center rounded-lg bg-slate-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-700 dark:bg-slate-800 dark:text-slate-300 truncate max-w-[170px]"
              title={quiz.subject}
            >
              {quiz.subject}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide border shrink-0 ${badgeStyle}`}>
              {isLive && (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
                </span>
              )}
              {badgeLabel}
            </span>
          </div>

          {/* Title & Description */}
          <h3 className="mt-2.5 text-base font-bold leading-snug text-slate-900 dark:text-white line-clamp-1" title={quiz.title}>
            {quiz.title}
          </h3>
          {quiz.description && (
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-1" title={quiz.description}>
              {quiz.description}
            </p>
          )}

          {/* Metadata Grid */}
          <div className="mt-3.5 grid grid-cols-2 gap-2 rounded-xl bg-slate-50/80 p-2.5 text-xs dark:bg-slate-800/40">
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="font-medium text-[11px]">{quiz.attempt_duration_minutes} mins</span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <FileQuestion className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="font-medium text-[11px]">{quiz.question_count} Questions</span>
            </div>
            <div className="col-span-2 flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <Users className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="truncate font-medium text-[11px]" title={`${audienceText(quiz.audience.departments)} · ${audienceText(quiz.audience.years)}`}>
                {audienceText(quiz.audience.departments)} · {audienceText(quiz.audience.years)}
                {quiz.audience.divisions.length > 0 ? ` · Div ${audienceText(quiz.audience.divisions)}` : ''}
              </span>
            </div>
            <div className="col-span-2 flex items-center gap-1.5 text-slate-500 dark:text-slate-400 border-t border-slate-200/50 dark:border-slate-700/50 pt-1.5 mt-0.5">
              <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="truncate text-[11px]">
                {formatDateTimeRange(quiz.scheduled_start_at, quiz.scheduled_end_at)}
              </span>
            </div>
          </div>
        </div>

        {/* Prominent Action Button */}
        <div className="mt-4">
          {isReopenable ? (
            <Button
              type="button"
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
              onClick={() => setShowResumeModal(true)}
            >
              Resume Quiz (Approved)
            </Button>
          ) : isCompleted ? (
            <Button
              type="button"
              variant="outline"
              className="w-full text-xs font-semibold hover:border-emerald-500 hover:text-emerald-600"
              onClick={() => navigate(`/live-quiz-arena/results/${quiz.id}`)}
            >
              <Trophy className="mr-1.5 h-3.5 w-3.5 text-amber-500" />
              View Results
            </Button>
          ) : isLive ? (
            quiz.already_joined ? (
              <Button
                type="button"
                className="w-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-xs focus:ring-rose-500/30"
                onClick={() => navigate(`/live-quiz-arena/quizzes/${quiz.id}/waiting-room`)}
              >
                Open Quiz Room
              </Button>
            ) : (
              <Button
                type="button"
                className="w-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-xs focus:ring-rose-500/30"
                disabled={!profileReady}
                onClick={() => {
                  setModalQuiz(quiz);
                  setModalCode('');
                  setModalCodeError('');
                }}
              >
                <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                Enter Code to Join
              </Button>
            )
          ) : isUpcoming ? (
            quiz.already_joined ? (
              <Button
                type="button"
                variant="outline"
                className="w-full text-xs font-bold"
                onClick={() => navigate(`/live-quiz-arena/quizzes/${quiz.id}/waiting-room`)}
              >
                Open Waiting Room
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                className="w-full text-xs font-bold"
                disabled={!profileReady}
                onClick={() => {
                  setModalQuiz(quiz);
                  setModalCode('');
                  setModalCodeError('');
                }}
              >
                <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                Enter Code to Join
              </Button>
            )
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={!quiz.already_joined}
              className="w-full text-xs font-medium text-slate-500 dark:text-slate-400"
              onClick={() => {
                if (quiz.already_joined) {
                  navigate(`/live-quiz-arena/results/${quiz.id}`);
                }
              }}
            >
              {quiz.already_joined ? 'View Attempt / Result' : 'Quiz Expired'}
            </Button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      {/* 1. Header Banner */}
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              <Sparkles className="h-3 w-3 text-indigo-600 dark:text-indigo-400" />
              Live Arena
            </span>
            {registeredCollegeName && (
              <>
                <span className="text-xs text-slate-300 dark:text-slate-700">·</span>
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate max-w-xs">{registeredCollegeName}</span>
              </>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-black tracking-tight text-slate-900 dark:text-white sm:text-3xl">
            Quiz Arena
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 sm:text-sm">
            Discover quizzes, challenge yourself and track your performance.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate('/live-quiz-arena/results')}
            className="flex items-center gap-1.5 text-xs font-semibold"
          >
            <Trophy className="h-3.5 w-3.5 text-amber-500" />
            My Results
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refresh()}
            disabled={loading}
            className="flex items-center gap-1.5 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </header>

      {/* 2. Compact Statistics Cards */}
      <div className="grid grid-cols-1 min-[480px]:grid-cols-3 gap-2.5 sm:gap-3">
        <div className="flex items-center gap-2.5 sm:gap-3 rounded-2xl border border-rose-200/80 bg-white p-3 shadow-xs dark:border-rose-950/60 dark:bg-slate-900">
          <div className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
            <Radio className="h-4 w-4 sm:h-5 sm:w-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-base sm:text-lg font-black text-slate-900 dark:text-white">{stats.live}</span>
              {stats.live > 0 && (
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500"></span>
                </span>
              )}
            </div>
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">Live Now</p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 rounded-2xl border border-indigo-200/80 bg-white p-3 shadow-xs dark:border-indigo-950/60 dark:bg-slate-900">
          <div className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
            <Clock className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
          <div>
            <span className="text-base sm:text-lg font-black text-slate-900 dark:text-white">{stats.upcoming}</span>
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">Upcoming</p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 rounded-2xl border border-emerald-200/80 bg-white p-3 shadow-xs dark:border-emerald-950/60 dark:bg-slate-900">
          <div className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
            <CheckCircle2 className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
          <div>
            <div className="flex items-baseline gap-1.5 flex-wrap">
              <span className="text-base sm:text-lg font-black text-slate-900 dark:text-white">{stats.completed}</span>
              {stats.missingCompleted > 0 && (
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                  +{stats.missingCompleted} outside current list
                </span>
              )}
            </div>
            <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">Completed</p>
          </div>
        </div>
      </div>

      {/* Live Quiz Notification Banner */}
      {stats.live > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-rose-950 shadow-xs dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-100"
        >
          <div className="flex items-start sm:items-center gap-3">
            <span className="relative mt-1 sm:mt-0 flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-600"></span>
            </span>
            <div>
              <p className="text-xs sm:text-sm font-bold text-rose-900 dark:text-rose-200">
                {stats.live === 1 ? 'A live quiz is happening right now!' : `${stats.live} live quizzes are happening right now!`}
              </p>
              <p className="text-xs text-rose-800/90 dark:text-rose-300/90">
                {stats.activeLiveQuizzes.map((q) => q.title).join(', ')}
              </p>
            </div>
          </div>
          {stats.activeLiveQuizzes[0] && (
            stats.activeLiveQuizzes[0].already_joined ? (
              <Button
                type="button"
                size="sm"
                className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shrink-0"
                onClick={() => navigate(`/live-quiz-arena/quizzes/${stats.activeLiveQuizzes[0].id}/waiting-room`)}
              >
                Open Quiz Room
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={!profileReady}
                className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shrink-0"
                onClick={() => {
                  setModalQuiz(stats.activeLiveQuizzes[0]);
                  setModalCode('');
                  setModalCodeError('');
                }}
              >
                Join Live Quiz
              </Button>
            )
          )}
        </div>
      )}

      {/* 3. Prominent Join Live Quiz Section */}
      <section className="rounded-2xl border-2 border-indigo-200/80 bg-gradient-to-r from-indigo-50/50 via-white to-purple-50/50 p-4 sm:p-5 shadow-sm dark:border-indigo-900/60 dark:from-slate-900 dark:via-slate-900 dark:to-indigo-950/30">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm dark:bg-indigo-500">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center rounded-md bg-indigo-100/80 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-800 dark:bg-indigo-900/60 dark:text-indigo-300">
                  Mandatory Entry Code
                </span>
              </div>
              <h2 className="mt-1 text-base font-extrabold text-slate-900 dark:text-white sm:text-lg">
                Join Live Quiz
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 sm:text-sm">
                Enter the Live Quiz Code shared by your administrator or instructor to enter the waiting room.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void join({ code: joinCode });
            }}
            className="flex flex-wrap items-center gap-2.5 sm:gap-3"
          >
            <div className="relative">
              <input
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                maxLength={14}
                placeholder="ENTER CODE (e.g. LIVE-1234)"
                aria-label="Live Quiz Code"
                className="w-48 sm:w-56 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-mono font-bold uppercase tracking-wider text-slate-900 shadow-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
            {(!profile?.usn && !academicRequest?.usn) && (
              <input
                value={usn}
                onChange={(e) => setUsn(e.target.value)}
                placeholder="USN"
                aria-label="Student USN"
                className="w-32 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 shadow-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            )}
            <Button
              type="submit"
              size="md"
              isLoading={joiningQuizId === 'code'}
              disabled={!profileReady || joiningQuizId !== '' || !joinCode.trim()}
              className="flex items-center gap-1.5 font-bold shadow-xs text-xs sm:text-sm px-4 py-2"
            >
              Join Quiz
              <ArrowRight className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={() => setIsScannerOpen(true)}
              disabled={!profileReady || joiningQuizId !== ''}
              className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold px-3 py-2"
              title="Scan QR Code"
            >
              <QrCode className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <span className="hidden sm:inline">Scan QR</span>
            </Button>
          </form>
        </div>
      </section>

      {error && <Alert variant="error" title="Live Quiz Arena">{error}</Alert>}
      {requestSuccess && <Alert variant="success" title="Quiz enrollment">{requestSuccess}</Alert>}

      {/* Reopening Chance Banner */}
      {reopenableQuiz && (
        <section className="overflow-hidden rounded-2xl border border-emerald-300 bg-emerald-50/80 p-4 shadow-xs dark:border-emerald-800 dark:bg-emerald-950/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                <h3 className="text-sm font-bold text-emerald-950 dark:text-emerald-100">
                  One Additional Chance Granted: {reopenableQuiz.quiz.title}
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-emerald-800 dark:text-emerald-200">
                Your administrator has approved one additional chance to resume your quiz.
                {typeof reopenableQuiz.reopen_remaining_seconds === 'number' && reopenableQuiz.reopen_remaining_seconds > 0
                  ? ` You have ${Math.floor(reopenableQuiz.reopen_remaining_seconds / 60)}m ${reopenableQuiz.reopen_remaining_seconds % 60}s remaining.`
                  : ''}
              </p>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs"
              onClick={() => setShowResumeModal(true)}
            >
              Reopen Quiz
            </Button>
          </div>
        </section>
      )}

      {/* Unprovisioned / Incomplete Profile Warning */}
      {!loading && !profileReady && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/50 dark:bg-amber-950/20">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-amber-900 dark:text-amber-200">
                {academicRequest?.status === 'pending'
                  ? 'Quiz enrollment pending'
                  : academicRequest?.status === 'rejected'
                    ? 'Quiz enrollment rejected'
                    : 'Academic profile setup required'}
              </h2>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                {academicRequest?.status === 'pending'
                  ? 'Enter the quiz host Admin ID to request enrollment. Only that host can review your request.'
                  : academicRequest?.status === 'rejected'
                    ? `Reason: ${academicRequest.rejection_reason || 'Information could not be verified'}. Please re-submit.`
                    : 'Submit your USN, department, and college cohort details to discover and join Live Quiz Arena quizzes.'}
              </p>
            </div>
            <Button
              type="button"
              variant={academicRequest?.status === 'pending' ? 'outline' : 'primary'}
              size="sm"
              onClick={() => setIsModalOpen(true)}
            >
              {academicRequest?.status === 'pending'
                ? 'Review Details'
                : academicRequest?.status === 'rejected'
                  ? 'Re-submit'
                  : 'Submit Cohort Details'}
            </Button>
          </div>
        </section>
      )}

      {/* Profile Ready but Pending Verification Notice */}
      {!loading && profileReady && !academicVerified && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/50 dark:bg-amber-950/20">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="inline-block w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                <h2 className="text-sm font-bold text-amber-900 dark:text-amber-200">
                  Quiz enrollment pending
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                Select Review Details and enter your quiz host Admin ID to request enrollment. You can still discover quizzes while waiting.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setIsModalOpen(true)}
            >
              Review Details
            </Button>
          </div>
        </section>
      )}

      {/* 4. Featured Quizzes Section (Exactly Two Cards Initially) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black text-slate-900 dark:text-white">Featured Quizzes</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Active and next upcoming quizzes tailored to your academic cohort.
            </p>
          </div>
          <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
            {featuredQuizzes.length} of {quizzes.length}
          </span>
        </div>

        {loading ? (
          <div className="grid gap-4 md:grid-cols-2">
            {[1, 2].map((i) => (
              <div key={i} className="animate-pulse rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex justify-between">
                  <div className="h-5 w-24 rounded bg-slate-200 dark:bg-slate-800" />
                  <div className="h-5 w-16 rounded-full bg-slate-200 dark:bg-slate-800" />
                </div>
                <div className="mt-4 h-6 w-3/4 rounded bg-slate-200 dark:bg-slate-800" />
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <div className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800" />
                  <div className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800" />
                </div>
                <div className="mt-4 h-9 rounded-xl bg-slate-200 dark:bg-slate-800" />
              </div>
            ))}
          </div>
        ) : featuredQuizzes.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {featuredQuizzes.map((quiz) => renderQuizCard(quiz, true))}
          </div>
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            {!profileReady
              ? 'Your profile must be provisioned before matching quizzes can be shown.'
              : 'No quizzes available yet. Enter a valid Live Quiz Code to join a quiz.'}
          </div>
        )}
      </section>

      {/* 5. Explore More Quizzes (Expandable Section) */}
      {moreQuizzes.length > 0 && (
        <section className="space-y-4 pt-2">
          {!isExpanded ? (
            <div className="flex flex-col items-center justify-center pt-2 pb-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsExpanded(true)}
                className="group flex items-center gap-2 rounded-xl border-slate-300 px-5 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:border-indigo-400 hover:bg-indigo-50/50 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-indigo-600"
              >
                <Grid className="h-4 w-4 text-indigo-600 dark:text-indigo-400 transition-transform group-hover:scale-110" />
                <span>View More Quizzes ({moreQuizzes.length})</span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400 transition-transform group-hover:translate-y-0.5" />
              </Button>
            </div>
          ) : (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900/50">
              {/* Filter Tabs & Search */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200/80 pb-3.5 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">All Other Quizzes</h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Browse all remaining, upcoming, and past quizzes.</p>
                </div>

                {/* Filter Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['all', 'live', 'upcoming', 'completed', 'expired'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveFilter(tab)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                        activeFilter === tab
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search Bar */}
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search other quizzes by title or subject..."
                  className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>

              {/* Grid of Remaining Quizzes */}
              {filteredMoreQuizzes.length > 0 ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  {filteredMoreQuizzes.map((q) => renderQuizCard(q, false))}
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  No quizzes found matching the "{activeFilter}" filter.
                </p>
              )}

              {/* Show Less Button */}
              <div className="flex justify-center pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsExpanded(false)}
                  className="flex items-center gap-1.5 text-xs font-semibold"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                  Show Less
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Resume Confirmation Modal */}
      {showResumeModal && reopenableQuiz && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Resume {reopenableQuiz.quiz.title}</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">One-Time Administrator Approved Reopening</p>
              </div>
            </div>

            {resumeError && (
              <div className="mt-4">
                <Alert variant="error" title="Could not resume quiz">{resumeError}</Alert>
              </div>
            )}

            <div className="mt-4 space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-4 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
              <p className="font-semibold text-slate-900 dark:text-white">Exam Resumption Rules:</p>
              <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                <li>All your previously saved answers have been preserved and restored.</li>
                <li>Your quiz timer resumes strictly from your original server-authoritative deadline.</li>
                <li>You must enter and maintain <strong>fullscreen mode</strong>.</li>
                <li>
                  <strong className="text-rose-600 dark:text-rose-400">Warning:</strong> Any subsequent fullscreen exit will permanently submit your quiz. You will not receive any further chances.
                </li>
              </ul>
            </div>

            <div className="mt-6 flex justify-end gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={resuming}
                onClick={() => setShowResumeModal(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                disabled={resuming}
                onClick={() => void handleResumeQuiz()}
              >
                {resuming ? 'Resuming…' : 'Enter Fullscreen & Resume Quiz'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Cohort Verification Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => {
          if (!submittingRequest) setIsModalOpen(false);
        }}
        title={academicRequest ? 'Update Academic Cohort Details' : 'Submit Academic Cohort Details'}
        description="Provide self-reported details to enroll with your quiz host. This does not affect dashboard access."
      >
        <form onSubmit={handleAcademicSubmit} className="space-y-4">
          {modalError && <Alert variant="error" title="Academic Details Error">{modalError}</Alert>}

          {/* 1. Student Name & College */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Student Full Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                disabled={academicVerified}
                required
                maxLength={120}
                placeholder="Enter your full name"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>

            {resolvedCollegeId ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    College
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <Check className="h-3 w-3" /> Registered
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs font-semibold text-slate-800 dark:text-slate-200" title={registeredCollegeName}>
                  {registeredCollegeName || resolvedCollegeId}
                </p>
              </div>
            ) : (
              <div className="sm:col-span-2">
                <CollegeSelector
                  label="College"
                  required
                  value={formCollegeName}
                  collegeId={formCollegeId}
                  onChange={(selectedName, selectedId) => {
                    setFormCollegeName(selectedName);
                    setFormCollegeId(selectedId || findCollegeByName(selectedName)?.id || null);
                  }}
                  helperText="Select your registered engineering college."
                />
              </div>
            )}
          </div>

          <label className="block text-sm">Quiz host Admin ID
            <input required className="block w-full rounded border p-2 bg-transparent" value={hostId} onChange={e => setHostId(e.target.value)} />
            Share these details and your email only with the quiz host whose ID you enter.
          </label>
          {/* 2. USN Input */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              USN (University Seat Number) <span className="text-rose-500">*</span>
            </label>
            <input
              value={formUsn}
              onChange={(e) => setFormUsn(e.target.value.toUpperCase())}
              disabled={academicVerified}
              required
              maxLength={32}
              placeholder="Enter your USN"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm uppercase text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          {/* 3. Searchable Department Dropdown */}
          <DepartmentSelector
            label="Department"
            required
            disabled={academicVerified}
            value={formDepartment}
            isCustomSelected={isCustomDepartment}
            onChange={(nextDept, isCustom) => {
              setFormDepartment(nextDept);
              setIsCustomDepartment(isCustom);
            }}
            placeholder="Search or select your department"
            customPlaceholder="Enter your department name"
          />

          {/* 4. Year of Study & Semester */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Year of Study <span className="text-rose-500">*</span>
              </label>
              <select
                value={formYear}
                onChange={(e) => {
                  const nextYear = e.target.value;
                  setFormYear(nextYear);
                  if (!isSemesterValidForYear(nextYear, formSemester)) {
                    setFormSemester('');
                  }
                }}
                disabled={academicVerified}
                required
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                <option value="" disabled>
                  Select your year
                </option>
                {YEAR_OPTIONS.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Semester <span className="text-rose-500">*</span>
              </label>
              <select
                value={formSemester}
                onChange={(e) => setFormSemester(e.target.value)}
                disabled={academicVerified || !formYear}
                required
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                <option value="" disabled>
                  {formYear ? 'Select your semester' : 'Select your year first'}
                </option>
                {getSemestersForYear(formYear).map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 5. Division / Section */}
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Division / Section <span className="text-rose-500">*</span>
            </label>
            <input
              value={formDivision}
              onChange={(e) => setFormDivision(e.target.value.toUpperCase())}
              disabled={academicVerified && Boolean(existingDivision)}
              required
              maxLength={10}
              placeholder="Select or enter your division"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm uppercase text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" disabled={submittingRequest} onClick={() => setIsModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={submittingRequest} disabled={submittingRequest || academicVerified}>
              {submittingRequest ? 'Saving...' : 'Request enrollment'}
            </Button>
          </div>
        </form>
      </Modal>

      <LiveQuizQrScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScanSuccess={(code) => {
          setIsScannerOpen(false);
          setJoinCode(code);
          if (modalQuiz) {
            setModalCode(code);
          }
          void join({ code });
        }}
        onSwitchToManual={() => {
          // Keep join drawer accessible
        }}
      />

      {/* Code Entry Modal when clicking a quiz card */}
      <Modal
        isOpen={Boolean(modalQuiz)}
        onClose={() => {
          if (!modalJoining) {
            setModalQuiz(null);
            setModalCode('');
            setModalCodeError('');
          }
        }}
        title={`Enter Code: ${modalQuiz?.title || 'Live Quiz'}`}
        description={`Enter the Live Quiz Code shared by your instructor to join ${modalQuiz?.subject || 'this quiz'}. Every student must provide a valid code.`}
      >
        <form onSubmit={handleModalCodeSubmit} className="space-y-4">
          {modalCodeError && <Alert variant="error" title="Join Error">{modalCodeError}</Alert>}

          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">{modalQuiz?.title}</span>
              <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[10px] font-bold uppercase text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                {modalQuiz?.attempt_duration_minutes} mins · {modalQuiz?.question_count} Qs
              </span>
            </div>
            {modalQuiz?.scheduled_start_at && modalQuiz?.scheduled_end_at && (
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Schedule: {formatDateTimeRange(modalQuiz.scheduled_start_at, modalQuiz.scheduled_end_at)}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Live Quiz Code <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={modalCode}
              onChange={(e) => setModalCode(e.target.value.toUpperCase())}
              placeholder="ENTER LIVE QUIZ CODE"
              maxLength={14}
              autoFocus
              required
              className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-center text-sm font-mono font-bold uppercase tracking-wider text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          {(!profile?.usn && !academicRequest?.usn) && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                USN (University Seat Number)
              </label>
              <input
                type="text"
                value={usn}
                onChange={(e) => setUsn(e.target.value.toUpperCase())}
                placeholder="Enter your USN"
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm uppercase text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setIsScannerOpen(true);
              }}
              className="flex items-center gap-1.5 text-xs font-semibold"
            >
              <QrCode className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
              Scan QR
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={modalJoining}
                onClick={() => {
                  setModalQuiz(null);
                  setModalCode('');
                  setModalCodeError('');
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={modalJoining}
                disabled={!modalCode.trim()}
                className="font-bold text-xs"
              >
                Join Quiz
              </Button>
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
};
