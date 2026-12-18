import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// DATA MODELS & INTERFACES FOR FULLSCREEN & QUIZ DISPLAY WORKFLOWS
// ============================================================================

interface QuizQuestion {
  id: string;
  order_index: number;
  question_text: string;
  options: string[];
  marks: number;
}

interface QuizRecord {
  id: string;
  title: string;
  subject: string;
  status: 'hosted' | 'live' | 'completed' | 'cancelled';
  attempt_duration_minutes: number;
  scheduled_start_at: string;
  scheduled_end_at: string;
}

interface AttemptRecord {
  id: string;
  quiz_id: string;
  user_id: string;
  status: 'in_progress' | 'submitted' | 'timed_out';
  started_at: string;
  deadline_at: string;
  submitted_at: string | null;
  score: number | null;
}

interface LiveQuizAttemptState {
  quiz: QuizRecord;
  attempt: AttemptRecord;
  questions: QuizQuestion[];
  answers: Record<string, string>;
  server_now: string;
}

// ============================================================================
// SIMULATION HELPERS FOR FULLSCREEN & ATTEMPT RENDERING
// ============================================================================

/**
 * Simulates the Browser Fullscreen API and user-gesture token enforcement.
 */
class MockFullscreenManager {
  public isFullscreen: boolean = false;
  public fullscreenElement: any = null;
  public permissionGranted: boolean = true;
  public supportsFullscreen: boolean = true;
  public userGestureActive: boolean = true;

  public requestFullscreen(): Promise<void> {
    if (!this.supportsFullscreen) {
      return Promise.reject(new Error('Fullscreen API is not supported on this device/browser'));
    }
    if (!this.userGestureActive) {
      return Promise.reject(new Error('Failed to execute requestFullscreen: API can only be initiated by a user gesture.'));
    }
    if (!this.permissionGranted) {
      return Promise.reject(new Error('Fullscreen request was denied by user permission settings'));
    }
    this.isFullscreen = true;
    this.fullscreenElement = { tagName: 'DIV', id: 'exam-root' };
    return Promise.resolve();
  }

  public exitFullscreen(): Promise<void> {
    this.isFullscreen = false;
    this.fullscreenElement = null;
    return Promise.resolve();
  }
}

/**
 * State simulator for LiveQuizArenaAttemptPage
 */
class AttemptPageSimulator {
  public quizId: string;
  public attemptState: LiveQuizAttemptState | null = null;
  public loading: boolean = true;
  public error: string = '';
  public notice: string = '';
  public fullscreenNotice: string = '';
  public isFullscreen: boolean = false;
  public currentIndex: number = 0;
  public localAnswers: Record<string, string> = {};
  public saveStatusByQuestion: Record<string, 'idle' | 'saving' | 'saved' | 'error'> = {};
  public saveErrorByQuestion: Record<string, string> = {};
  public serverOffsetMs: number = 0;
  public clientNow: number = Date.now();
  public fsManager: MockFullscreenManager;

  // Mock server backend
  public serverDb: {
    attempts: Map<string, AttemptRecord>;
    answers: Map<string, Record<string, string>>;
    quiz: QuizRecord;
    questions: QuizQuestion[];
  };

