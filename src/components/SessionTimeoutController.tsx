import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabase';
import {
  INACTIVITY_LOGOUT_MESSAGE,
  INACTIVITY_TIMEOUT_MS,
  InactivityManager,
  isSupabaseSessionExpired,
  type InactivitySnapshot,
  type LogoutReason,
} from '../services/auth/inactivityManager';
import { SessionTimeoutWarningModal } from './ui/SessionTimeoutWarningModal';

const SESSION_RECHECK_MIN_INTERVAL_MS = 30_000;

export const SessionTimeoutController: React.FC = () => {
  const { user, session, signOut, sessionSignInNonce } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [snapshot, setSnapshot] = useState<InactivitySnapshot>({
    status: 'idle',
    lastActivityAt: 0,
    remainingMs: INACTIVITY_TIMEOUT_MS,
    warningRemainingSeconds: Math.ceil(INACTIVITY_TIMEOUT_MS / 1000),
  });
  const [loggingOut, setLoggingOut] = useState(false);

  const managerRef = useRef<InactivityManager | null>(null);
  const locationPathRef = useRef(location.pathname);
  const userRef = useRef(user);
  const lastSessionCheckRef = useRef(0);
  const logoutInProgressRef = useRef(false);
  const consumedSignInNonceRef = useRef(0);

  const userId = user?.id ?? null;
  const lastSignInAt = user?.last_sign_in_at ?? null;
  const sessionExpiresAt = session?.expires_at ?? null;
  const hasAuthenticatedSession = Boolean(userId && session);

  useEffect(() => {
    locationPathRef.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const resolveLoginDestination = useCallback((reason: LogoutReason): string => {
    const currentUser = userRef.current;
    const isAdminUser =
      currentUser?.user_metadata?.role === 'admin' ||
      Boolean(currentUser?.user_metadata?.admin_id) ||
      currentUser?.user_metadata?.secret_setup_completed === true ||
      locationPathRef.current.startsWith('/live-quiz-arena/admin') ||
      locationPathRef.current.startsWith('/admin');
    const basePath = isAdminUser ? '/admin/login' : '/login';
    return reason === 'inactivity' ? `${basePath}?reason=inactivity` : basePath;
  }, []);

  const performAutoLogout = useCallback(
    async (reason: LogoutReason, skipRemote = false) => {
      if (logoutInProgressRef.current) return;
      logoutInProgressRef.current = true;
      setLoggingOut(true);
      const targetPath = resolveLoginDestination(reason);
      try {
        await signOut({ reason, skipRemote });
      } finally {
        setLoggingOut(false);
        logoutInProgressRef.current = false;
        navigate(targetPath, {
          replace: true,
          state:
            reason === 'inactivity'
              ? { reason: 'inactivity', inactivityMessage: INACTIVITY_LOGOUT_MESSAGE }
              : undefined,
        });
      }
    },
    [navigate, resolveLoginDestination, signOut],
  );

  const verifyLiveSession = useCallback(
    async (force = false) => {
      const now = Date.now();
      if (!force && now - lastSessionCheckRef.current < SESSION_RECHECK_MIN_INTERVAL_MS) {
        return;
      }
      lastSessionCheckRef.current = now;
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data?.session || isSupabaseSessionExpired(data.session)) {
          await performAutoLogout('session_expired', true);
          return;
        }
        const { data: userData, error: userErr } = await supabase.auth.getUser();
        if (userErr || !userData?.user) {
          await performAutoLogout('session_expired', true);
        }
      } catch {
        // Offline recovery check happens on 'online' and on local inactivity clock
      }
    },
    [performAutoLogout],
  );

  useEffect(() => {
    if (!hasAuthenticatedSession) {
      if (managerRef.current) {
        managerRef.current.stop();
        managerRef.current = null;
      }
      setSnapshot({
        status: 'idle',
        lastActivityAt: 0,
        remainingMs: INACTIVITY_TIMEOUT_MS,
        warningRemainingSeconds: Math.ceil(INACTIVITY_TIMEOUT_MS / 1000),
      });
      return;
    }

    logoutInProgressRef.current = false;

    if (sessionExpiresAt !== null && isSupabaseSessionExpired({ expires_at: sessionExpiresAt })) {
      void performAutoLogout('session_expired', true);
      return;
    }

    const manager = new InactivityManager({
      onStateChange: (next) => setSnapshot(next),
      onTimeoutLogout: () => performAutoLogout('inactivity', false),
      onRemoteLogout: (reason) => performAutoLogout(reason, true),
    });
    managerRef.current = manager;

    const isFreshSignIn =
      sessionSignInNonce > 0 && consumedSignInNonceRef.current !== sessionSignInNonce;
    if (isFreshSignIn) {
      consumedSignInNonceRef.current = sessionSignInNonce;
    }

    manager.start({
      signInAt: lastSignInAt,
      isFreshSignIn,
    });

    const handleActivity = () => {
      manager.recordActivity();
    };

    const handleVisibilityOrWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      const next = manager.evaluateNow();
      if (next.status !== 'expired') {
        void verifyLiveSession(false);
      }
    };

    const handleOnline = () => {
      const next = manager.evaluateNow();
      if (next.status !== 'expired') {
        void verifyLiveSession(true);
      }
    };

    const passiveOptions: AddEventListenerOptions = { passive: true };
    const capturePassiveOptions: AddEventListenerOptions = { passive: true, capture: true };

    window.addEventListener('mousemove', handleActivity, passiveOptions);
    window.addEventListener('keydown', handleActivity, passiveOptions);
    window.addEventListener('mousedown', handleActivity, passiveOptions);
    window.addEventListener('click', handleActivity, passiveOptions);
    window.addEventListener('touchstart', handleActivity, passiveOptions);
    window.addEventListener('touchmove', handleActivity, passiveOptions);
    window.addEventListener('scroll', handleActivity, capturePassiveOptions);
    window.addEventListener('focus', handleVisibilityOrWake, passiveOptions);
    window.addEventListener('online', handleOnline, passiveOptions);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityOrWake);
    }

    return () => {
      window.removeEventListener('mousemove', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('mousedown', handleActivity);
      window.removeEventListener('click', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      window.removeEventListener('touchmove', handleActivity);
      window.removeEventListener('scroll', handleActivity, capturePassiveOptions);
      window.removeEventListener('focus', handleVisibilityOrWake);
      window.removeEventListener('online', handleOnline);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityOrWake);
      }
      manager.stop();
      if (managerRef.current === manager) {
        managerRef.current = null;
      }
    };
  }, [
    hasAuthenticatedSession,
    userId,
    lastSignInAt,
    sessionSignInNonce,
    performAutoLogout,
    verifyLiveSession,
  ]);

  // Separate Supabase token expiry guard so TOKEN_REFRESHED resets only the expiry check
  useEffect(() => {
    if (!hasAuthenticatedSession || sessionExpiresAt === null) return;
    if (isSupabaseSessionExpired({ expires_at: sessionExpiresAt })) {
      void performAutoLogout('session_expired', true);
      return;
    }
    const msUntilExpiryCheck = Math.max(1000, sessionExpiresAt * 1000 - Date.now() + 6000);
    const timer = setTimeout(() => {
      void verifyLiveSession(true);
    }, msUntilExpiryCheck);
    return () => clearTimeout(timer);
  }, [hasAuthenticatedSession, sessionExpiresAt, performAutoLogout, verifyLiveSession]);

  const handleStayLoggedIn = useCallback(() => {
    managerRef.current?.stayLoggedIn();
  }, []);

  const handleLogOutNow = useCallback(() => {
    managerRef.current?.notifyManualLogout();
    void performAutoLogout('manual', false);
  }, [performAutoLogout]);

  if (!user || !session) return null;

  return (
    <SessionTimeoutWarningModal
      isOpen={snapshot.status === 'warning'}
      remainingMs={snapshot.remainingMs}
      onStayLoggedIn={handleStayLoggedIn}
      onLogOutNow={handleLogOutNow}
      isBusy={loggingOut}
    />
  );
};
