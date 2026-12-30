import React, { type ErrorInfo, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { hasError: boolean };

export class ExamPreparationErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[exam-prep] Page render failed; other application routes remain available.', {
      name: error.name,
      message: error.message,
      componentStack: info.componentStack,
    });
  }

  private retry = () => this.setState({ hasError: false });

  render() {
    if (this.state.hasError) {
      return (
        <section role="alert" className="mx-auto my-8 max-w-2xl rounded-2xl border border-amber-200 bg-amber-50 p-6 text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
          <h2 className="text-lg font-bold">Exam Preparation could not be displayed.</h2>
          <p className="mt-2 text-sm">Your saved timetable and study plan remain in your account. Retry loading this page.</p>
          <button type="button" onClick={this.retry} className="mt-4 rounded-lg border border-current px-3 py-2 text-sm font-semibold">Retry page</button>
        </section>
      );
    }
    return this.props.children;
  }
}