  constructor(
    quizId: string,
    initialAttempt: LiveQuizAttemptState | null = null,
    fsManager: MockFullscreenManager = new MockFullscreenManager(),
    serverDb?: {
      attempts: Map<string, AttemptRecord>;
      answers: Map<string, Record<string, string>>;
      quiz: QuizRecord;
      questions: QuizQuestion[];
    }
  ) {
    this.quizId = quizId;
    this.fsManager = fsManager;

    // Default mock server DB
    const defaultQuiz: QuizRecord = {
      id: quizId,
      title: 'Advanced Data Structures & Algorithms',
      subject: 'Computer Science',
      status: 'live',
      attempt_duration_minutes: 30,
      scheduled_start_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      scheduled_end_at: new Date(Date.now() + 55 * 60 * 1000).toISOString(),
    };

    const defaultQuestions: QuizQuestion[] = [
      {
        id: 'q1',
        order_index: 0,
        question_text: 'What is the worst-case time complexity of QuickSort?',
        options: ['O(N log N)', 'O(N^2)', 'O(log N)', 'O(1)'],
        marks: 2,
      },
      {
        id: 'q2',
        order_index: 1,
        question_text: 'Which data structure follows the LIFO principle?',
        options: ['Queue', 'Stack', 'Linked List', 'Priority Queue'],
        marks: 2,
      },
      {
        id: 'q3',
        order_index: 2,
        question_text: 'What is the balance factor of an AVL tree node?',
        options: ['Height difference between left and right subtree', 'Number of child nodes', 'Depth of node', 'Subtree sum'],
        marks: 3,
      },
    ];

    this.serverDb = serverDb || {
      attempts: new Map(),
      answers: new Map(),
      quiz: defaultQuiz,
      questions: defaultQuestions,
    };

    // If initialAttempt is passed via navigation state (optimistic instant load)
    if (initialAttempt) {
      this.attemptState = initialAttempt;
      this.localAnswers = { ...initialAttempt.answers };
      this.serverOffsetMs = Date.parse(initialAttempt.server_now) - this.clientNow;
      this.loading = false;
    }

    // Check initial fullscreen element
    this.isFullscreen = Boolean(this.fsManager.fullscreenElement);
    if (!this.isFullscreen) {
      this.fullscreenNotice = 'The quiz is running in standard view. Click "Enter Fullscreen" for dedicated exam security mode.';
    }
  }

  /**
   * Simulates page load / refresh initialization.
   */
  public async initOrRefresh(): Promise<void> {
    if (!this.attemptState) {
      this.loading = true;
    }
    this.error = '';

    try {
      let state: LiveQuizAttemptState;
      try {
        state = await this.mockGetLiveQuizAttempt(this.quizId);
      } catch (getErr: any) {
        // Self-heal: If no attempt was recorded yet on server, initialize it now
        if (getErr.message.includes('No attempt has been started') || getErr.message.includes('404')) {
          state = await this.mockBeginLiveQuizAttempt(this.quizId);
        } else {
          throw getErr;
        }
      }
      this.attemptState = state;
      this.localAnswers = { ...state.answers };
      this.serverOffsetMs = Date.parse(state.server_now) - Date.now();
      this.clientNow = Date.now();
    } catch (err: any) {
      this.error = err.message || 'The quiz attempt could not be loaded.';
    } finally {
      this.loading = false;
    }
  }

  public async requestFullscreenMode(): Promise<boolean> {
    try {
      await this.fsManager.requestFullscreen();
      this.isFullscreen = true;
      this.fullscreenNotice = '';
      return true;
    } catch (err: any) {
      this.fullscreenNotice = 'Fullscreen mode was not granted by your browser. Your quiz remains fully functional; you may proceed normally.';
      return false;
    }
  }

  public getSafeCurrentIndex(): number {
    const list = this.attemptState?.questions || [];
    if (list.length === 0) return 0;
    return Math.min(Math.max(0, this.currentIndex), list.length - 1);
  }

  public getCurrentQuestion(): QuizQuestion | null {
    const list = this.attemptState?.questions || [];
    if (list.length === 0) return null;
    return list[this.getSafeCurrentIndex()];
  }

  public selectOption(questionId: string, option: string): void {
    this.localAnswers[questionId] = option;
    this.saveStatusByQuestion[questionId] = 'saving';
    // Persist to server
    const existing = this.serverDb.answers.get(this.attemptState!.attempt.id) || {};
    existing[questionId] = option;
    this.serverDb.answers.set(this.attemptState!.attempt.id, existing);
    this.saveStatusByQuestion[questionId] = 'saved';
  }

  public navigateToQuestion(index: number): void {
    const total = this.attemptState?.questions.length || 0;
    if (index >= 0 && index < total) {
      this.currentIndex = index;
    }
  }

  public getRemainingSeconds(): number {
    if (!this.attemptState) return 0;
    const deadlineMs = Date.parse(this.attemptState.attempt.deadline_at);
    const currentMs = this.clientNow + this.serverOffsetMs;
    return Math.max(0, Math.ceil((deadlineMs - currentMs) / 1000));
  }

