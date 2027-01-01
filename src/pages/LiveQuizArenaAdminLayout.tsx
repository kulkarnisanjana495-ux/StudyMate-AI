import React, { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useOutletContext } from 'react-router-dom';
import {
  Archive,
  FilePlus2,
  FileText,
  GraduationCap,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Moon,
  Radio,
  ShieldAlert,
  Sun,
  Trophy,
  User,
  Users,
} from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { supabase } from '../lib/supabase';
import { Button } from '../components/ui/Button';
import { SignOutConfirmModal } from '../components/ui/SignOutConfirmModal';
import { AdminProfileMenu } from '../components/liveQuizArena/AdminProfileMenu';
import { useAuth } from '../hooks/useAuth';
import { useTheme } from '../hooks/useTheme';
import {
  getLiveQuizAdminContext,
  type LiveQuizAdminCollege,
} from '../services/liveQuizArena/liveQuizArenaService';

type AdminContextValue = { colleges: LiveQuizAdminCollege[] };

export function useLiveQuizArenaAdmin(): AdminContextValue {
  return useOutletContext<AdminContextValue>();
}

export const LiveQuizArenaAdminLayout: React.FC = () => {
  const navigate = useNavigate();
  const { user, profile, signOut } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const initialCollegeId = String(profile?.college_id || user?.user_metadata?.college_id || '').trim();
  const initialCollegeName = String(profile?.college_name || user?.user_metadata?.college_name || 'College').trim();
  const [unreadAlertCount, setUnreadAlertCount] = useState(0);
  const [securityToast, setSecurityToast] = useState<{
    id: string;
    title: string;
    detail: string;
    submittedReason?: string | null;
    quizId?: string | null;
  } | null>(null);
  const [colleges, setColleges] = useState<LiveQuizAdminCollege[]>(() =>
    initialCollegeId ? [{ id: initialCollegeId, name: initialCollegeName }] : [],
  );
  const [adminFullName, setAdminFullName] = useState(
    () => (profile?.name || user?.user_metadata?.full_name || '').trim(),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [isSignOutModalOpen, setIsSignOutModalOpen] = useState(false);

  const handleConfirmSignOut = async () => {
    await signOut();
    setIsSignOutModalOpen(false);
    navigate('/', { replace: true });
  };

  useEffect(() => {
    let active = true;
    const loadUnread = async () => {
      try {
        const { count } = await supabase
          .from('live_quiz_admin_notifications')
          .select('id', { count: 'exact', head: true })
          .eq('is_read', false);
        if (active && typeof count === 'number') setUnreadAlertCount(count);
      } catch {
        // Ignore if RLS or table shape differs
      }
    };
    void loadUnread();

    const channel = supabase
      .channel('admin-security-alerts-layout')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'live_quiz_admin_notifications' },
        (payload: any) => {
          if (!active) return;
          const row = payload?.new || {};
          const meta = (row.metadata && typeof row.metadata === 'object' ? row.metadata : row.payload && typeof row.payload === 'object' ? row.payload : {}) as Record<string, unknown>;
          const rawReason =
            row.student_reason ??
            row.reopen_student_reason ??
            row.appeal_reason ??
            row.reason ??
            row.explanation ??
            meta.student_reason ??
            meta.reopen_student_reason ??
            meta.appeal_reason ??
            meta.reason ??
            meta.explanation ??
            null;
          const submittedReason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
          setUnreadAlertCount((c) => c + 1);
          setSecurityToast({
            id: String(row.id || Date.now()),
            title: String(row.title || row.event_type || (submittedReason ? 'Fullscreen Exit Reason Submitted' : 'Exam Security Alert')),
            detail: String(row.message || row.summary || (submittedReason ? 'A student submitted a fullscreen exit explanation for review.' : 'A student triggered a proctoring or fullscreen violation.')),
            submittedReason,
            quizId: row.quiz_id || row.live_quiz_id || meta.quiz_id || meta.live_quiz_id || null,
          });
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    let active = true;

    const loadAdminCollege = async () => {
      const access = await getLiveQuizAdminContext('');
      if (!active) return;
      setColleges(access.colleges);
      setAdminFullName(user?.user_metadata?.full_name?.trim() || '');
    };

    loadAdminCollege()
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Admin access could not be verified.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  const themeToggleButton = (
    <button
      onClick={toggleTheme}
      type="button"
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      className="p-2 rounded-xl text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
    >
      {theme === 'dark' ? (
        <Sun className="w-4 h-4 text-amber-400" />
      ) : (
        <Moon className="w-4 h-4 text-slate-600 dark:text-slate-300" />
      )}
    </button>
  );


  if (error) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 transition-colors">
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 dark:border-slate-800 dark:bg-slate-900/90 backdrop-blur-md transition-colors">
          <div className="mx-auto flex min-h-16 max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 sm:gap-4 sm:px-6">
            <Link to="/live-quiz-arena/admin" className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
                <Radio className="h-5 w-5" />
              </div>
              <div>
                <span className="block text-sm font-extrabold">StudyMate AI</span>
                <span className="block text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Admin Portal</span>
              </div>
            </Link>
            {themeToggleButton}
          </div>
        </header>
        <section className="mx-auto max-w-xl space-y-4 px-4 py-12">
          <Alert variant="error" title="Admin account could not be verified">
            {error || 'A registered college association could not be loaded for this administrator account.'}
          </Alert>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Admin access requires a verified Admin account and successful secret authentication.
          </p>
          <Link to="/admin/login" className="inline-flex">
            <Button type="button" variant="outline">Return to Admin Login</Button>
          </Link>
        </section>
      </div>
    );
  }

  const navigation = [
    { label: 'Question Paper Hub', to: '/live-quiz-arena/admin/question-papers', icon: FileText, end: true },
    { label: 'Dashboard', to: '/live-quiz-arena/admin', icon: LayoutDashboard, end: true },
    { label: 'Create Quiz', to: '/live-quiz-arena/admin/quizzes/new', icon: FilePlus2, end: true },
    { label: 'My Quizzes', to: '/live-quiz-arena/admin/quizzes', icon: ListChecks, end: true },
    { label: 'Host Quiz', to: '/live-quiz-arena/admin/host', icon: Radio, end: true },
    { label: 'Fullscreen Violations', to: '/live-quiz-arena/admin/alerts', icon: ShieldAlert, end: true },
    { label: 'Student Cohorts', to: '/live-quiz-arena/admin/students', icon: GraduationCap, end: true },
    { label: 'Participants', to: '/live-quiz-arena/admin/participants', icon: Users, end: true },
    { label: 'Results & Rankings', to: '/live-quiz-arena/admin/results', icon: Trophy, end: true },
    { label: 'Reports', to: '/live-quiz-arena/admin/reports', icon: FileText, end: true },
    { label: 'Archived Quizzes', to: '/live-quiz-arena/admin/archived', icon: Archive, end: true },
    { label: 'Admin Profile', to: '/live-quiz-arena/admin/profile', icon: User, end: true },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 transition-colors">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 dark:border-slate-800 dark:bg-slate-900/90 backdrop-blur-md transition-colors">
        <div className="mx-auto flex min-h-16 max-w-[1600px] items-center justify-between gap-4 px-4 sm:px-6">
          <Link to="/live-quiz-arena/admin" className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <span className="block text-sm font-extrabold">StudyMate AI</span>
              <span className="block text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Admin Portal</span>
            </div>
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
            {themeToggleButton}
            <span className="text-xs">{user?.email_confirmed_at ? 'Email Verified' : 'Email Not Verified'}</span>
            <AdminProfileMenu
              fullName={
                adminFullName ||
                profile?.name ||
                (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
                (typeof user?.user_metadata?.name === 'string' ? user.user_metadata.name : '')
              }
              email={user?.email || profile?.email || ''}
              collegeLabel={
                colleges.map((college) => college.name).filter(Boolean).join(', ') ||
                profile?.college_name ||
                (typeof user?.user_metadata?.college_name === 'string' ? user.user_metadata.college_name : '')
              }
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              leftIcon={<LogOut className="h-4 w-4" />}
              onClick={() => setIsSignOutModalOpen(true)}
            >
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1600px] flex-col gap-5 p-4 sm:p-6 lg:flex-row">
        <nav aria-label="Admin portal navigation" className="flex gap-2 overflow-x-auto pb-1 lg:w-60 lg:shrink-0 lg:flex-col lg:overflow-visible">
          {navigation.map(({ label, to, icon: Icon, end }) => (
            <NavLink
              key={label}
              to={to}
              end={end}
              className={({ isActive }) => `inline-flex shrink-0 items-center gap-2 rounded-xl px-3 py-2.5 text-xs font-semibold transition-colors ${
                isActive
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-indigo-700/60 dark:hover:text-indigo-400'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </NavLink>
          ))}
        </nav>

        <main className="min-w-0 flex-1 space-y-6">
          <header className="border-b border-slate-200 pb-5 dark:border-slate-800">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-indigo-600 dark:text-indigo-400">Live Quiz Arena</p>
              <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-white">Admin workspace</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Manage assessments for {colleges.map((college) => college.name).join(', ')}.
              </p>
            </div>
          </header>
          {securityToast && (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 shadow-sm dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-100"
          >
            <div className="min-w-0">
              <p className="text-xs font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                {securityToast.title}
              </p>
              <p className="mt-0.5 text-sm">{securityToast.detail}</p>
              {securityToast.submittedReason && (
                <p className="mt-1.5 rounded-lg border border-amber-300/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-amber-950 dark:border-amber-700/60 dark:bg-slate-900/70 dark:text-amber-100">
                  <span className="font-bold">Submitted Reason:</span> {securityToast.submittedReason}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Link
                to={
                  securityToast.quizId
                    ? `/live-quiz-arena/admin/alerts?quizId=${encodeURIComponent(securityToast.quizId)}`
                    : '/live-quiz-arena/admin/alerts'
                }
                onClick={() => setSecurityToast(null)}
                className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
              >
                View Alerts
              </Link>
              <button
                type="button"
                onClick={() => setSecurityToast(null)}
                className="rounded-lg border border-amber-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/50 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        <Outlet context={{ colleges }} />
        </main>
      </div>

      <SignOutConfirmModal
        isOpen={isSignOutModalOpen}
        onClose={() => setIsSignOutModalOpen(false)}
        onConfirm={handleConfirmSignOut}
      />
    </div>
  );
};
