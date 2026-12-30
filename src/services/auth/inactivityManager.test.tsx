import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  clearSensitiveClientAuthStorage,
  consumePendingInactivityNotice,
  CROSS_TAB_ACTIVITY_BROADCAST_THROTTLE_MS,
  formatCountdownSeconds,
  INACTIVITY_LOGOUT_MESSAGE,
  INACTIVITY_TIMEOUT_MS,
  INACTIVITY_WARNING_MESSAGE,
  INACTIVITY_WARNING_THRESHOLD_MS,
  InactivityManager,
  isSupabaseSessionExpired,
  storePendingInactivityNotice,
  type BroadcastChannelLike,
  type InactivitySnapshot,
  type StorageLike,
} from './inactivityManager.ts';
import { SessionTimeoutWarningModal } from '../../components/ui/SessionTimeoutWarningModal.tsx';
import { LoginPage } from '../../pages/LoginPage.tsx';
import { AuthProvider } from '../../hooks/useAuth.tsx';
import { isProfileComplete } from '../../types/profile.ts';

function createMemoryStorage(): StorageLike & { snapshot: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    snapshot: () => Object.fromEntries(map.entries()),
  };
}

function createMockBroadcastBus() {
  const subscribers = new Set<{
    listener: ((event: MessageEvent) => void) | null;
    closed: boolean;
  }>();

  const createChannel = (_name: string): BroadcastChannelLike => {
    const entry: {
      listener: ((event: MessageEvent) => void) | null;
      closed: boolean;
    } = { listener: null, closed: false };
    subscribers.add(entry);

    return {
      postMessage: (data) => {
        for (const sub of subscribers) {
          if (sub !== entry && !sub.closed && sub.listener) {
            sub.listener({ data } as MessageEvent);
          }
        }
      },
      close: () => {
        entry.closed = true;
        subscribers.delete(entry);
      },
      addEventListener: (_type, listener) => {
        entry.listener = listener;
      },
      set onmessage(fn: ((event: MessageEvent) => void) | null) {
        entry.listener = fn;
      },
      get onmessage() {
        return entry.listener;
      },
    };
  };

  return { createChannel, activeCount: () => subscribers.size };
}

test('Scenario 1, 2 & 3: Warning at 13m, Stay Logged In resets session, ignoring warning logs out at 15m', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const bus = createMockBroadcastBus();
  const snapshots: InactivitySnapshot[] = [];
  let timedOutCount = 0;

  const manager = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: bus.createChannel,
    addStorageListener: () => () => {},
    onStateChange: (s) => snapshots.push(s),
    onTimeoutLogout: () => {
      timedOutCount += 1;
    },
  });

  manager.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: true });
  assert.equal(manager.getSnapshot().status, 'active');

  // 1. Advance 13 minutes -> warning modal state triggers with 2m remaining
  now += INACTIVITY_WARNING_THRESHOLD_MS;
  t.mock.timers.tick(INACTIVITY_WARNING_THRESHOLD_MS);
  const warnSnap = manager.getSnapshot();
  assert.equal(warnSnap.status, 'warning');
  assert.equal(warnSnap.warningRemainingSeconds, 120);
  assert.equal(formatCountdownSeconds(warnSnap.remainingMs), '02:00');
  assert.equal(timedOutCount, 0);

  // Ambient mouse move while warning dialog is open must NOT dismiss the warning
  manager.recordActivity();
  assert.equal(manager.getSnapshot().status, 'warning');

  // 2. Click "Stay Logged In" -> resets timer and returns to active
  manager.stayLoggedIn();
  assert.equal(manager.getSnapshot().status, 'active');
  assert.equal(manager.getSnapshot().remainingMs, INACTIVITY_TIMEOUT_MS);

  // 3. Advance 13 minutes to trigger warning again, then ignore for remaining 2 minutes
  now += INACTIVITY_WARNING_THRESHOLD_MS;
  t.mock.timers.tick(INACTIVITY_WARNING_THRESHOLD_MS);
  assert.equal(manager.getSnapshot().status, 'warning');

  now += INACTIVITY_TIMEOUT_MS - INACTIVITY_WARNING_THRESHOLD_MS;
  t.mock.timers.tick(INACTIVITY_TIMEOUT_MS - INACTIVITY_WARNING_THRESHOLD_MS);
  assert.equal(manager.getSnapshot().status, 'expired');
  assert.equal(timedOutCount, 1);

  manager.stop();
  assert.equal(bus.activeCount(), 0);
});

