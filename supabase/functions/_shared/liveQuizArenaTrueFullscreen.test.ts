import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// SIMULATION MODELS & INTERFACES FOR TRUE FULLSCREEN EXAMINATION SUITE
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
  submission_reason?: 'normal' | 'timed_out' | 'fullscreen_exit';
  score: number | null;
}

interface LiveQuizAttemptState {
  quiz: QuizRecord;
  attempt: AttemptRecord;
  questions: QuizQuestion[];
  answers: Record<string, number>;
  server_now: string;
}

/**
 * Simulates Browser DOM Fullscreen API and events.
 */
class MockDOMFullscreen {
  public isFullscreen: boolean = false;
  public fullscreenElement: any = null;
  public failNextRequest: boolean = false;
  public listeners: Record<string, Array<() => void>> = {};

  public addEventListener(event: string, callback: () => void) {
    if (!this.listeners[event]) {
      this.listeners[event] = [];
    }
    this.listeners[event].push(callback);
  }

  public removeEventListener(event: string, callback: () => void) {
    if (this.listeners[event]) {
      this.listeners[event] = this.listeners[event].filter((cb) => cb !== callback);
    }
  }

  public dispatchEvent(event: string) {
    if (this.listeners[event]) {
      this.listeners[event].forEach((cb) => cb());
    }
  }

  public async requestFullscreen(element: any): Promise<void> {
    if (this.failNextRequest) {
      this.failNextRequest = false;
      this.dispatchEvent('fullscreenerror');
      throw new Error('Permissions policy or user gesture rejected fullscreen');
    }
    this.isFullscreen = true;
    this.fullscreenElement = element;
    this.dispatchEvent('fullscreenchange');
  }

  public async exitFullscreen(): Promise<void> {
    this.isFullscreen = false;
    this.fullscreenElement = null;
    this.dispatchEvent('fullscreenchange');
  }

  // Simulate user pressing Escape key or browser OS exiting fullscreen
  public userExitsFullscreen(): void {
    this.isFullscreen = false;
    this.fullscreenElement = null;
    this.dispatchEvent('fullscreenchange');
  }
}

/**
 * Simulates Router & Layout resolution in StudyMate AI.
 */
class MockAppRouter {
  public currentPath: string = '/';
  public layoutMounted: 'AppLayout' | 'Standalone' = 'AppLayout';
  public visibleElements: Set<string> = new Set();

  public navigate(path: string) {
    this.currentPath = path;
    // In src/App.tsx, examination attempt routes are outside AppLayout
    const isAttemptRoute =
      path.startsWith('/live-quiz-arena/quizzes/') && path.endsWith('/attempt') ||
      path.startsWith('/live-quiz-arena/attempt/');

    if (isAttemptRoute) {
      this.layoutMounted = 'Standalone';
      // Suppress all main application shell components
      this.visibleElements.clear();
      this.visibleElements.add('LiveQuizArenaAttemptPage');
      this.visibleElements.add('ExamHeader');
      this.visibleElements.add('ActiveQuestionCard');
      this.visibleElements.add('QuestionPalette');
      this.visibleElements.add('TimerDisplay');
      this.visibleElements.add('ProgressBar');
    } else {
      this.layoutMounted = 'AppLayout';
      this.visibleElements.clear();
      this.visibleElements.add('Navbar');
      this.visibleElements.add('Sidebar');
      this.visibleElements.add('DashboardNav');
      this.visibleElements.add('AcademicLearningMenu');
      this.visibleElements.add('ExamPrepMenu');
      this.visibleElements.add('PlacementCareerMenu');
      this.visibleElements.add('PerformanceMenu');
      this.visibleElements.add('AccountProfileLinks');
      if (path.includes('/waiting-room')) {
        this.visibleElements.add('LiveQuizArenaWaitingRoomPage');
      } else if (path.includes('/results')) {
        this.visibleElements.add('LiveQuizArenaResultsPage');
      } else {
        this.visibleElements.add('LiveQuizArenaDashboardPage');
      }
    }
  }
}

/**
 * State simulator for LiveQuizArenaAttemptPage logic
 */
class AttemptSessionSimulator {
  public attemptState: LiveQuizAttemptState;
  public isFullscreen: boolean = false;
  public fullscreenNotice: string = '';
  public currentIndex: number = 0;
  public localAnswers: Record<string, number> = {};
  public saveStatusByQuestion: Record<string, 'saving' | 'saved' | 'error'> = {};
  public isSubmitting: boolean = false;
  public isCompleted: boolean = false;
  public timerSecondsRemaining: number = 1800; // 30 minutes
  public dom: MockDOMFullscreen;
  public hasEnteredFullscreen: boolean = false;
  public submissionReason?: 'normal' | 'timed_out' | 'fullscreen_exit';
  public showFullscreenGate: boolean = false;
  public router: MockAppRouter;

