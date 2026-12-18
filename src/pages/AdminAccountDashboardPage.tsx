import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { Button } from '../components/ui/Button';

export const AdminAccountDashboardPage: React.FC = () => {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const fullName = typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '';

  const handleSignOut = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  return (
    <main className="mx-auto max-w-4xl px-4 py-12 sm:px-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-9">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <h1 className="mt-5 text-2xl font-bold text-slate-900 dark:text-white">
          Admin Dashboard{fullName ? ` — ${fullName}` : ''}
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          You are signed in to your verified administrator account.
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          <Link to="/live-quiz-arena/admin">
            <Button type="button" rightIcon={<ArrowRight className="h-4 w-4" />}>
              Open Live Quiz Arena
            </Button>
          </Link>
          <Button type="button" variant="outline" onClick={() => void handleSignOut()}>
            Sign out
          </Button>
        </div>
      </div>
    </main>
  );
};