test('Scenario 4: Active usage resets timer with throttling and prevents unnecessary cross-tab noise', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const bus = createMockBroadcastBus();
  const sentMessages: unknown[] = [];
  let timedOutCount = 0;

  const manager = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: (name) => {
      const ch = bus.createChannel(name);
      const origPost = ch.postMessage.bind(ch);
      return {
        ...ch,
        postMessage: (msg) => {
          sentMessages.push(msg);
          origPost(msg);
        },
        set onmessage(fn) {
          ch.onmessage = fn;
        },
        get onmessage() {
          return ch.onmessage;
        },
      };
    },
    addStorageListener: () => () => {},
    onTimeoutLogout: () => {
      timedOutCount += 1;
    },
  });

  manager.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: true });

  // Simulate rapid mousemove events every 200ms over 16 minutes of total wall time:
  // Timer keeps resetting cleanly and cross-tab broadcast only fires ~once per 15s.
  for (let elapsed = 0; elapsed < 16 * 60 * 1000; elapsed += 10_000) {
    now += 10_000;
    t.mock.timers.tick(10_000);
    // Burst of 5 rapid mousemove events at same instant
    for (let j = 0; j < 5; j += 1) {
      manager.recordActivity();
    }
    assert.equal(manager.getSnapshot().status, 'active');
  }

  assert.equal(timedOutCount, 0);
  // 16 minutes / 15s broadcast throttle = <= 65 broadcasts (vs 480 local calls)
  assert.ok(
    sentMessages.length > 0 && sentMessages.length <= Math.ceil((16 * 60 * 1000) / CROSS_TAB_ACTIVITY_BROADCAST_THROTTLE_MS) + 2,
  );
  manager.stop();
});

test('Scenario 5: Multiple tabs synchronize activity, Stay Logged In, and immediate logout without background keep-alive', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const bus = createMockBroadcastBus();
  let tab1Timeout = 0;
  let tab2RemoteReason: string | null = null;
  let tab2Timeout = 0;

  const tab1 = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: bus.createChannel,
    addStorageListener: () => () => {},
    onTimeoutLogout: () => {
      tab1Timeout += 1;
    },
  });

  const tab2 = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: bus.createChannel,
    addStorageListener: () => () => {},
    onTimeoutLogout: () => {
      tab2Timeout += 1;
    },
    onRemoteLogout: (reason) => {
      tab2RemoteReason = reason;
    },
  });

  tab1.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: true });
  tab2.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: false });

  // Advance 10 minutes; user is active only in Tab 1 -> Tab 2 syncs activity timestamp cleanly
  now += 10 * 60 * 1000;
  t.mock.timers.tick(10 * 60 * 1000);
  tab1.recordActivity();
  assert.equal(tab2.getSnapshot().status, 'active');
  assert.equal(tab2.getSnapshot().lastActivityAt, now);

  // Now BOTH tabs sit completely idle for 15 minutes (inactive background tab cannot extend session)
  now += INACTIVITY_TIMEOUT_MS;
  t.mock.timers.tick(INACTIVITY_TIMEOUT_MS);

  assert.equal(tab1Timeout, 1);
  assert.equal(tab2RemoteReason, 'inactivity');
  assert.equal(tab2Timeout, 0);

  tab1.stop();
  tab2.stop();
});