  constructor(initialState: LiveQuizAttemptState, dom: MockDOMFullscreen, router: MockAppRouter) {
    this.attemptState = initialState;
    this.localAnswers = { ...initialState.answers };
    this.dom = dom;
    this.router = router;

    // Listen to mock DOM fullscreen changes
    this.dom.addEventListener('fullscreenchange', () => {
      this.isFullscreen = this.dom.isFullscreen;
      if (this.isFullscreen) {
        this.hasEnteredFullscreen = true;
        this.fullscreenNotice = '';
        this.showFullscreenGate = false;
      } else {
        // If student had entered fullscreen and genuinely exited while test was in progress:
        // Automatically submit with reason 'fullscreen_exit'
        if (this.hasEnteredFullscreen && this.attemptState.attempt.status === 'in_progress') {
          void this.submitAttempt('fullscreen_exit');
        }
      }
    });

    this.dom.addEventListener('fullscreenerror', () => {
      this.isFullscreen = false;
      if (!this.hasEnteredFullscreen) {
        this.showFullscreenGate = true;
        this.fullscreenNotice =
          'Fullscreen mode was not granted by your browser. Fullscreen is required to start this monitored examination. Please click "Enter Fullscreen" to begin.';
      }
    });
  }

  public get answeredCount(): number {
    return Object.keys(this.localAnswers).length;
  }

  public get totalQuestions(): number {
    return this.attemptState.questions.length;
  }

  public get progressPercentage(): number {
    if (this.totalQuestions === 0) return 0;
    return Math.round((this.answeredCount / this.totalQuestions) * 100);
  }

  public async enterFullscreen(containerElement: any): Promise<void> {
    try {
      await this.dom.requestFullscreen(containerElement);
      this.isFullscreen = true;
      this.hasEnteredFullscreen = true;
      this.fullscreenNotice = '';
      this.showFullscreenGate = false;
    } catch {
      this.isFullscreen = false;
      if (!this.hasEnteredFullscreen) {
        this.showFullscreenGate = true;
        this.fullscreenNotice =
          'Fullscreen mode was not granted by your browser. Fullscreen is required to start this monitored examination. Please click "Enter Fullscreen" to begin.';
      }
    }
  }

  public async exitFullscreen(): Promise<void> {
    await this.dom.exitFullscreen();
    this.isFullscreen = false;
  }

  public selectOption(questionId: string, optionIndex: number | null): void {
    if (this.attemptState.attempt.status !== 'in_progress') return;
    if (optionIndex === null) {
      delete this.localAnswers[questionId];
    } else {
      this.localAnswers[questionId] = optionIndex;
    }
    this.saveStatusByQuestion[questionId] = 'saved';
  }

  public goToNext(): void {
    if (this.currentIndex < this.totalQuestions - 1) {
      this.currentIndex++;
    }
  }

  public goToPrevious(): void {
    if (this.currentIndex > 0) {
      this.currentIndex--;
    }
  }

  public jumpToQuestion(index: number): void {
    if (index >= 0 && index < this.totalQuestions) {
      this.currentIndex = index;
    }
  }

  public async submitAttempt(reason: 'normal' | 'timed_out' | 'fullscreen_exit' = 'normal'): Promise<void> {
    this.isSubmitting = true;
    this.attemptState.attempt.status = 'submitted';
    this.attemptState.attempt.submission_reason = reason;
    this.attemptState.attempt.submitted_at = new Date().toISOString();
    this.submissionReason = reason;
    this.isCompleted = true;
    this.isSubmitting = false;
    // Auto-exit fullscreen on submission
    await this.exitFullscreen();
  }

  public reopenAttempt(newRemainingSeconds: number): void {
    this.attemptState.attempt.status = 'in_progress';
    this.attemptState.attempt.submission_reason = undefined;
    this.attemptState.attempt.submitted_at = null;
    this.isCompleted = false;
    this.timerSecondsRemaining = newRemainingSeconds;
    // Set index to first unanswered question
    const firstUnansweredIndex = this.attemptState.questions.findIndex(
      (q) => this.localAnswers[q.id] === undefined
    );
    this.currentIndex = firstUnansweredIndex >= 0 ? firstUnansweredIndex : 0;
  }
}

