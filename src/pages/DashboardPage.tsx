import React, { useEffect, useMemo, useState } from 'react';
import {
  listAvailableLiveQuizzes,
  subscribeToLiveQuizzes,
  type LiveQuizAvailableItem,
} from '../services/liveQuizArena/liveQuizArenaService';
import { supabase } from '../lib/supabase';
import { useNavigate } from 'react-router-dom';
import {
  FileText,
  Award,
  BookOpenCheck,
  Briefcase,
  TrendingUp,
  User,
  ExternalLink,
  Sparkles,
  Info,
  Radio,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { isProfileComplete } from '../types/profile';
import { Modal } from '../components/ui/Modal';
import { Button } from '../components/ui/Button';
import { ProfileAvatar } from '../components/ProfileAvatar';

interface ModuleCard {
  id: string;
  path?: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  tag: string;
}

export const DashboardPage: React.FC = () => {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [selectedModule, setSelectedModule] = useState<ModuleCard | null>(null);
  const [liveQuizzes, setLiveQuizzes] = useState<LiveQuizAvailableItem[]>([]);

  useEffect(() => {
    if (!user?.id) {
      setLiveQuizzes([]);
      return;
    }
    let active = true;
    const loadActiveQuizzes = async () => {
      try {
        const res = await listAvailableLiveQuizzes();
        if (!active) return;
        const activeNow = (res.quizzes || []).filter(
          (q) => !q.already_joined && q.status === 'live'
        );
        setLiveQuizzes(activeNow);
      } catch {
        // Ignore transient load errors on home dashboard
      }
    };
    void loadActiveQuizzes();
    const channel = subscribeToLiveQuizzes(() => {
      if (active) void loadActiveQuizzes();
    });
    const interval = window.setInterval(() => {
      if (active) void loadActiveQuizzes();
    }, 20_000);
    return () => {
      active = false;
      window.clearInterval(interval);
      void supabase.removeChannel(channel);
    };
  }, [user?.id]);

  const liveQuizSummary = useMemo(
    () => liveQuizzes.map((q) => q.title).filter(Boolean).join(', '),
    [liveQuizzes],
  );

  const studentName =
    profile?.name ||
    user?.user_metadata?.full_name ||
    user?.user_metadata?.name ||
    user?.email?.split('@')[0] ||
    'Student';

  const modules: ModuleCard[] = [
    {
      id: 'ai-tutor',
      title: 'AI Tutor',
      description: 'Ask questions, explore topics, and practice with explanations or interactive quizzes. Attach a PDF for optional context.',
      icon: FileText,
      tag: 'Academic Core',
    },
    {
      id: 'pdf-learning',
      title: 'AI PDF/RAG',
      description: 'Study your uploaded PDFs with page-grounded answers, quizzes, and citations.',
      icon: BookOpenCheck,
      tag: 'PDF Learning',
    },
    {
      id: 'question-papers',
      path: '/question-papers',
      title: 'Question Paper Hub',
      description: 'Find past question papers for your course and semester.',
      icon: FileText,
      tag: 'Resources',
    },
    {
      id: 'quiz-mock',
      path: '/modules/quiz',
      title: 'Quiz & Mock Test',
      description: 'Timed subject assessments with university grading criteria and detailed solutions.',
      icon: Award,
      tag: 'Testing',
    },
    {
      id: 'live-quiz-arena',
      path: '/live-quiz-arena',
      title: 'LIVE QUIZ ARENA',
      description: 'Join college-hosted timed quizzes and wait for the host to start.',
      icon: Radio,
      tag: 'Live assessments',
    },
    {
      id: 'exam-prep',
      title: 'Exam Preparation & Study Planner',
      description: 'Upload a timetable, build a study plan, track progress and set reminders.',
      icon: BookOpenCheck,
      tag: 'Readiness',
    },
    {
      id: 'aptitude',
      title: 'Aptitude Practice',
      description: 'Quantitative, logical reasoning, and verbal aptitude preparation for campus placements.',
      icon: Briefcase,
      tag: 'Placement',
    },
    {
      id: 'analytics',
      title: 'Progress & Analytics',
      description: 'Objective tracking of topics mastered and mock assessment evaluations.',
      icon: TrendingUp,
      tag: 'Insights',
    },
  ];

  const hasIncompleteProfile = !isProfileComplete(profile);

  return (
    <div className="space-y-8">
      {/* Welcome Banner */}
      <section className="bg-gradient-to-r from-indigo-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-6 sm:p-8 lg:p-10 shadow-sm relative overflow-hidden">
        <div className="relative z-10 max-w-4xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <button type="button" aria-label="View your public profile" onClick={() => user?.id && navigate(`/profiles/${user.id}`)} className="shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-indigo-300">
              <ProfileAvatar
                name={studentName}
                avatarUrl={profile?.avatar_url}
                size="xl"
                className="border-2 border-white/20 shadow-md shrink-0"
              />
            </button>
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-300 text-xs font-semibold border border-indigo-400/20">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Academic Portal</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                Welcome back, <button type="button" onClick={() => user?.id && navigate(`/profiles/${user.id}`)} className="underline decoration-transparent underline-offset-4 hover:decoration-current focus:outline-none focus:decoration-current">{studentName}</button> 👋
              </h1>
              <span className="text-xs text-slate-200">{user?.email_confirmed_at ? 'Email Verified' : 'Email Not Verified'}</span>
              <p className="text-xs sm:text-sm text-slate-300">
                StudyMate AI • Your personalized academic learning assistant.
              </p>
            </div>
          </div>

          {/* Quick Academic Profile Summary */}
          <div className="flex flex-wrap items-center gap-3 pt-3 text-xs">
            <div className="bg-white/10 backdrop-blur-xs px-3 py-1.5 rounded-xl border border-white/10">
              <span className="text-indigo-300 font-medium">College: </span>
              <span className="font-semibold">{profile?.college_name || 'Not set'}</span>
            </div>
            <div className="bg-white/10 backdrop-blur-xs px-3 py-1.5 rounded-xl border border-white/10">
              <span className="text-indigo-300 font-medium">Year: </span>
              <span className="font-semibold">{profile?.year_of_study || 'Not set'}</span>
            </div>
            <div className="bg-white/10 backdrop-blur-xs px-3 py-1.5 rounded-xl border border-white/10">
              <span className="text-indigo-300 font-medium">Semester: </span>
              <span className="font-semibold">{profile?.semester || 'Not set'}</span>
            </div>

            {hasIncompleteProfile && (
              <button
                onClick={() => navigate('/profile?edit=true')}
                className="text-xs font-semibold text-indigo-300 hover:text-white underline ml-1 cursor-pointer"
              >
                Complete Profile &rarr;
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Eligible Student Live Quiz Notification */}
      {liveQuizzes.length > 0 && (
        <section
          role="status"
          aria-live="polite"
          className="flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50/90 p-4 text-rose-950 shadow-xs sm:flex-row sm:items-center sm:justify-between dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-100"
        >
          <div className="flex items-start sm:items-center gap-3">
            <span className="relative mt-1 sm:mt-0 flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-500 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-600"></span>
            </span>
            <div>
              <p className="text-sm font-bold text-rose-900 dark:text-rose-200">
                {liveQuizzes.length === 1
                  ? 'A live quiz is active — you may join now!'
                  : `${liveQuizzes.length} live quizzes are active — you may join now!`}
              </p>
              {liveQuizSummary && (
                <p className="text-xs text-rose-800/90 dark:text-rose-300/90">
                  Available now: {liveQuizSummary}
                </p>
              )}
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            className="bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shrink-0"
            onClick={() => navigate('/live-quiz-arena')}
          >
            Join Quiz Now
          </Button>
        </section>
      )}

      {/* Modules Placeholder Navigation Cards */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              Learning Modules
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Choose a module to start studying.
            </p>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 font-semibold border border-indigo-200 dark:border-indigo-800">
            Study tools
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {modules.map((mod) => {
            const Icon = mod.icon;
            return (
              <button
                type="button"
                key={mod.id}
                onClick={() => navigate(mod.path || `/modules/${mod.id}`)}
                className="group relative w-full p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700/60 shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col justify-between text-left"
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-indigo-600 dark:text-indigo-400 group-hover:bg-indigo-600 group-hover:text-white transition-colors flex items-center justify-center">
                      <Icon className="w-5 h-5" />
                    </div>
                    {mod.id === 'analytics' && <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 group-hover:bg-indigo-50 group-hover:text-indigo-600 dark:group-hover:bg-indigo-950/60 dark:group-hover:text-indigo-300 transition-colors">
                      Coming soon
                    </span>}
                  </div>

                  <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                    {mod.title}
                  </h3>

                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    {mod.description}
                  </p>
                </div>

                <div className="pt-4 mt-2 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between text-[11px] font-medium text-slate-400 dark:text-slate-500">
                  <span>{mod.tag}</span>
                  <span className="group-hover:translate-x-0.5 transition-transform text-indigo-500">
                    Preview &rarr;
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Module Information Modal */}
      {selectedModule && (
        <Modal
          isOpen={Boolean(selectedModule)}
          onClose={() => setSelectedModule(null)}
          title={selectedModule.title}
          description="Module preview"
        >
          <div className="space-y-4 pt-2">
            <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/30 rounded-2xl border border-indigo-100 dark:border-indigo-900/40 text-xs space-y-2">
              <div className="flex items-center gap-2 text-indigo-900 dark:text-indigo-300 font-semibold">
                <Info className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>Coming soon</span>
              </div>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {selectedModule.description}
              </p>
            </div>

            <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-700 text-xs space-y-1.5 text-slate-600 dark:text-slate-400">
              <p className="font-semibold text-slate-800 dark:text-slate-200">
                Availability:
              </p>
              <p>
                This learning module is being prepared. Check back soon for updates.
              </p>
            </div>

            <div className="flex justify-end pt-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() => setSelectedModule(null)}
              >
                Close Preview
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};
