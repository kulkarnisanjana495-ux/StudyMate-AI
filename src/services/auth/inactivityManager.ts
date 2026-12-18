export const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
export const INACTIVITY_WARNING_THRESHOLD_MS = 13 * 60 * 1000;
export const INACTIVITY_WARNING_LEAD_TIME_MS =
  INACTIVITY_TIMEOUT_MS - INACTIVITY_WARNING_THRESHOLD_MS;
export const LOCAL_ACTIVITY_THROTTLE_MS = 1000;
export const CROSS_TAB_ACTIVITY_BROADCAST_THROTTLE_MS = 15_000;

export const INACTIVITY_WARNING_MESSAGE =
  'You have been inactive for a while. Your session will expire in 2 minutes for security reasons.';
export const INACTIVITY_LOGOUT_MESSAGE =
  'You have been logged out due to inactivity. Please sign in again.';

export const INACTIVITY_ACTIVITY_STORAGE_KEY = 'studymate_inactivity_clock';
export const INACTIVITY_SYNC_STORAGE_KEY = 'studymate_inactivity_sync';
export const INACTIVITY_LOGOUT_NOTICE_SESSION_KEY = 'studymate_inactivity_logout_notice';
export const INACTIVITY_BROADCAST_CHANNEL_NAME = 'studymate_session_inactivity';

export type InactivityStatus = 'idle' | 'active' | 'warning' | 'expired';
export type LogoutReason = 'inactivity' | 'manual' | 'session_expired';

export interface InactivitySnapshot {
  status: InactivityStatus;
  lastActivityAt: number;
  remainingMs: number;
  warningRemainingSeconds: number;
}

export interface PersistedInactivityClock {
  lastActivityAt: number;
  signInAt: string | null;
}

export interface CrossTabInactivityMessage {
  id: string;
  type: 'activity' | 'stay_logged_in' | 'logout';
  lastActivityAt?: number;
  reason?: LogoutReason;
  sentAt: number;
}

