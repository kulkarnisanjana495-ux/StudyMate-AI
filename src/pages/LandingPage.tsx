import React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  GraduationCap,
  ArrowRight,
  BookOpen,
  FileText,
  Award,
  Layers,
  ShieldCheck,
  CheckCircle2,
  Users,
} from 'lucide-react';
import { Button } from '../components/ui/Button';
import { useAuth } from '../hooks/useAuth';
import { isProfileComplete } from '../types/profile';

export const LandingPage: React.FC = () => {
  const navigate = useNavigate();
  const { user, profile } = useAuth();

  const coreModules = [
    {
      icon: FileText,
      title: 'AI Tutor',
      description: 'Ask study questions, get tailored explanations, and practice with interactive quizzes. PDFs are optional.',
    },
    {
      icon: Layers,
      title: 'AI PDF/RAG',
      description: 'Study uploaded PDFs with page-grounded answers, quizzes, and citations.',
    },
    {
      icon: BookOpen,
      title: 'AI Academic Tutor',
      description: 'Step-by-step concept explanations tailored to university syllabi and engineering/degree standards.',
    },
    {
      icon: Award,
      title: 'Quiz & Mock Tests',
      description: 'Topic-wise timed assessments with university grading criteria and feedback.',
    },
    {
      icon: ShieldCheck,
      title: 'Verified Student Profiles',
      description: 'College, year of study, and semester-specific customization for your academic journey.',
    },
  ];

  const handleCohortClick = () => {
    // 1. Unauthenticated visitor -> start standard student registration onboarding
    if (!user) {
      navigate('/signup');
      return;
    }

    // 2. Administrator account -> route to admin portal
    const isAdmin =
      user.user_metadata?.role === 'admin' ||
      Boolean(user.user_metadata?.admin_id);
    if (isAdmin) {
      navigate('/live-quiz-arena/admin');
      return;
    }

    // 3. Authenticated student with college already assigned and completed profile -> route to dashboard
    const hasCollege = Boolean(
      (profile?.college_name && profile.college_name.trim().length > 0) ||
      (profile?.college_id && profile.college_id.trim().length > 0) ||
      (user.user_metadata?.college_name && String(user.user_metadata.college_name).trim().length > 0) ||
      (user.user_metadata?.college_id && String(user.user_metadata.college_id).trim().length > 0)
    );

    if (hasCollege && isProfileComplete(profile)) {
      navigate('/dashboard');
      return;
    }

    // 4. Authenticated student without college or with incomplete profile -> complete profile / onboarding
    navigate('/complete-profile');
  };

  return (
    <div className="space-y-16 py-6 sm:py-12">
      {/* Hero Section */}
      <section className="text-center max-w-4xl mx-auto space-y-6">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold">
          <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
          <span>Tailored for University & College Students</span>
        </div>

        <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold text-slate-900 dark:text-white tracking-tight leading-[1.15]">
          Study Smarter.{' '}
          <span className="bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 bg-clip-text text-transparent">
            Prepare Better.
          </span>
        </h1>

        <p className="text-lg sm:text-xl text-slate-600 dark:text-slate-300 max-w-2xl mx-auto leading-relaxed">
          An AI-powered academic learning and college exam preparation platform built for university students.
        </p>

      </section>

      <section aria-label="Choose a portal" className="mx-auto grid w-full max-w-4xl gap-5 md:grid-cols-2">
        <article className="rounded-3xl border border-indigo-200 bg-white p-6 shadow-sm dark:border-indigo-900 dark:bg-slate-900 sm:p-8">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
            <GraduationCap className="h-5 w-5" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-white">Student Portal</h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Sign in or create a student account to access your dashboard and learning modules.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="button" onClick={() => navigate('/login')} rightIcon={<ArrowRight className="h-4 w-4" />}>
              Student Login
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate('/signup')}>
              Student Registration
            </Button>
          </div>
        </article>

        <article className="rounded-3xl border border-violet-200 bg-white p-6 shadow-sm dark:border-violet-900 dark:bg-slate-900 sm:p-8">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-300">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-white">Admin Portal</h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Manage college Live Quiz Arena assessments with an authorized administrator account.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="button" onClick={() => navigate('/admin/login')} rightIcon={<ArrowRight className="h-4 w-4" />}>
              Admin Login
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate('/admin/signup')}>
              Admin Registration
            </Button>
          </div>
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
            Admin registration requires college institutional authorization and approval.
          </p>
        </article>
      </section>

      {/* Feature Grid */}
      <section className="space-y-8">
        <div className="text-center space-y-2 max-w-2xl mx-auto">
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            Architected for Higher Education Success
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Everything undergraduate and postgraduate students need to master subjects and pass university exams.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {coreModules.map((item, idx) => {
            const Icon = item.icon;
            return (
              <div
                key={idx}
                className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs hover:shadow-md transition-all space-y-3"
              >
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                  <Icon className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {item.title}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {item.description}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* College Readiness Architecture */}
      <section className="rounded-3xl bg-gradient-to-br from-indigo-900 via-indigo-950 to-slate-950 text-white p-8 sm:p-12 relative overflow-hidden">
        <div className="relative z-10 max-w-2xl space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 text-indigo-300 text-xs font-semibold border border-indigo-400/20">
            <span>University Focus</span>
          </div>

          <h2 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Designed for Semester Syllabi and Exam Patterns
          </h2>

          <p className="text-sm sm:text-base text-indigo-200/90 leading-relaxed">
            From Engineering and Computer Science to Commerce and Sciences, StudyMate AI structures learning around your actual university subjects, semesters, and internal tests.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs text-indigo-100">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Semester & College profile mapping</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Secure authenticated student access</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Standard 2-mark to 10-mark exam formats</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Seamless Google & GitHub integrations</span>
            </div>
          </div>

          <div className="pt-4">
            <Button
              type="button"
              variant="white"
              size="lg"
              leftIcon={<Users className="h-5 w-5 text-indigo-700 shrink-0" />}
              rightIcon={<ArrowRight className="h-4 w-4 text-indigo-500 shrink-0" />}
              onClick={handleCohortClick}
              className="w-full sm:w-auto shadow-lg shadow-indigo-950/30 transition-all duration-200 hover:shadow-xl hover:scale-[1.02] active:scale-[0.98] font-bold"
            >
              Join Your College Cohort
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
};
