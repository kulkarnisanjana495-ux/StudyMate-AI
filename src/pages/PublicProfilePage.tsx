import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, GraduationCap, Loader2, MapPin, Layers, UserRound } from 'lucide-react';
import { Alert } from '../components/ui/Alert';
import { ProfileAvatar } from '../components/ProfileAvatar';
import { useAuth } from '../hooks/useAuth';
import { fetchPublicProfile } from '../services/profile/profileService';
import type { PublicProfile } from '../types/profile';

export const PublicProfilePage: React.FC = () => {
  const { userId = '' } = useParams<{ userId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    setProfile(null);
    fetchPublicProfile(userId)
      .then((result) => { if (current) setProfile(result); })
      .catch((err: unknown) => {
        if (current) setError(err instanceof Error ? err.message : 'Profile could not be loaded.');
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [userId, user?.id]);

  const backButton = <button type="button" onClick={() => navigate('/dashboard')} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-400"><ArrowLeft className="h-4 w-4" />Back to dashboard</button>;

  if (loading) return <main className="mx-auto max-w-3xl space-y-5">{backButton}<div className="min-h-[35vh] flex items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="w-5 h-5 animate-spin text-indigo-500" />Loading profile…</div></main>;
  if (error) return <main className="mx-auto max-w-3xl space-y-5">{backButton}<Alert variant="error" title="Profile unavailable">{error}</Alert></main>;
  if (!profile) return <main className="mx-auto max-w-3xl space-y-5">{backButton}<Alert variant="info" title="Profile not found">This student profile is unavailable.</Alert></main>;

  const fields = [
    { label: 'College', value: profile.college_name, icon: MapPin },
    { label: 'Year of study', value: profile.year_of_study, icon: GraduationCap },
    { label: 'Semester', value: profile.semester, icon: Layers },
  ].filter(({ value }) => typeof value === 'string' && value.trim().length > 0);

  return <main className="max-w-3xl mx-auto space-y-6">
    {backButton}
    <header className="rounded-3xl bg-gradient-to-r from-indigo-900 via-indigo-950 to-slate-900 p-7 sm:p-10 text-white flex flex-col sm:flex-row items-center sm:items-end gap-5">
      <ProfileAvatar name={profile.name} avatarUrl={profile.avatar_url} size="xl" className="border-2 border-white/30" />
      <div className="text-center sm:text-left">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-indigo-300/20 bg-indigo-400/10 px-3 py-1 text-xs text-indigo-200"><UserRound className="w-3.5 h-3.5" /> Student profile</div>
        <h1 className="mt-2 text-2xl font-extrabold">{profile.name || 'Student'}</h1>
      </div>
    </header>

    {fields.length > 0 ? <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      {fields.map(({ label, value, icon: Icon }) => <article key={label} className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400"><Icon className="w-4 h-4 text-indigo-500" />{label}</div>
        <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-200">{value}</p>
      </article>)}
    </section> : <section className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">This student has not added academic details yet.</section>}
  </main>;
};
