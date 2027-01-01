import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMsg: string;
}

/**
 * Prevents the entire screen from turning blank/black if a child widget throws a runtime error.
 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMsg: error?.message || 'Unexpected UI error' };
  }

  componentDidCatch(error: Error) {
    // Log without crashing parent shell
    console.error('UI ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[#090d16] p-6 text-center text-slate-100">
          <div className="max-w-md space-y-3 rounded-2xl border border-amber-500/40 bg-[#0f1523] p-6">
            <h2 className="text-base font-bold text-amber-300">Display Recovered</h2>
            <p className="text-xs text-slate-300">
              A live chart/data update hit a temporary glitch ({this.state.errorMsg}). Your backend trades and SL guards
              are unaffected.
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorMsg: '' })}
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500"
            >
              Restore Dashboard
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