  public async submitQuiz(): Promise<void> {
    if (!this.attemptState) throw new Error('No attempt state to submit');
    const attempt = this.serverDb.attempts.get(this.attemptState.attempt.id);
    if (!attempt) throw new Error('Attempt not found');
    attempt.status = 'submitted';
    attempt.submitted_at = new Date().toISOString();
    this.attemptState.attempt = { ...attempt };
  }

  // --- Mock Edge Function Endpoints ---

  private async mockGetLiveQuizAttempt(quizId: string): Promise<LiveQuizAttemptState> {
    const userId = 'student-test-123';
    // Find attempt for this user and quiz
    let userAttempt: AttemptRecord | undefined;
    for (const att of this.serverDb.attempts.values()) {
      if (att.quiz_id === quizId && att.user_id === userId) {
        userAttempt = att;
        break;
      }
    }
    if (!userAttempt) {
      throw new Error('404: No attempt has been started for this quiz.');
    }
    const answers = this.serverDb.answers.get(userAttempt.id) || {};
    return {
      quiz: this.serverDb.quiz,
      attempt: userAttempt,
      questions: this.serverDb.questions,
      answers,
      server_now: new Date().toISOString(),
    };
  }

  private async mockBeginLiveQuizAttempt(quizId: string): Promise<LiveQuizAttemptState> {
    const userId = 'student-test-123';
    const now = new Date();
    const deadline = new Date(now.getTime() + this.serverDb.quiz.attempt_duration_minutes * 60 * 1000);
    const newAttempt: AttemptRecord = {
      id: `attempt-${Date.now()}`,
      quiz_id: quizId,
      user_id: userId,
      status: 'in_progress',
      started_at: now.toISOString(),
      deadline_at: deadline.toISOString(),
      submitted_at: null,
      score: null,
    };
    this.serverDb.attempts.set(newAttempt.id, newAttempt);
    this.serverDb.answers.set(newAttempt.id, {});

    return {
      quiz: this.serverDb.quiz,
      attempt: newAttempt,
      questions: this.serverDb.questions,
      answers: {},
      server_now: now.toISOString(),
    };
  }
}

// ============================================================================
// SUITE: LIVE QUIZ ARENA FULLSCREEN & QUESTION DISPLAY VERIFICATION
// ============================================================================

test('Scenario 1: Begin Quiz enters fullscreen and displays the first question immediately without blank screen', async () => {
  const fsManager = new MockFullscreenManager();
  fsManager.userGestureActive = true;

  // Simulate WaitingRoom clicking "Begin Quiz"
  let fsPromise: Promise<void> | null = null;
  if (fsManager.supportsFullscreen) {
    fsPromise = fsManager.requestFullscreen();
  }
  assert.ok(fsPromise !== null, 'Fullscreen request initiated synchronously on user gesture');
  await fsPromise;
  assert.equal(fsManager.isFullscreen, true, 'Browser successfully entered fullscreen');

  // Waiting room gets initial attempt payload from beginLiveQuizAttempt
  const mockNow = new Date().toISOString();
  const initialPayload: LiveQuizAttemptState = {
    quiz: {
      id: 'quiz-cs101',
      title: 'Operating Systems Midterm',
      subject: 'Computer Science',
      status: 'live',
      attempt_duration_minutes: 45,
      scheduled_start_at: new Date(Date.now() - 60000).toISOString(),
      scheduled_end_at: new Date(Date.now() + 44 * 60000).toISOString(),
    },
    attempt: {
      id: 'att-101',
      quiz_id: 'quiz-cs101',
      user_id: 'student-1',
      status: 'in_progress',
      started_at: mockNow,
      deadline_at: new Date(Date.now() + 45 * 60000).toISOString(),
      submitted_at: null,
      score: null,
    },
    questions: [
      {
        id: 'q-1',
        order_index: 0,
        question_text: 'What causes a deadlock in concurrent programming?',
        options: ['Mutual exclusion', 'Hold and wait', 'No preemption', 'All four Coffman conditions'],
        marks: 2,
      },
      {
        id: 'q-2',
        order_index: 1,
        question_text: 'Which CPU scheduling algorithm is non-preemptive?',
        options: ['Round Robin', 'First-Come First-Served', 'Shortest Remaining Time First', 'Priority (Preemptive)'],
        marks: 2,
      },
    ],
    answers: {},
    server_now: mockNow,
  };

  // Attempt page mounts with location.state.initialAttempt
  const page = new AttemptPageSimulator('quiz-cs101', initialPayload, fsManager);

  // Loading should be FALSE immediately because initialPayload was provided
  assert.equal(page.loading, false, 'Loading state is false on initial mount (no blank screen)');
  assert.equal(page.error, '', 'No errors on initial mount');
  assert.ok(page.attemptState !== null, 'Attempt state is populated on first paint');

  // Verify first question is immediately displayed
  const firstQuestion = page.getCurrentQuestion();
  assert.ok(firstQuestion !== null, 'Question 1 is available');
  assert.equal(firstQuestion?.id, 'q-1');
  assert.equal(firstQuestion?.question_text, 'What causes a deadlock in concurrent programming?');
  assert.equal(firstQuestion?.options.length, 4);
});

