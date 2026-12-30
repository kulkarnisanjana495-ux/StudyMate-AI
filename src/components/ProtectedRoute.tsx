import { rememberDestination, clearDestination } from '../services/auth/returnTo';
import React from 'react';
import { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { isProfileComplete } from '../types/profile';
import { isSupabaseSessionExpired } from '../services/auth/inactivityManager';
import { verifyAdminAccountSession } from '../services/auth/adminAuthService';

export interface ProtectedRouteProps {
  children: React.ReactNode;
  allowIncomplete?: boolean;
  loginPath?: string;
  portal?: 'student' | 'admin';
  allowAdminSetup?: boolean;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  allowIncomplete = false,
  loginPath,
  portal = 'student',
  allowAdminSetup = false,
}) => {
  const { user, session, profile, loading } = useAuth();
  const location = useLocation();
  const [adminAccess, setAdminAccess] = useState<'checking' | 'allowed' | 'denied'>('checking');
  const [adminAccessUserId, setAdminAccessUserId] = useState<string | null>(null);

  useEffect(() => {
    if (portal !== 'admin' || !user || !session || isSupabaseSessionExpired(session)) return;
    if (user.app_metadata?.account_role !== 'admin') return;
    if (allowAdminSetup) {
      const eligible = user.app_metadata?.account_role === 'admin' && Boolean(user.email_confirmed_at);
      setAdminAccessUserId(user.id);
      setAdminAccess(eligible ? 'allowed' : 'denied');
      return;
    }
    let active = true;
    setAdminAccess('checking');
    setAdminAccessUserId(user.id);
    verifyAdminAccountSession()
      .then(() => { if (active) setAdminAccess('allowed'); })
      .catch(() => { if (active) setAdminAccess('denied'); });
    return () => { active = false; };
  }, [portal, allowAdminSetup, user?.id, user?.app_metadata?.account_role, session?.access_token]);
  const adminAccessForUser = adminAccessUserId === user?.id ? adminAccess : 'checking';

  const effectiveLoginPath = loginPath || (portal === 'admin' ? '/admin/login' : '/login');

  useEffect(() => {
    if (loading || allowAdminSetup || location.pathname === '/complete-profile') return;
    const signedIn = user && session && !isSupabaseSessionExpired(session);
    if (signedIn && portal === 'admin' && adminAccessForUser === 'checking') return;
    if (!signedIn || !user.email_confirmed_at ||
        (portal === 'admin' ? adminAccessForUser === 'denied' : !allowIncomplete && !isProfileComplete(profile))) {
      rememberDestination(portal, location.pathname + location.search + location.hash);
    } else {
      clearDestination(portal);
    }
  }, [loading, allowAdminSetup, location, user, session, portal, profile, allowIncomplete, adminAccessForUser]);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600 mb-3" />
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
          {portal === 'admin' ? 'Verifying admin session...' : 'Verifying student session...'}
        </p>
      </div>
    );
  }

  if (!user || !session || isSupabaseSessionExpired(session)) {
    return <Navigate to={effectiveLoginPath} state={{ from: location }} replace />;
  }

  if (portal === 'admin' && user.app_metadata?.account_role !== 'admin') {
    return <Navigate to="/dashboard" replace />;
  }

  if (portal === 'admin' && adminAccessForUser === 'checking') {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 text-center">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600 mb-3" />
        <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">Verifying admin account...</p>
      </div>
    );
  }
  if (portal === 'admin' && adminAccessForUser === 'denied') {
    return <Navigate
      to={effectiveLoginPath}
      state={{ from: location, adminAuthReason: 'secret_verification_required' }}
      replace
    />;
  }

  // Actively reject mismatched account roles
  const isRegisteredAdmin = user.app_metadata?.account_role === 'admin' && adminAccessForUser === 'allowed';

  if (portal === 'student' && user.app_metadata?.account_role === 'admin') {
    // Administrator account attempting to access student protected routes
    if (location.pathname === '/profile' || location.pathname === '/complete-profile') {
      return <Navigate to="/live-quiz-arena/admin/profile" replace />;
    }
    return <Navigate to="/live-quiz-arena/admin" replace />;
  }

  if (portal === 'admin' && !isRegisteredAdmin) {
    // Student account attempting to access administrator protected routes
    return <Navigate to="/dashboard" replace />;
  }

  const isEmailUnconfirmed =
    !user.email_confirmed_at;

  if (isEmailUnconfirmed) {
    const verifyPath = portal === 'admin'
      ? `/auth/verify-email?email=${encodeURIComponent(user.email || '')}&admin=true`
      : `/auth/verify-email?email=${encodeURIComponent(user.email || '')}`;
    return <Navigate to={verifyPath} replace />;
  }

  // If student profile is incomplete and route does not allow incomplete profile,
  // redirect them to /complete-profile
  if (portal === 'student' && !allowIncomplete && !isProfileComplete(profile) && location.pathname !== '/complete-profile') {
    return <Navigate to="/complete-profile" replace />;
  }

  return <>{children}</>;
};