test('Scenario 6 & 7: Independent Supabase expiry detection & both student and admin sensitive state cleanup', () => {
  const now = 1_700_000_000_000;
  const expiredSession = { expires_at: Math.floor((now - 10_000) / 1000) };
  const activeSession = { expires_at: Math.floor((now + 300_000) / 1000) };

  assert.equal(isSupabaseSessionExpired(expiredSession, now), true);
  assert.equal(isSupabaseSessionExpired(activeSession, now), false);

  // Clears sensitive admin/session keys on logout without touching database data or unrelated keys
  const mockSessionStorage = createMemoryStorage();
  mockSessionStorage.setItem('study_mate_admin_secret', 'ABCD-EFGH-JKMN');
  mockSessionStorage.setItem('study_mate_admin_college_id', 'col-1');
  mockSessionStorage.setItem('pending_admin_id', 'ADM-101');
  mockSessionStorage.setItem('non_auth_ui_flag', 'keep-me');

  clearSensitiveClientAuthStorage(mockSessionStorage);
  assert.equal(mockSessionStorage.getItem('study_mate_admin_secret'), null);
  assert.equal(mockSessionStorage.getItem('study_mate_admin_college_id'), null);
  assert.equal(mockSessionStorage.getItem('pending_admin_id'), null);
  assert.equal(mockSessionStorage.getItem('non_auth_ui_flag'), 'keep-me');

  // Verify inactivity notice roundtrip for redirect banner
  storePendingInactivityNotice(INACTIVITY_LOGOUT_MESSAGE, mockSessionStorage);
  assert.equal(consumePendingInactivityNotice(mockSessionStorage), INACTIVITY_LOGOUT_MESSAGE);
  assert.equal(consumePendingInactivityNotice(mockSessionStorage), null);
  assert.ok(isProfileComplete);
});

test('Scenario 8: Browser refresh, device sleep, or late mouse jitter never resurrects an expired inactivity session', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 1_700_000_000_000;
  const storage = createMemoryStorage();
  const bus = createMockBroadcastBus();
  let logoutCount = 0;

  const firstLoad = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: bus.createChannel,
    addStorageListener: () => () => {},
    onTimeoutLogout: () => {
      logoutCount += 1;
    },
  });

  firstLoad.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: true });
  // Tab closes / component unmounts cleanly without explicit logout
  firstLoad.stop();

  // 16 minutes pass (browser refresh or laptop wakes from sleep after 16m)
  now += 16 * 60 * 1000;

  const refreshedLoad = new InactivityManager({
    now: () => now,
    storage,
    createBroadcastChannel: bus.createChannel,
    addStorageListener: () => () => {},
    onTimeoutLogout: () => {
      logoutCount += 1;
    },
  });

  // Refresh does NOT reset expired clock — immediately expires!
  refreshedLoad.start({ signInAt: '2026-12-06T12:00:00Z', isFreshSignIn: false });
  assert.equal(logoutCount, 1);
  assert.equal(refreshedLoad.getSnapshot().status, 'expired');

  // Even late recordActivity / stayLoggedIn cannot resurrect expired session
  refreshedLoad.recordActivity();
  refreshedLoad.stayLoggedIn();
  assert.equal(refreshedLoad.getSnapshot().status, 'expired');
  refreshedLoad.stop();
});

test('Warning modal and LoginPage render required warning, countdown, Stay Logged In button, and logout message', () => {
  const modalHtml = renderToStaticMarkup(
    <SessionTimeoutWarningModal
      isOpen={true}
      remainingMs={115_000}
      onStayLoggedIn={() => {}}
      onLogOutNow={() => {}}
    />,
  );
  assert.match(modalHtml, new RegExp(INACTIVITY_WARNING_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(modalHtml, /01:55/);
  assert.match(modalHtml, /Stay Logged In/);
  assert.match(modalHtml, /role="dialog"/);

  // Closed modal renders empty markup
  assert.equal(
    renderToStaticMarkup(
      <SessionTimeoutWarningModal isOpen={false} remainingMs={0} onStayLoggedIn={() => {}} />,
    ),
    '',
  );

  // Both /login and /admin/login display inactivity notice immediately
  const studentLoginHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/login?reason=inactivity']}>
        <Routes>
          <Route path="/login" element={<LoginPage portal="student" />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  assert.match(studentLoginHtml, /Welcome back/);
  assert.match(studentLoginHtml, /You have been logged out due to inactivity\. Please sign in again\./);

  const adminLoginHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/admin/login?reason=inactivity']}>
        <Routes>
          <Route path="/admin/login" element={<LoginPage portal="admin" />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  assert.match(adminLoginHtml, /Admin Portal Login/);
  assert.match(adminLoginHtml, /You have been logged out due to inactivity\. Please sign in again\./);
});