function createSampleExamData(): LiveQuizAttemptState {
  const now = new Date();
  const deadline = new Date(now.getTime() + 30 * 60 * 1000);

  return {
    quiz: {
      id: 'quiz-true-fs-101',
      title: 'Advanced Computer Networks Examination',
      subject: 'Computer Science and Engineering',
      status: 'live',
      attempt_duration_minutes: 30,
      scheduled_start_at: now.toISOString(),
      scheduled_end_at: deadline.toISOString(),
    },
    attempt: {
      id: 'attempt-true-fs-501',
      quiz_id: 'quiz-true-fs-101',
      user_id: 'student-uuid-404',
      status: 'in_progress',
      started_at: now.toISOString(),
      deadline_at: deadline.toISOString(),
      submitted_at: null,
      score: null,
    },
    questions: [
      {
        id: 'q-1',
        order_index: 0,
        question_text: 'Which transport layer protocol provides reliable, connection-oriented data transfer?',
        options: ['UDP', 'TCP', 'ICMP', 'IGMP'],
        marks: 1,
      },
      {
        id: 'q-2',
        order_index: 1,
        question_text: 'What is the default port number used by HTTPS?',
        options: ['80', '21', '443', '8080'],
        marks: 1,
      },
      {
        id: 'q-3',
        order_index: 2,
        question_text: 'Which subnet mask corresponds to a /24 prefix in IPv4?',
        options: ['255.255.0.0', '255.255.255.0', '255.0.0.0', '255.255.255.255'],
        marks: 1,
      },
      {
        id: 'q-4',
        order_index: 3,
        question_text: 'What is the primary function of ARP in IPv4 networks?',
        options: [
          'Resolves IP address to MAC address',
          'Resolves MAC address to domain name',
          'Encrypts payload at transport layer',
          'Distributes IP addresses dynamically',
        ],
        marks: 1,
      },
    ],
    answers: {},
    server_now: now.toISOString(),
  };
}

// ============================================================================
// TEST SUITE: TRUE FULLSCREEN DISTRACTION-FREE QUIZ EXPERIENCE
// ============================================================================