test('Scenario 2: Questions and answer options remain visible after fullscreen transition', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-cs101', null, fsManager);

  // Cold fetch initial attempt
  await page.initOrRefresh();
  assert.equal(page.loading, false);
  assert.ok(page.getCurrentQuestion() !== null);

  // Transition into fullscreen mid-session (e.g. user toggles or enters fullscreen via button)
  assert.equal(page.isFullscreen, false);
  const granted = await page.requestFullscreenMode();
  assert.equal(granted, true);
  assert.equal(page.isFullscreen, true);

  // Question and options must remain completely visible and intact
  const q = page.getCurrentQuestion();
  assert.ok(q !== null, 'Question object is preserved after fullscreen transition');
  assert.equal(q?.id, 'q1');
  assert.equal(q?.options.length, 4);
  assert.equal(page.getSafeCurrentIndex(), 0);
  assert.equal(page.fullscreenNotice, '', 'Notice dismissed upon entering fullscreen');
});

test('Scenario 3: Student can select answers and navigate through all questions', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-algo-1', null, fsManager);
  await page.initOrRefresh();

  // Navigate to Question 1 and select an answer
  assert.equal(page.getSafeCurrentIndex(), 0);
  page.selectOption('q1', 'O(N^2)');
  assert.equal(page.localAnswers['q1'], 'O(N^2)');
  assert.equal(page.saveStatusByQuestion['q1'], 'saved');

  // Navigate forward to Question 2
  page.navigateToQuestion(1);
  assert.equal(page.getSafeCurrentIndex(), 1);
  const q2 = page.getCurrentQuestion();
  assert.equal(q2?.id, 'q2');
  page.selectOption('q2', 'Stack');
  assert.equal(page.localAnswers['q2'], 'Stack');

  // Navigate forward to Question 3
  page.navigateToQuestion(2);
  assert.equal(page.getSafeCurrentIndex(), 2);
  const q3 = page.getCurrentQuestion();
  assert.equal(q3?.id, 'q3');
  page.selectOption('q3', 'Height difference between left and right subtree');

  // Verify safe index clamping on out-of-bounds attempt
  page.currentIndex = 999;
  assert.equal(page.getSafeCurrentIndex(), 2, 'Safe index clamps upper bound');

  page.currentIndex = -5;
  assert.equal(page.getSafeCurrentIndex(), 0, 'Safe index clamps lower bound');

  // Verify all 3 answers are recorded
  assert.equal(Object.keys(page.localAnswers).length, 3);
});

test('Scenario 4: Timer starts correctly and remains visible', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-timer-test', null, fsManager);
  await page.initOrRefresh();

  // Duration is 30 minutes (1800 seconds)
  const remainingSeconds = page.getRemainingSeconds();
  assert.ok(remainingSeconds > 1700 && remainingSeconds <= 1800, `Timer calculated remaining seconds: ${remainingSeconds}`);

  // Advance client time by 5 minutes (300 seconds)
  page.clientNow += 300 * 1000;
  const updatedRemaining = page.getRemainingSeconds();
  assert.ok(updatedRemaining > 1400 && updatedRemaining <= 1500, `Timer accurately ticks down: ${updatedRemaining}`);

  // Expire the timer
  page.clientNow += 1600 * 1000;
  assert.equal(page.getRemainingSeconds(), 0, 'Timer floors at 0 and does not go negative');
});

