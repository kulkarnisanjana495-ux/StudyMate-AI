import { ExamPreparationErrorBoundary } from './components/ExamPreparationErrorBoundary';
import { ExamPreparationPage } from './pages/ExamPreparationPage';
import { AptitudePracticePage } from './pages/AptitudePracticePage';
import { PdfWorkspace } from './pages/PdfWorkspace';
import { PdfStudyPage } from './pages/PdfStudyPage';
import { PdfLearningPage } from './pages/PdfLearningPage';
import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { ThemeProvider } from './hooks/useTheme';
import { AppLayout } from './layouts/AppLayout';
import { ProtectedRoute } from './components/ProtectedRoute';
import { SessionTimeoutController } from './components/SessionTimeoutController';

// Pages
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { SignupPage } from './pages/SignupPage';
import { AdminSignupPage } from './pages/AdminSignupPage';
import { AdminSecretSelectionPage } from './pages/AdminSecretSelectionPage';
import { AdminForgotPasswordPage } from './pages/AdminForgotPasswordPage';
import { AdminResetPasswordPage } from './pages/AdminResetPasswordPage';
import { AdminForgotSecretKeyPage } from './pages/AdminForgotSecretKeyPage';
import { AdminResetSecretKeyPage } from './pages/AdminResetSecretKeyPage';
import { VerifyEmailPage } from './pages/VerifyEmailPage';
import { AuthCallbackPage } from './pages/AuthCallbackPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { ProfilePage } from './pages/ProfilePage';
import { CompleteProfilePage } from './pages/CompleteProfilePage';
import { ModuleFeaturePage } from './pages/ModuleFeaturePage';
import { QuestionPaperHubPage } from './pages/QuestionPaperHubPage';
import { PublicProfilePage } from './pages/PublicProfilePage';
import { SharedAITutorPage } from './pages/SharedAITutorPage';
import { QuizMockPage } from './pages/QuizMockPage';
import { LiveQuizArenaAdminLayout } from './pages/LiveQuizArenaAdminLayout';
import { LiveQuizArenaDashboardPage } from './pages/LiveQuizArenaDashboardPage';
import { LiveQuizArenaQuizEditorPage } from './pages/LiveQuizArenaQuizEditorPage';
import { LiveQuizArenaQuizListPage } from './pages/LiveQuizArenaQuizListPage';
import { LiveQuizArenaQuestionManagementPage } from './pages/LiveQuizArenaQuestionManagementPage';
import { LiveQuizArenaHostingPage } from './pages/LiveQuizArenaHostingPage';
import { LiveQuizArenaStudentDashboardPage } from './pages/LiveQuizArenaStudentDashboardPage';
import { LiveQuizArenaWaitingRoomPage } from './pages/LiveQuizArenaWaitingRoomPage';
import { LiveQuizArenaAttemptPage } from './pages/LiveQuizArenaAttemptPage';
import { LiveQuizArenaResultsPage } from './pages/LiveQuizArenaResultsPage';
import { LiveQuizArenaStudentResultsPage } from './pages/LiveQuizArenaStudentResultsPage';
import { LiveQuizArenaAdminProfilePage } from './pages/LiveQuizArenaAdminProfilePage';
import { LiveQuizArenaAdminProfileEditPage } from './pages/LiveQuizArenaAdminProfileEditPage';
import { LiveQuizArenaStudentApprovalPage } from './pages/LiveQuizArenaStudentApprovalPage';
import { LiveQuizArenaSecurityAlertsPage } from './pages/LiveQuizArenaSecurityAlertsPage';

// Route listener to automatically route password recovery tokens
class AttemptPageErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('LiveQuizArenaAttemptPage render error:', error, info);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6 text-slate-900">
          <div className="max-w-lg w-full rounded-2xl border border-rose-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-bold text-rose-700">Unable to display quiz attempt</h2>
            <p className="mt-2 text-sm text-slate-700">{this.state.error.message || 'An unexpected rendering error occurred.'}</p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white"
              >
                Reload Page
              </button>
              <button
                type="button"
                onClick={() => { window.location.href = '/live-quiz-arena'; }}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700"
              >
                Back to Live Quiz Arena
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

class HostPageErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Unexpected error in hosting dashboard.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-6 flex items-center justify-center">
          <div className="max-w-md w-full rounded-2xl border border-rose-200 bg-white p-6 shadow-sm dark:border-rose-900/60 dark:bg-slate-900 space-y-3">
            <h2 className="text-base font-bold text-rose-700 dark:text-rose-300">Hosting Dashboard Error</h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">{this.state.message}</p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Try Again
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
function AuthEventListener() {
  const { passwordRecoveryActive } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (
      location.pathname === '/admin/forgot-secret-key' ||
      location.pathname === '/admin/reset-secret-key' ||
      location.pathname === '/reset-admin-secret-key'
    ) {
      return;
    }

    // If user clicked a recovery link from email
    if (
      passwordRecoveryActive ||
      window.location.hash.includes('type=recovery') ||
      location.hash.includes('type=recovery')
    ) {
      const isAdminRecovery =
        location.pathname.startsWith('/admin') ||
        location.pathname === '/reset-admin-secret-key' ||
        location.search.includes('admin=true') ||
        window.location.hash.includes('admin=true');

      if (isAdminRecovery) {
        if (location.pathname !== '/admin/reset-password') {
          navigate('/admin/reset-password');
        }
      } else {
        if (location.pathname !== '/reset-password') {
          navigate('/reset-password');
        }
      }
    }
  }, [passwordRecoveryActive, navigate, location]);

  return null;
}

function AdminResetPasswordRoute() {
  const location = useLocation();
  const isSecretKeyRecovery =
    new URLSearchParams(location.search).get('flow') === 'secret-key';

  return isSecretKeyRecovery
    ? <AdminResetSecretKeyPage />
    : <AdminResetPasswordPage />;
}