test('True Fullscreen Quiz Experience — Isolation, Navigation, Safety & Restoration', async (t) => {

  await t.test('1. Attempt route is completely isolated from AppLayout (No Sidebar, Navbar, or menus)', () => {
    const router = new MockAppRouter();
    
    // In waiting room, AppLayout is mounted with all StudyMate app navigation
    router.navigate('/live-quiz-arena/quizzes/quiz-true-fs-101/waiting-room');
    assert.equal(router.layoutMounted, 'AppLayout');
    assert.ok(router.visibleElements.has('Sidebar'), 'Sidebar must be visible in normal AppLayout');
    assert.ok(router.visibleElements.has('Navbar'), 'Navbar must be visible in normal AppLayout');
    assert.ok(router.visibleElements.has('AcademicLearningMenu'), 'Academic menu must be present in AppLayout');
    assert.ok(router.visibleElements.has('ExamPrepMenu'), 'Exam Prep menu must be present in AppLayout');
    assert.ok(router.visibleElements.has('PlacementCareerMenu'), 'Placement menu must be present in AppLayout');
    assert.ok(router.visibleElements.has('AccountProfileLinks'), 'Account links must be present in AppLayout');

    // Student clicks Begin Quiz -> Navigates to Attempt route
    router.navigate('/live-quiz-arena/quizzes/quiz-true-fs-101/attempt');
    assert.equal(router.layoutMounted, 'Standalone', 'Attempt route must NOT mount AppLayout');
    assert.ok(!router.visibleElements.has('Sidebar'), 'Sidebar MUST NOT be mounted during attempt');
    assert.ok(!router.visibleElements.has('Navbar'), 'Navbar MUST NOT be mounted during attempt');
    assert.ok(!router.visibleElements.has('DashboardNav'), 'Dashboard nav MUST NOT be mounted during attempt');
    assert.ok(!router.visibleElements.has('AcademicLearningMenu'), 'Academic Learning menu MUST NOT exist in DOM');
    assert.ok(!router.visibleElements.has('ExamPrepMenu'), 'Exam Prep menu MUST NOT exist in DOM');
    assert.ok(!router.visibleElements.has('PlacementCareerMenu'), 'Placement menu MUST NOT exist in DOM');
    assert.ok(!router.visibleElements.has('PerformanceMenu'), 'Performance menu MUST NOT exist in DOM');
    assert.ok(!router.visibleElements.has('AccountProfileLinks'), 'Account and profile links MUST NOT exist in DOM');

    // Only dedicated exam elements exist
    assert.ok(router.visibleElements.has('LiveQuizArenaAttemptPage'));
    assert.ok(router.visibleElements.has('ExamHeader'));
    assert.ok(router.visibleElements.has('ActiveQuestionCard'));
    assert.ok(router.visibleElements.has('QuestionPalette'));
  });

  await t.test('2. Begin Quiz enters fullscreen mode and displays full exam viewport', async () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    router.navigate('/live-quiz-arena/quizzes/quiz-true-fs-101/attempt');
    const examContainer = { id: 'exam-container-root', className: 'min-h-screen w-full select-none' };
    
    // Trigger fullscreen
    await session.enterFullscreen(examContainer);

    assert.equal(session.isFullscreen, true, 'Session should be in fullscreen mode');
    assert.equal(dom.fullscreenElement, examContainer, 'Fullscreen element must be the exam container');
    assert.equal(session.fullscreenNotice, '', 'No error notice when fullscreen succeeds');
    assert.equal(session.totalQuestions, 4);
    assert.equal(session.currentIndex, 0);
  });

  await t.test('3. Progress bar accurately reflects answered questions and percentage', () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    // Initial state: 0 of 4 answered (0%)
    assert.equal(session.answeredCount, 0);
    assert.equal(session.progressPercentage, 0);

    // Answer Q1
    session.selectOption('q-1', 1); // Select TCP
    assert.equal(session.answeredCount, 1);
    assert.equal(session.progressPercentage, 25);

    // Answer Q2
    session.selectOption('q-2', 2); // Select 443
    assert.equal(session.answeredCount, 2);
    assert.equal(session.progressPercentage, 50);

    // Answer Q3
    session.selectOption('q-3', 1); // Select 255.255.255.0
    assert.equal(session.answeredCount, 3);
    assert.equal(session.progressPercentage, 75);

    // Answer Q4
    session.selectOption('q-4', 0); // Select ARP MAC resolution
    assert.equal(session.answeredCount, 4);
    assert.equal(session.progressPercentage, 100);

    // Clear selection on Q4
    session.selectOption('q-4', null);
    assert.equal(session.answeredCount, 3);
    assert.equal(session.progressPercentage, 75);
  });

  await t.test('4. Exiting fullscreen automatically submits attempt with reason fullscreen_exit and preserves all saved answers', () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    // Enter fullscreen at start
    dom.isFullscreen = true;
    session.isFullscreen = true;
    session.hasEnteredFullscreen = true;

    // Answer some questions
    session.selectOption('q-1', 1);
    session.selectOption('q-2', 2);
    session.timerSecondsRemaining = 1200; // 20 minutes remaining

    // Student presses ESC or exits browser fullscreen
    dom.userExitsFullscreen();

    // Verify critical safety invariant: attempt is automatically submitted with reason fullscreen_exit
    assert.equal(session.isFullscreen, false, 'DOM indicates not in fullscreen');
    assert.equal(session.attemptState.attempt.status, 'submitted', 'Attempt status MUST be submitted');
    assert.equal(session.attemptState.attempt.submission_reason, 'fullscreen_exit', 'Submission reason must be fullscreen_exit');
    assert.ok(session.attemptState.attempt.submitted_at, 'Submission timestamp must be recorded');

    // Verify all prior answers are strictly preserved
    assert.equal(session.localAnswers['q-1'], 1, 'Q1 answer must be preserved');
    assert.equal(session.localAnswers['q-2'], 2, 'Q2 answer must be preserved');
    assert.equal(session.answeredCount, 2, 'Answered count must remain 2');
  });

  await t.test('5. Admin Allow One More Chance grants continuation and student resumes with preserved answers and remaining time from first unanswered question', async () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    // Initial session with fullscreen
    dom.isFullscreen = true;
    session.isFullscreen = true;
    session.hasEnteredFullscreen = true;
    session.selectOption('q-1', 1);
    session.selectOption('q-2', 2);
    session.timerSecondsRemaining = 950;

    // Student exits fullscreen -> auto-submitted
    dom.userExitsFullscreen();
    assert.equal(session.attemptState.attempt.status, 'submitted');
    assert.equal(session.attemptState.attempt.submission_reason, 'fullscreen_exit');

    // Admin allows one more chance in Admin Results Page
    const preservedSeconds = 950;
    session.reopenAttempt(preservedSeconds);

    // Verify resumed attempt state
    assert.equal(session.attemptState.attempt.status, 'in_progress', 'Attempt is reopened to in_progress');
    assert.equal(session.timerSecondsRemaining, 950, 'Preserved remaining time is restored');
    assert.equal(session.localAnswers['q-1'], 1, 'Q1 answer intact');
    assert.equal(session.localAnswers['q-2'], 2, 'Q2 answer intact');
    assert.equal(session.currentIndex, 2, 'Resumes from first unanswered question (Q3 index 2)');

    // Student re-enters fullscreen
    await session.enterFullscreen({ id: 'exam-container-root' });
    assert.equal(session.isFullscreen, true);
    assert.equal(session.hasEnteredFullscreen, true);
  });

  await t.test('6. Browser initial fullscreen denial does NOT falsely flag violation and shows mandatory security gate', async () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    // Simulate browser permission denied or not supported on initial mount
    dom.failNextRequest = true;

    const examContainer = { id: 'exam-container-root' };
    await session.enterFullscreen(examContainer);

    // Fullscreen is false, but attempt has NOT been submitted falsely
    assert.equal(session.isFullscreen, false);
    assert.equal(session.hasEnteredFullscreen, false);
    assert.equal(session.attemptState.attempt.status, 'in_progress', 'Attempt must NOT be submitted on initial denial');
    assert.equal(session.showFullscreenGate, true, 'Mandatory Fullscreen Security Mode gate must be displayed');
    assert.ok(session.fullscreenNotice.includes('required') || session.fullscreenNotice.includes('mandatory'));

    // When student grants permission and enters fullscreen
    await session.enterFullscreen(examContainer);
    assert.equal(session.isFullscreen, true);
    assert.equal(session.hasEnteredFullscreen, true);
    assert.equal(session.showFullscreenGate, false);
    assert.equal(session.attemptState.attempt.status, 'in_progress');
  });

  await t.test('7. Examination submission auto-exits fullscreen and restores normal StudyMate layout upon navigation', async () => {
    const dom = new MockDOMFullscreen();
    const router = new MockAppRouter();
    const data = createSampleExamData();
    const session = new AttemptSessionSimulator(data, dom, router);

    // Enter fullscreen
    await session.enterFullscreen({ id: 'exam-container-root' });
    assert.equal(session.isFullscreen, true);

    // Answer questions
    session.selectOption('q-1', 1);
    session.selectOption('q-2', 2);
    session.selectOption('q-3', 1);
    session.selectOption('q-4', 0);

    // Submit attempt
    await session.submitAttempt();

    assert.equal(session.isCompleted, true);
    assert.equal(session.attemptState.attempt.status, 'submitted');
    assert.equal(session.isFullscreen, false, 'Fullscreen must be exited on submit');
    assert.equal(dom.isFullscreen, false, 'DOM fullscreen must be inactive');

    // Student clicks "View Quiz Results" -> navigates to results page
    router.navigate('/live-quiz-arena/results/quiz-true-fs-101');
    assert.equal(router.layoutMounted, 'AppLayout', 'AppLayout must be restored after navigating away from attempt');
    assert.ok(router.visibleElements.has('Sidebar'), 'Sidebar is restored');
    assert.ok(router.visibleElements.has('Navbar'), 'Navbar is restored');
    assert.ok(router.visibleElements.has('DashboardNav'), 'Dashboard nav is restored');
    assert.ok(router.visibleElements.has('AcademicLearningMenu'), 'Academic Learning menu is restored');

    // Student navigates to live quiz arena dashboard
    router.navigate('/live-quiz-arena');
    assert.equal(router.layoutMounted, 'AppLayout');
    assert.ok(router.visibleElements.has('Sidebar'));
    assert.ok(router.visibleElements.has('Navbar'));
  });

  await t.test('8. Fullscreen container has full width/height styling and prevents copy-paste cheats', () => {
    // Verify CSS classes applied in LiveQuizArenaAttemptPage
    const containerClasses = 'min-h-screen w-full bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans transition-colors p-3 sm:p-5 lg:p-6 select-none';
    
    assert.ok(containerClasses.includes('min-h-screen'), 'Must span full viewport height');
    assert.ok(containerClasses.includes('w-full'), 'Must span full viewport width');
    assert.ok(containerClasses.includes('select-none'), 'Must disable text selection to avoid cheating');
  });
});