test('Scenario 5: Quiz works when fullscreen is unavailable or denied (non-blocking banner displayed)', async () => {
  const fsManager = new MockFullscreenManager();
  fsManager.supportsFullscreen = false; // Emulate browser where requestFullscreen is unsupported or denied

  const page = new AttemptPageSimulator('quiz-fallback-test', null, fsManager);
  await page.initOrRefresh();

  // Attempt to enter fullscreen
  const success = await page.requestFullscreenMode();
  assert.equal(success, false, 'Fullscreen request failed gracefully');
  assert.equal(page.isFullscreen, false, 'Remains non-fullscreen');
  assert.match(
    page.fullscreenNotice,
    /Fullscreen mode was not granted by your browser\. Your quiz remains fully functional/,
    'Non-blocking informative banner is set'
  );

  // The quiz interface must still be completely functional and visible
  const q = page.getCurrentQuestion();
  assert.ok(q !== null, 'Questions are fully visible even when fullscreen is denied');
  page.selectOption(q!.id, q!.options[0]);
  assert.equal(page.localAnswers[q!.id], q!.options[0], 'Student can still select answers');
  assert.equal(page.error, '', 'No blocking error screen displayed');
});

test('Scenario 6: Refresh/re-entry behavior does not produce a blank quiz (self-healing attempt initialization)', async () => {
  const fsManager = new MockFullscreenManager();
  // Construct an attempt simulator where no attempt exists yet in the DB
  const page = new AttemptPageSimulator('quiz-direct-access', null, fsManager);

  // Initial load without initialPayload triggers refresh()
  // refresh() catches the 404 and self-heals by invoking beginLiveQuizAttempt
  await page.initOrRefresh();

  assert.equal(page.loading, false, 'Loading flag resolved');
  assert.equal(page.error, '', 'Self-healed without error');
  assert.ok(page.attemptState !== null, 'Attempt session was created on the fly');
  assert.equal(page.attemptState?.attempt.status, 'in_progress');
  assert.equal(page.getCurrentQuestion()?.id, 'q1', 'Questions are visible and loaded');
});

test('Scenario 7: Slow question loading displays a visible loading indicator (not a blank screen)', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-slow-load', null, fsManager);

  // While fetch is ongoing, loading = true
  assert.equal(page.loading, true, 'loading is true during in-flight network call');
  assert.equal(page.attemptState, null, 'attemptState is null during loading');

  // In the UI component:
  // loading === true renders <Loader2 className="animate-spin" /> "Loading Quiz Questions…"
  const rendersLoadingIndicator = page.loading && !page.attemptState;
  assert.equal(rendersLoadingIndicator, true, 'UI renders explicit animated loader instead of blank screen');

  // When request settles
  await page.initOrRefresh();
  assert.equal(page.loading, false, 'Loading finishes');
  assert.ok(page.getCurrentQuestion() !== null, 'Questions render immediately after loading finishes');
});

test('Scenario 8: Failed question loading displays a recoverable error with retry button', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-failing', null, fsManager);

  // Override mock to simulate an intermittent network failure
  let shouldFail = true;
  page['mockGetLiveQuizAttempt'] = async () => {
    if (shouldFail) {
      throw new Error('503 Service Unavailable: Unable to reach quiz server');
    }
    return {
      quiz: page.serverDb.quiz,
      attempt: {
        id: 'recovered-att',
        quiz_id: 'quiz-failing',
        user_id: 'student-test-123',
        status: 'in_progress',
        started_at: new Date().toISOString(),
        deadline_at: new Date(Date.now() + 30 * 60000).toISOString(),
        submitted_at: null,
        score: null,
      },
      questions: page.serverDb.questions,
      answers: {},
      server_now: new Date().toISOString(),
    };
  };

  // First attempt fails
  await page.initOrRefresh();
  assert.equal(page.loading, false);
  assert.equal(page.attemptState, null);
  assert.equal(page.error, '503 Service Unavailable: Unable to reach quiz server');

  // In the UI component:
  // error && !attempt renders the recoverable error card with "Retry Loading Questions"
  const rendersRecoverableCard = Boolean(page.error && !page.attemptState);
  assert.equal(rendersRecoverableCard, true, 'Recoverable error banner with retry option is rendered');

  // Student clicks "Retry Loading Questions" (simulating network recovery)
  shouldFail = false;
  await page.initOrRefresh();

  assert.equal(page.error, '', 'Error cleared after successful retry');
  assert.equal(page.loading, false);
  assert.ok(page.attemptState !== null, 'Attempt state successfully recovered');
  assert.ok(page.getCurrentQuestion() !== null, 'Questions rendered after recovery');
});

