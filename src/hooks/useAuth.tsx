import {startReminders} from '../lib/reminderScheduler';
import { disconnectDevice, syncDeviceOwner } from '../lib/studyPush';
import React, { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import {
  supabase,
  isSupabaseConfigured,
  subscribeToConfigChanges,
} from '../lib/supabase';
import { fetchProfile } from '../services/profile/profileService';
import {
  broadcastCrossTabLogout,
  clearPersistedInactivityClock,
  clearSensitiveClientAuthStorage,
  isSupabaseSessionExpired,
  storePendingInactivityNotice,
  type LogoutReason,
} from '../services/auth/inactivityManager';
import type { User, Session, AuthState } from '../types/auth';
import type { Profile } from '../types/profile';

export interface SignOutOptions {
  reason?: LogoutReason;
  skipRemote?: boolean;
  scope?: 'local' | 'global';
}

interface AuthContextType extends AuthState {
  refreshProfile: () => Promise<void>;
  signOut: (options?: SignOutOptions) => Promise<void>;
  passwordRecoveryActive: boolean;
  clearPasswordRecoveryFlag: () => void;
  sessionSignInNonce: number;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isConfigured, setIsConfigured] = useState<boolean>(isSupabaseConfigured());
  const [passwordRecoveryActive, setPasswordRecoveryActive] = useState<boolean>(false);
  const reminderUser = passwordRecoveryActive || user?.app_metadata?.account_role === 'admin' ? undefined : user?.id;
  useEffect(() => {
    if (loading || !isConfigured) return;
    void syncDeviceOwner(reminderUser).catch(() => {});
    if (reminderUser) return startReminders(reminderUser);
  }, [loading, isConfigured, reminderUser]);

  const [error, setError] = useState<string | null>(null);
  const [sessionSignInNonce, setSessionSignInNonce] = useState<number>(0);
  const activeUserIdRef = useRef<string | null>(null);

  // Local session storage can outlive a deleted account. Recheck when the
  // tab returns, without discarding a newer login or logging out on outages.
  useEffect(() => {
    if (!user?.id || !isConfigured) return;
    let checking = false;
    let active = true;
    const revalidate = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const {error} = await supabase.auth.getUser();
        if (active && activeUserIdRef.current === user.id &&
            (error?.code === 'user_not_found' || error?.code === 'session_not_found')) {
          await supabase.auth.signOut({scope:'local'});
        }
      } catch { /* Temporary connectivity loss is not revocation. */ }
      finally { checking = false; }
    };
    document.addEventListener('visibilitychange', revalidate);
    return () => {active = false; document.removeEventListener('visibilitychange', revalidate);};
  }, [user?.id, isConfigured, session?.access_token]);

  const loadProfileForUser = useCallback(async (currentUser: User | null | undefined) => {
    if (!currentUser?.id) return;

    try {
      // Admin accounts do not have student-specific profiles (USN, year of study, etc.)
      const isAdmin = currentUser.app_metadata?.account_role === 'admin';
      if (isAdmin) {
        const metaName =
          currentUser.user_metadata?.full_name ||
          currentUser.user_metadata?.name ||
          (currentUser.email ? currentUser.email.split('@')[0] : 'Administrator');

        setProfile({
          id: currentUser.id,
          name: metaName,
          college_name: currentUser.user_metadata?.college_name || null,
          college_id: currentUser.user_metadata?.college_id || null,
          year_of_study: null,
          semester: null,
          email: currentUser.email || null,
          avatar_url: null,
        });
        return;
      }

      const fetched = await fetchProfile(currentUser.id);
      if (activeUserIdRef.current !== currentUser.id) return;
      if (fetched) {
        setProfile(fetched);
      } else {
        // Fallback profile if database trigger is slightly delayed
        const metaName =
          currentUser.user_metadata?.full_name ||
          currentUser.user_metadata?.name ||
          (currentUser.email ? currentUser.email.split('@')[0] : 'Student');

        setProfile({
          id: currentUser.id,
          name: metaName,
          college_name: null,
          year_of_study: null,
          semester: null,
          email: currentUser.email || null,
          avatar_url: null,
        });

        // Retry profile fetch after 1.5s in case DB trigger is asynchronous
        setTimeout(async () => {
          if (currentUser?.id && currentUser.app_metadata?.account_role !== 'admin') {
            const recheck = await fetchProfile(currentUser.id);
            if (recheck && activeUserIdRef.current === currentUser.id) setProfile(recheck);
          }
        }, 1500);
      }
    } catch (err) {
      console.error('Failed to load profile:', err);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user?.id) return;
    try {
      if (user.app_metadata?.account_role === 'admin') {
        const metaName =
          user.user_metadata?.full_name ||
          user.user_metadata?.name ||
          (user.email ? user.email.split('@')[0] : 'Administrator');

        setProfile({
          id: user.id,
          name: metaName,
          college_name: user.user_metadata?.college_name || null,
          college_id: user.user_metadata?.college_id || null,
          year_of_study: null,
          semester: null,
          email: user.email || null,
          avatar_url: null,
        });
        return;
      }

      const updated = await fetchProfile(user.id);
      if (updated) {
        setProfile(updated);
      }
    } catch (err) {
      console.error('Failed to refresh profile:', err);
    }
  }, [user]);

  // Handle configuration changes & init
  useEffect(() => {
    const unsubscribeConfig = subscribeToConfigChanges((configured) => {
      setIsConfigured(configured);
    });

    return () => {
      unsubscribeConfig();
    };
  }, []);

  // Listen to Supabase auth events
  useEffect(() => {
    let isMounted = true;
    let revision = 0;

    async function initAuth() {
      setLoading(true);
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) {
          if (isMounted) setError(sessionError?.message || 'Session error');
        }

        let currentSession = data?.session ?? null;
        if (currentSession && isSupabaseSessionExpired(currentSession)) {
          try {
            const refreshed = await supabase.auth.refreshSession();
            if (!refreshed.error && refreshed.data?.session && !isSupabaseSessionExpired(refreshed.data.session)) {
              currentSession = refreshed.data.session;
            } else {
              await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
              clearSensitiveClientAuthStorage();
              clearPersistedInactivityClock();
              currentSession = null;
            }
          } catch {
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
            clearSensitiveClientAuthStorage();
            clearPersistedInactivityClock();
            currentSession = null;
          }
        }

        if (!isMounted || revision !== 0) return;
        if (isMounted) {
          activeUserIdRef.current = currentSession?.user?.id ?? null;
          setSession(currentSession);
          setUser(currentSession?.user ?? null);
        }

        if (currentSession?.user) {
          await loadProfileForUser(currentSession.user);
        } else {
          if (isMounted) setProfile(null);
        }
      } catch (err) {
        console.error('Auth initialization error:', err);
        if (isMounted) setError('Failed to initialize session');
      } finally {
        if (isMounted && revision === 0) setLoading(false);
      }
    }

    initAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (!isMounted) return;

      // getSession owns initialization until its profile lookup settles.
      if (event === 'INITIAL_SESSION') return;
      const current = ++revision;
      const safeSession = newSession ?? null;
      const previousUserId = activeUserIdRef.current;
      activeUserIdRef.current = safeSession?.user?.id ?? null;

      setSession(safeSession);
      setUser(safeSession?.user ?? null);

      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryActive(true);
      }

      if (event === 'SIGNED_OUT') {
        clearSensitiveClientAuthStorage();
        setProfile(null);
        setPasswordRecoveryActive(false);
      }
      if (!safeSession?.user) {
        setLoading(false);
        return;
      }
      if (previousUserId !== safeSession.user.id) {
        setProfile(null);
        setLoading(true);
        if (event === 'SIGNED_IN') setSessionSignInNonce((prev) => prev + 1);
      }
      // Release the Supabase auth lock before fetching an authenticated profile.
      void Promise.resolve().then(async () => {
        if (!isMounted || revision !== current) return;
        await loadProfileForUser(safeSession.user);
        if (isMounted && revision === current) setLoading(false);
      });
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [loadProfileForUser, isConfigured]);

  const signOut = useCallback(async (options?: SignOutOptions) => {
    try {
      const owner = activeUserIdRef.current;
      if (owner) {
        // Notification cleanup must never block session revocation indefinitely.
        await Promise.race([disconnectDevice(owner).catch(() => {}), new Promise(resolve => setTimeout(resolve, 1500))]);
      }
      if (!options?.skipRemote) {
        const { error: signOutError } = await supabase.auth.signOut({ scope: options?.scope ?? 'local' });
        if (signOutError) {
          await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        }
      } else {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      }
    } catch (err) {
      console.error('Sign out error:', err);
      await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    } finally {
      activeUserIdRef.current = null;
      clearSensitiveClientAuthStorage();
      clearPersistedInactivityClock();
      if (options?.reason === 'inactivity') {
        storePendingInactivityNotice();
      }
      if (!options?.skipRemote) {
        broadcastCrossTabLogout(options?.reason ?? 'manual');
      }
      setUser(null);
      setSession(null);
      setProfile(null);
      setPasswordRecoveryActive(false);
    }
  }, []);

  const clearPasswordRecoveryFlag = useCallback(() => {
    setPasswordRecoveryActive(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        loading,
        isConfigured,
        error,
        refreshProfile,
        signOut,
        passwordRecoveryActive,
        clearPasswordRecoveryFlag,
        sessionSignInNonce,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