export default function App() {
  useEffect(() => {
    sessionStorage.removeItem('study_mate_admin_secret');
  }, []);

  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <AuthEventListener />
          <SessionTimeoutController />
          <Routes>
            <Route element={<AppLayout />}>
              {/* Public Routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/admin/login" element={<LoginPage portal="admin" />} />
              <Route path="/admin/signup" element={<AdminSignupPage />} />
              <Route
                path="/admin/dashboard"
                element={<Navigate to="/live-quiz-arena/admin" replace />}
              />
              <Route
                path="/admin/secret-key-setup"
                element={
                  <ProtectedRoute portal="admin" allowIncomplete allowAdminSetup loginPath="/admin/login">
                    <AdminSecretSelectionPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/admin/secret-selection" element={<Navigate to="/admin/secret-key-setup" replace />} />
              <Route path="/admin/forgot-password" element={<AdminForgotPasswordPage />} />
              <Route path="/admin/reset-password" element={<AdminResetPasswordRoute />} />
              <Route path="/admin/forgot-secret-key" element={<AdminForgotSecretKeyPage />} />
              <Route path="/admin/reset-secret-key" element={<AdminResetSecretKeyPage />} />
              <Route path="/reset-admin-secret-key" element={<AdminResetSecretKeyPage />} />
              <Route path="/signup" element={<SignupPage />} />
              <Route path="/auth/callback" element={<AuthCallbackPage />} />
              <Route path="/auth/verify-email" element={<VerifyEmailPage />} />
              <Route path="/verify-email" element={<VerifyEmailPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route path="/ai-tutor/share/:shareToken" element={<SharedAITutorPage />} />

              {/* Protected Routes */}
              <Route
                path="/complete-profile"
                element={
                  <ProtectedRoute allowIncomplete>
                    <CompleteProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute>
                    <DashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute allowIncomplete>
                    <ProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/question-papers"
                element={
                  <ProtectedRoute>
                    <QuestionPaperHubPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/profiles/:userId"
                element={
                  <ProtectedRoute>
                    <PublicProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/live-quiz-arena"
                element={
                  <ProtectedRoute>
                    <LiveQuizArenaStudentDashboardPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/live-quiz-arena/quizzes/:quizId/waiting-room"
                element={
                  <ProtectedRoute>
                    <LiveQuizArenaWaitingRoomPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/live-quiz-arena/results"
                element={
                  <ProtectedRoute>
                    <LiveQuizArenaStudentResultsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/live-quiz-arena/results/:quizId"
                element={
                  <ProtectedRoute>
                    <LiveQuizArenaStudentResultsPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/modules/quiz"
                element={
                  <ProtectedRoute>
                    <QuizMockPage initialSection="practice" />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/modules/mock-test"
                element={
                  <ProtectedRoute>
                    <QuizMockPage initialSection="mock" />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/modules/exam-prep"
                element={
                  <ProtectedRoute>
                    <ExamPreparationErrorBoundary>
                      <ExamPreparationPage />
                    </ExamPreparationErrorBoundary>
                  </ProtectedRoute>
                }
              />
              <Route path="/modules/study-planner" element={<Navigate to="/modules/exam-prep" replace />} />
              <Route path="/study-planner" element={<Navigate to="/modules/exam-prep" replace />} />
              <Route
                path="/modules/aptitude"
                element={
                  <ProtectedRoute>
                    <AptitudePracticePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/modules/:moduleId"
                element={
                  <ProtectedRoute>
                    <ModuleFeaturePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/modules/pdf-learning"
                element={
                  <ProtectedRoute>
                    <PdfWorkspace />
                  </ProtectedRoute>
                }
              >
                <Route index element={<PdfLearningPage />} />
                <Route path="study" element={<PdfStudyPage />} />
              </Route>
              <Route
                path="/pdf-learning"
                element={<Navigate to="/modules/pdf-learning" replace />}
              />
              <Route
                path="/ai-tutor"
                element={<Navigate to="/modules/ai-tutor" replace />}
              />
              <Route
                path="/quiz"
                element={<Navigate to="/modules/quiz" replace />}
              />
              <Route
                path="/mock-test"
                element={<Navigate to="/modules/mock-test" replace />}
              />
              <Route
                path="/exam-prep"
                element={<Navigate to="/modules/exam-prep" replace />}
              />
              <Route
                path="/aptitude"
                element={<Navigate to="/modules/aptitude" replace />}
              />
              <Route
                path="/analytics"
                element={<Navigate to="/modules/analytics" replace />}
              />

              {/* Fallback */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>

            {/* Dedicated distraction-free examination session: completely separate from AppLayout, with no sidebar or navbar */}
            <Route
              path="/live-quiz-arena/quizzes/:quizId/attempt"
              element={
                <ProtectedRoute>
                  <AttemptPageErrorBoundary><LiveQuizArenaAttemptPage /></AttemptPageErrorBoundary>
                </ProtectedRoute>
              }
            />
            <Route
              path="/live-quiz-arena/attempt/:quizId"
              element={
                <ProtectedRoute>
                  <AttemptPageErrorBoundary><LiveQuizArenaAttemptPage /></AttemptPageErrorBoundary>
                </ProtectedRoute>
              }
            />

            <Route
              path="/live-quiz-arena/admin"
              element={
                <ProtectedRoute portal="admin" allowIncomplete loginPath="/admin/login">
                  <LiveQuizArenaAdminLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<LiveQuizArenaDashboardPage />} />
              <Route path="quizzes" element={<LiveQuizArenaQuizListPage />} />
              <Route path="quizzes/new" element={<LiveQuizArenaQuizEditorPage />} />
              <Route path="quizzes/:quizId/edit" element={<LiveQuizArenaQuizEditorPage />} />
              <Route path="quizzes/:quizId/questions" element={<LiveQuizArenaQuestionManagementPage />} />
              <Route path="quizzes/:quizId/host" element={<HostPageErrorBoundary><LiveQuizArenaHostingPage /></HostPageErrorBoundary>} />
              <Route path="quizzes/:quizId/results" element={<LiveQuizArenaResultsPage />} />
              <Route path="host" element={<LiveQuizArenaQuizListPage view="host" />} />
              <Route path="participants" element={<LiveQuizArenaQuizListPage view="participants" />} />
              <Route path="results" element={<LiveQuizArenaQuizListPage view="results" />} />
              <Route path="reports" element={<LiveQuizArenaQuizListPage view="reports" />} />
              <Route path="archived" element={<LiveQuizArenaQuizListPage view="archived" />} />
              <Route path="alerts" element={<LiveQuizArenaSecurityAlertsPage />} />
              <Route path="security-alerts" element={<Navigate to="/live-quiz-arena/admin/alerts" replace />} />
              <Route path="students" element={<LiveQuizArenaStudentApprovalPage />} />
              <Route path="profile" element={<LiveQuizArenaAdminProfilePage />} />
              <Route path="profile/edit" element={<LiveQuizArenaAdminProfileEditPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}