export interface BroadcastChannelLike {
  postMessage: (message: unknown) => void;
  close: () => void;
  addEventListener?: (type: 'message', listener: (event: MessageEvent) => void) => void;
  removeEventListener?: (type: 'message', listener: (event: MessageEvent) => void) => void;
  onmessage: ((event: MessageEvent) => void) | null;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface InactivityManagerOptions {
  timeoutMs?: number;
  warningThresholdMs?: number;
  activityThrottleMs?: number;
  broadcastThrottleMs?: number;
  now?: () => number;
  storage?: StorageLike | null;
  createBroadcastChannel?: ((name: string) => BroadcastChannelLike | null) | null;
  addStorageListener?: ((listener: (event: StorageEvent) => void) => () => void) | null;
  onStateChange?: (snapshot: InactivitySnapshot) => void;
  onTimeoutLogout?: () => void | Promise<void>;
  onRemoteLogout?: (reason: LogoutReason) => void | Promise<void>;
}

const SENSITIVE_SESSION_KEYS = [
  'study_mate_admin_secret',
  'study_mate_admin_college_id',
  'study_mate_admin_college_name',
  'pending_admin_id',
  'pending_admin_email',
  'pending_admin_name',
  'pending_admin_department',
  'pending_admin_college_name',
  'pending_admin_college_id',
  'pending_admin_invitation',
  'last_known_admin_id',
  'last_known_admin_email',
];

export function formatCountdownSeconds(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function isSupabaseSessionExpired(
  session: { expires_at?: number | null } | null | undefined,
  nowMs = Date.now(),
  graceMs = 5000,
): boolean {
  if (!session || typeof session.expires_at !== 'number' || !Number.isFinite(session.expires_at)) {
    return false;
  }
  return nowMs >= session.expires_at * 1000 + graceMs;
}

export function clearSensitiveClientAuthStorage(
  sessionStore: StorageLike | null | undefined = getDefaultSessionStorage(),
): void {
  if (!sessionStore) return;
  for (const key of SENSITIVE_SESSION_KEYS) {
    try {
      sessionStore.removeItem(key);
    } catch {
      // Ignore storage access restrictions
    }
  }
}

export function clearPersistedInactivityClock(
  storage: StorageLike | null | undefined = getDefaultLocalStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(INACTIVITY_ACTIVITY_STORAGE_KEY);
  } catch {
    // Ignore storage access restrictions
  }
}

export function broadcastCrossTabLogout(
  reason: LogoutReason = 'manual',
  options?: {
    storage?: StorageLike | null;
    createBroadcastChannel?: (name: string) => BroadcastChannelLike | null;
    now?: number;
  },
): void {
  const sentAt = options?.now ?? Date.now();
  const payload: CrossTabInactivityMessage = {
    id: `auth-${Math.random().toString(36).slice(2, 8)}`,
    type: 'logout',
    reason,
    sentAt,
  };
  const channelFactory = options?.createBroadcastChannel ?? defaultBroadcastChannelFactory;
  const channel = channelFactory(INACTIVITY_BROADCAST_CHANNEL_NAME);
  if (channel) {
    try {
      channel.postMessage(payload);
      channel.close();
    } catch {
      // Ignore channel errors
    }
  }
  const storage = options?.storage === undefined ? getDefaultLocalStorage() : options.storage;
  if (storage) {
    try {
      storage.setItem(INACTIVITY_SYNC_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage errors
    }
  }
}

export function storePendingInactivityNotice(
  message = INACTIVITY_LOGOUT_MESSAGE,
  sessionStore: StorageLike | null | undefined = getDefaultSessionStorage(),
): void {
  if (!sessionStore) return;
  try {
    sessionStore.setItem(INACTIVITY_LOGOUT_NOTICE_SESSION_KEY, message);
  } catch {
    // Ignore storage access restrictions
  }
}

export function consumePendingInactivityNotice(
  sessionStore: StorageLike | null | undefined = getDefaultSessionStorage(),
): string | null {
  if (!sessionStore) return null;
  try {
    const value = sessionStore.getItem(INACTIVITY_LOGOUT_NOTICE_SESSION_KEY);
    if (value) {
      sessionStore.removeItem(INACTIVITY_LOGOUT_NOTICE_SESSION_KEY);
      return value;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null;
}

function getDefaultLocalStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function getDefaultSessionStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function defaultBroadcastChannelFactory(name: string): BroadcastChannelLike | null {
  try {
    if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
      return new window.BroadcastChannel(name) as unknown as BroadcastChannelLike;
    }
  } catch {
    // Fallback to storage events
  }
  return null;
}

function defaultAddStorageListener(
  listener: (event: StorageEvent) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

function parseClockPayload(raw: string | null): PersistedInactivityClock | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedInactivityClock>;
    if (
      typeof parsed?.lastActivityAt === 'number' &&
      Number.isFinite(parsed.lastActivityAt) &&
      parsed.lastActivityAt > 0
    ) {
      return {
        lastActivityAt: parsed.lastActivityAt,
        signInAt: typeof parsed.signInAt === 'string' ? parsed.signInAt : null,
      };
    }
  } catch {
    // Ignore malformed persisted data
  }
  return null;
}

function parseCrossTabMessage(raw: unknown): CrossTabInactivityMessage | null {
  if (!raw) return null;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const msg = parsed as Partial<CrossTabInactivityMessage>;
  if (
    (msg.type !== 'activity' && msg.type !== 'stay_logged_in' && msg.type !== 'logout') ||
    typeof msg.sentAt !== 'number'
  ) {
    return null;
  }
  return {
    id: typeof msg.id === 'string' ? msg.id : '',
    type: msg.type,
    lastActivityAt:
      typeof msg.lastActivityAt === 'number' && Number.isFinite(msg.lastActivityAt)
        ? msg.lastActivityAt
        : undefined,
    reason: msg.reason,
    sentAt: msg.sentAt,
  };
}

export class InactivityManager {
  private readonly timeoutMs: number;
  private readonly warningThresholdMs: number;
  private readonly activityThrottleMs: number;
  private readonly broadcastThrottleMs: number;
  private readonly now: () => number;
  private readonly storage: StorageLike | null;
  private readonly createBroadcastChannel: (name: string) => BroadcastChannelLike | null;
  private readonly addStorageListener: (listener: (event: StorageEvent) => void) => () => void;
  private readonly onStateChange?: (snapshot: InactivitySnapshot) => void;
  private readonly onTimeoutLogout?: () => void | Promise<void>;
  private readonly onRemoteLogout?: (reason: LogoutReason) => void | Promise<void>;

  private readonly tabId: string;
  private started = false;
  private status: InactivityStatus = 'idle';
  private lastActivityAt = 0;
  private lastLocalRecordAt = 0;
  private lastBroadcastAt = 0;
  private signInAt: string | null = null;
  private logoutDispatched = false;

  private milestoneTimer: ReturnType<typeof setTimeout> | null = null;
  private countdownInterval: ReturnType<typeof setInterval> | null = null;
  private channel: BroadcastChannelLike | null = null;
  private removeStorageListener: (() => void) | null = null;

  constructor(options: InactivityManagerOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? INACTIVITY_TIMEOUT_MS;
    this.warningThresholdMs = Math.min(
      options.warningThresholdMs ?? INACTIVITY_WARNING_THRESHOLD_MS,
      this.timeoutMs,
    );
    this.activityThrottleMs = options.activityThrottleMs ?? LOCAL_ACTIVITY_THROTTLE_MS;
    this.broadcastThrottleMs =
      options.broadcastThrottleMs ?? CROSS_TAB_ACTIVITY_BROADCAST_THROTTLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.storage =
      options.storage === undefined ? getDefaultLocalStorage() : options.storage;
    this.createBroadcastChannel =
      options.createBroadcastChannel === undefined
        ? defaultBroadcastChannelFactory
        : (options.createBroadcastChannel ?? (() => null));
    this.addStorageListener =
      options.addStorageListener === undefined
        ? defaultAddStorageListener
        : (options.addStorageListener ?? (() => () => {}));
    this.onStateChange = options.onStateChange;
    this.onTimeoutLogout = options.onTimeoutLogout;
    this.onRemoteLogout = options.onRemoteLogout;
    this.tabId = `tab-${Math.random().toString(36).slice(2, 10)}`;
  }

  public start(sessionContext: { signInAt?: string | null; isFreshSignIn?: boolean } = {}): void {
    const currentNow = this.now();
    this.clearTimers();
    this.teardownCrossTabSync();

    this.started = true;
    this.logoutDispatched = false;
    this.signInAt = sessionContext.signInAt ?? null;
    this.lastLocalRecordAt = 0;
    this.lastBroadcastAt = 0;

    const persisted = parseClockPayload(
      this.storage?.getItem(INACTIVITY_ACTIVITY_STORAGE_KEY) ?? null,
    );

    const matchesExistingSession =
      Boolean(persisted) &&
      !sessionContext.isFreshSignIn &&
      (!persisted!.signInAt || !this.signInAt || persisted!.signInAt === this.signInAt);

    if (matchesExistingSession && persisted) {
      this.lastActivityAt = Math.min(persisted.lastActivityAt, currentNow);
      this.signInAt = this.signInAt ?? persisted.signInAt;
    } else {
      this.lastActivityAt = currentNow;
      this.persistClock();
    }

    this.setupCrossTabSync();
    this.evaluateNow();
  }

  public stop(): void {
    this.started = false;
    this.status = 'idle';
    this.logoutDispatched = false;
    this.clearTimers();
    this.teardownCrossTabSync();
    this.emitState();
  }

  public getSnapshot(): InactivitySnapshot {
    if (!this.started) {
      return {
        status: 'idle',
        lastActivityAt: 0,
        remainingMs: this.timeoutMs,
        warningRemainingSeconds: Math.ceil(this.timeoutMs / 1000),
      };
    }
    const elapsed = Math.max(0, this.now() - this.lastActivityAt);
    const remainingMs = Math.max(0, this.timeoutMs - elapsed);
    return {
      status: this.status,
      lastActivityAt: this.lastActivityAt,
      remainingMs,
      warningRemainingSeconds: Math.max(0, Math.ceil(remainingMs / 1000)),
    };
  }

  public recordActivity(): void {
    if (!this.started || this.logoutDispatched) return;
    const currentNow = this.now();
    const elapsed = currentNow - this.lastActivityAt;

    // Never allow late activity to resurrect an already-expired inactivity window
    if (elapsed >= this.timeoutMs) {
      this.triggerTimeoutLogout();
      return;
    }

    // Once the warning modal is visible, ambient mouse/scroll must not silently dismiss it;
    // the user must explicitly choose "Stay Logged In".
    if (this.status === 'warning' || elapsed >= this.warningThresholdMs) {
      this.evaluateNow();
      return;
    }

    if (this.lastLocalRecordAt > 0 && currentNow - this.lastLocalRecordAt < this.activityThrottleMs) {
      return;
    }

    this.lastLocalRecordAt = currentNow;
    this.lastActivityAt = currentNow;
    this.status = 'active';
    this.persistClock();
    this.scheduleNextMilestone();
    this.emitState();

    if (
      this.lastBroadcastAt === 0 ||
      currentNow - this.lastBroadcastAt >= this.broadcastThrottleMs
    ) {
      this.lastBroadcastAt = currentNow;
      this.broadcast({
        id: this.tabId,
        type: 'activity',
        lastActivityAt: currentNow,
        sentAt: currentNow,
      });
    }
  }

  public stayLoggedIn(): void {
    if (!this.started || this.logoutDispatched) return;
    const currentNow = this.now();

    if (currentNow - this.lastActivityAt >= this.timeoutMs) {
      this.triggerTimeoutLogout();
      return;
    }

    this.lastLocalRecordAt = currentNow;
    this.lastBroadcastAt = currentNow;
    this.lastActivityAt = currentNow;
    this.status = 'active';
    this.persistClock();
    this.clearCountdownInterval();
    this.scheduleNextMilestone();
    this.emitState();

    this.broadcast({
      id: this.tabId,
      type: 'stay_logged_in',
      lastActivityAt: currentNow,
      sentAt: currentNow,
    });
  }

  public evaluateNow(): InactivitySnapshot {
    if (!this.started) return this.getSnapshot();
    const currentNow = this.now();
    const elapsed = Math.max(0, currentNow - this.lastActivityAt);

    if (elapsed >= this.timeoutMs) {
      this.triggerTimeoutLogout();
      return this.getSnapshot();
    }

    if (elapsed >= this.warningThresholdMs) {
      this.status = 'warning';
      this.ensureCountdownInterval();
      this.scheduleNextMilestone();
      this.emitState();
      return this.getSnapshot();
    }

    this.status = 'active';
    this.clearCountdownInterval();
    this.scheduleNextMilestone();
    this.emitState();
    return this.getSnapshot();
  }

  public notifyManualLogout(): void {
    const currentNow = this.now();
    clearPersistedInactivityClock(this.storage);
    this.broadcast({
      id: this.tabId,
      type: 'logout',
      reason: 'manual',
      sentAt: currentNow,
    });
    this.stop();
  }

  private triggerTimeoutLogout(): void {
    if (this.logoutDispatched) return;
    this.logoutDispatched = true;
    const currentNow = this.now();
    this.status = 'expired';
    this.clearTimers();
    clearPersistedInactivityClock(this.storage);
    this.broadcast({
      id: this.tabId,
      type: 'logout',
      reason: 'inactivity',
      sentAt: currentNow,
    });
    this.emitState();
    void this.onTimeoutLogout?.();
  }

  private persistClock(): void {
    if (!this.storage) return;
    try {
      const payload: PersistedInactivityClock = {
        lastActivityAt: this.lastActivityAt,
        signInAt: this.signInAt,
      };
      this.storage.setItem(INACTIVITY_ACTIVITY_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota/access errors
    }
  }

  private setupCrossTabSync(): void {
    this.channel = this.createBroadcastChannel(INACTIVITY_BROADCAST_CHANNEL_NAME);
    if (this.channel) {
      const handleChannelMessage = (event: MessageEvent) => {
        const msg = parseCrossTabMessage(event?.data);
        if (msg) this.handleCrossTabMessage(msg);
      };
      if (this.channel.addEventListener) {
        this.channel.addEventListener('message', handleChannelMessage);
      } else {
        this.channel.onmessage = handleChannelMessage;
      }
    }

    this.removeStorageListener = this.addStorageListener((event) => {
      if (event.key === INACTIVITY_SYNC_STORAGE_KEY && event.newValue) {
        const msg = parseCrossTabMessage(event.newValue);
        if (msg) this.handleCrossTabMessage(msg);
      } else if (
        event.key === INACTIVITY_ACTIVITY_STORAGE_KEY &&
        event.newValue === null &&
        this.started &&
        !this.logoutDispatched
      ) {
        // Another tab cleared the persisted clock on logout
        this.handleCrossTabMessage({
          id: 'storage-clear',
          type: 'logout',
          reason: 'inactivity',
          sentAt: this.now(),
        });
      }
    });
  }

  private teardownCrossTabSync(): void {
    if (this.channel) {
      try {
        this.channel.onmessage = null;
        this.channel.close();
      } catch {
        // Ignore close errors
      }
      this.channel = null;
    }
    if (this.removeStorageListener) {
      this.removeStorageListener();
      this.removeStorageListener = null;
    }
  }

  private broadcast(message: CrossTabInactivityMessage): void {
    if (this.channel) {
      try {
        this.channel.postMessage(message);
      } catch {
        // Ignore channel errors
      }
    }
    if (this.storage) {
      try {
        this.storage.setItem(INACTIVITY_SYNC_STORAGE_KEY, JSON.stringify(message));
      } catch {
        // Ignore storage errors
      }
    }
  }

  private handleCrossTabMessage(message: CrossTabInactivityMessage): void {
    if (!this.started || message.id === this.tabId) return;

    if (message.type === 'logout') {
      if (this.logoutDispatched) return;
      this.logoutDispatched = true;
      this.status = 'expired';
      this.clearTimers();
      this.emitState();
      void this.onRemoteLogout?.(message.reason ?? 'inactivity');
      return;
    }

    if (
      (message.type === 'activity' || message.type === 'stay_logged_in') &&
      typeof message.lastActivityAt === 'number'
    ) {
      const currentNow = this.now();
      // Do not resurrect an already-expired session from a delayed cross-tab event
      if (currentNow - this.lastActivityAt >= this.timeoutMs) {
        this.triggerTimeoutLogout();
        return;
      }

      if (message.lastActivityAt > this.lastActivityAt && message.lastActivityAt <= currentNow + 5000) {
        if (this.status === 'warning' && message.type === 'activity') {
          return;
        }
        this.lastActivityAt = Math.min(message.lastActivityAt, currentNow);
        this.evaluateNow();
      }
    }
  }

  private scheduleNextMilestone(): void {
    if (this.milestoneTimer !== null) {
      clearTimeout(this.milestoneTimer);
      this.milestoneTimer = null;
    }
    if (!this.started || this.logoutDispatched) return;

    const currentNow = this.now();
    const elapsed = Math.max(0, currentNow - this.lastActivityAt);
    const delay =
      elapsed < this.warningThresholdMs
        ? Math.max(1, this.warningThresholdMs - elapsed)
        : Math.max(1, this.timeoutMs - elapsed);

    this.milestoneTimer = setTimeout(() => {
      this.evaluateNow();
    }, delay);
  }

  private ensureCountdownInterval(): void {
    if (this.countdownInterval !== null) return;
    this.countdownInterval = setInterval(() => {
      if (!this.started || this.logoutDispatched) {
        this.clearCountdownInterval();
        return;
      }
      const snapshot = this.getSnapshot();
      if (snapshot.remainingMs <= 0) {
        this.triggerTimeoutLogout();
        return;
      }
      this.emitState();
    }, 1000);
  }

  private clearCountdownInterval(): void {
    if (this.countdownInterval !== null) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
  }

  private clearTimers(): void {
    if (this.milestoneTimer !== null) {
      clearTimeout(this.milestoneTimer);
      this.milestoneTimer = null;
    }
    this.clearCountdownInterval();
  }

  private emitState(): void {
    this.onStateChange?.(this.getSnapshot());
  }
}