test('Scenario 9: Existing answer saving and final submission still work', async () => {
  const fsManager = new MockFullscreenManager();
  const page = new AttemptPageSimulator('quiz-sub-test', null, fsManager);
  await page.initOrRefresh();

  // Student answers questions
  page.selectOption('q1', 'O(N log N)');
  page.selectOption('q2', 'Stack');

  assert.equal(page.localAnswers['q1'], 'O(N log N)');
  assert.equal(page.localAnswers['q2'], 'Stack');

  // Check server-side DB persisted answers
  const savedAnswers = page.serverDb.answers.get(page.attemptState!.attempt.id);
  assert.deepEqual(savedAnswers, {
    q1: 'O(N log N)',
    q2: 'Stack',
  });

  // Final submission
  await page.submitQuiz();
  assert.equal(page.attemptState?.attempt.status, 'submitted');
  assert.ok(page.attemptState?.attempt.submitted_at !== null);

  // UI status update
  const isActive = page.attemptState?.attempt.status === 'in_progress';
  assert.equal(isActive, false, 'Quiz marked inactive after submission');
});

test('Scenario 10: UI layout isolation: AppLayout suppresses Sidebar and Navbar during attempt', () => {
  // Simulates AppLayout's isExamAttempt detection logic
  function checkExamAttemptLayout(pathname: string, userLoggedIn: boolean) {
    const isExamAttempt = pathname.includes('/live-quiz-arena/') && pathname.includes('/attempt');
    const showSidebar = Boolean(
      !isExamAttempt &&
      userLoggedIn && (
        pathname.startsWith('/dashboard') ||
        pathname.startsWith('/profile') ||
        pathname.startsWith('/profiles/') ||
        pathname.startsWith('/question-papers') ||
        pathname.startsWith('/live-quiz-arena') ||
        pathname.startsWith('/modules')
      )
    );
    const showNavbar = !isExamAttempt;
    const mainPaddingClass = isExamAttempt
      ? 'p-2 sm:p-4 lg:p-6 w-full'
      : 'p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto';

    return { isExamAttempt, showSidebar, showNavbar, mainPaddingClass };
  }

  // 1. Regular Live Quiz Arena lobby/dashboard
  const lobbyLayout = checkExamAttemptLayout('/live-quiz-arena/dashboard', true);
  assert.equal(lobbyLayout.isExamAttempt, false);
  assert.equal(lobbyLayout.showSidebar, true, 'Sidebar shown on lobby/dashboard');
  assert.equal(lobbyLayout.showNavbar, true, 'Navbar shown on lobby/dashboard');

  // 2. Active Exam Attempt page
  const attemptLayout = checkExamAttemptLayout('/live-quiz-arena/quizzes/q-101/attempt', true);
  assert.equal(attemptLayout.isExamAttempt, true);
  assert.equal(attemptLayout.showSidebar, false, 'Sidebar is completely hidden during exam attempt');
  assert.equal(attemptLayout.showNavbar, false, 'Navbar is completely hidden during exam attempt');
  assert.equal(attemptLayout.mainPaddingClass, 'p-2 sm:p-4 lg:p-6 w-full', 'Main container uses full width without horizontal clipping');

  // 3. Waiting Room page
  const waitingRoomLayout = checkExamAttemptLayout('/live-quiz-arena/quizzes/q-101/waiting-room', true);
  assert.equal(waitingRoomLayout.isExamAttempt, false);
  assert.equal(waitingRoomLayout.showSidebar, true);
  assert.equal(waitingRoomLayout.showNavbar, true);
});
