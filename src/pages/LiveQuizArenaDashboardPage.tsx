import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Archive,
  ArrowRight,
  ArrowUpRight,
  ClipboardList,
  ShieldAlert,
} from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import {
  getLiveQuizDashboard,
  subscribeToLiveQuizzes,
  type LiveQuizDashboard,
} from '../services/liveQuizArena/liveQuizArenaService';
import { supabase } from '../lib/supabase';

const statLabels = [
  { key: 'total_quizzes', label: 'Total quizzes' },
  { key: 'draft_quizzes', label: 'Drafts' },
  { key: 'hosted_quizzes', label: 'Hosted' },
  { key: 'live_quizzes', label: 'Live' },
  { key: 'completed_quizzes', label: 'Completed' },
  { key: 'total_participants', label: 'Total participants' },
] as const;

export const LiveQuizArenaDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [dashboard, setDashboard] = useState<LiveQuizDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const reloadDashboard = useCallback(async () => {
    try {
      const data = await getLiveQuizDashboard(1, 1);
      setDashboard(data);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Quiz dashboard could not be loaded.');
    }
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getLiveQuizDashboard(1, 1)
      .then((data) => {
        if (active) setDashboard(data);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Quiz dashboard could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Realtime subscription to live_quizzes updates so status transitions are reflected immediately
  useEffect(() => {
    let active = true;
    const channel = subscribeToLiveQuizzes(() => {
      if (active) void reloadDashboard();
    });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [reloadDashboard]);

  // Polling fallback to ensure status transitions are kept in sync
  useEffect(() => {
    const timer = window.setInterval(() => {
      void reloadDashboard();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [reloadDashboard]);

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="border-b border-slate-200 pb-5 dark:border-slate-800">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          Live Quiz Arena
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Host dynamic live quizzes, assess students in real-time, and analyze learning outcomes.
        </p>
      </div>

      {error && <Alert variant="error" title="Dashboard unavailable">{error}</Alert>}

      <Link to="/live-quiz-arena/admin/question-papers" className="block rounded-2xl border border-indigo-200 bg-indigo-50 p-5 text-indigo-950 hover:border-indigo-500 dark:border-indigo-800 dark:bg-indigo-950 dark:text-indigo-100">
        <h2 className="font-bold">Question Paper Hub</h2>
        <p className="mt-1 text-sm">Find past papers, preview PDFs and share your own uploads.</p>
      </Link>

      {/* Stats Counter Cards */}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {statLabels.map((stat) => (
          <article
            key={stat.key}
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{stat.label}</p>
            <p className="mt-2 text-3xl font-extrabold text-slate-900 dark:text-white">
              {loading ? '—' : dashboard?.stats[stat.key] ?? 0}
            </p>
          </article>
        ))}
      </section>

      {/* Dedicated Exam Security Alerts Summary Card */}
      <section className="rounded-2xl border border-rose-200/80 bg-linear-to-r from-rose-50/70 via-white to-amber-50/40 p-5 shadow-xs dark:border-rose-950/60 dark:bg-linear-to-r dark:from-rose-950/30 dark:via-slate-900 dark:to-slate-900">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h2 className="font-bold text-base text-slate-900 dark:text-white">Exam Security Alerts</h2>
                <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-800 dark:bg-rose-950/80 dark:text-rose-300">
                  {dashboard?.total_security_alerts ?? 0} {dashboard?.total_security_alerts === 1 ? 'alert' : 'alerts'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                Fullscreen exit proctoring violations, automatic submissions, and student appeal reviews.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/live-quiz-arena/admin/alerts">
              <Button
                type="button"
                size="sm"
                variant="primary"
                className="bg-rose-600 hover:bg-rose-700 text-white font-medium"
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                View Exam Security Alerts
              </Button>
            </Link>
          </div>
        </div>
      </section>

      {/* Recent Quizzes Navigation Section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300">
              <ClipboardList className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <Link
                  to="/live-quiz-arena/admin/quizzes"
                  className="group inline-flex items-center gap-1.5 font-bold text-base text-slate-900 hover:text-emerald-600 dark:text-white dark:hover:text-emerald-400 transition-colors"
                >
                  <h2 className="font-bold text-base">Recent Quizzes</h2>
                  <ArrowUpRight className="h-4 w-4 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-emerald-600 dark:text-slate-500 dark:group-hover:text-emerald-400" />
                </Link>
              </div>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                View all your assessments and examination history in My Quizzes.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link to="/live-quiz-arena/admin/quizzes">
              <Button
                type="button"
                size="sm"
                variant="primary"
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                rightIcon={<ArrowRight className="h-4 w-4" />}
              >
                View My Quizzes
              </Button>
            </Link>
          </div>
        </div>
      </section>

      {/* Archived Quizzes Section Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <Archive className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-slate-900 dark:text-white">Archived Quizzes</h3>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {dashboard?.stats.archived_quizzes ?? 0}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Archived assessments with preserved student attempts, scores, and academic audit records.
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => navigate('/live-quiz-arena/admin/archived')}
            leftIcon={<Archive className="h-4 w-4" />}
          >
            View Archived Quizzes
          </Button>
        </div>
      </section>
    </div>
  );
};
