"use client";

// Prototype components/ErrorBoundary.jsx, markup and copy verbatim.
import { Component, type ErrorInfo, type ReactNode } from "react";

export class ErrorBoundary extends Component<{ pending: number; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // Name only: no props, state or user content in logs (security.md §8.12).
    console.error("Tasky could not display the workspace", (error as Error)?.name ?? "Error", info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F9FAFB] p-6 font-sans text-[#111827]" role="alert">
        <div className="flex w-[440px] max-w-full flex-col items-center rounded-2xl border border-solid border-[#E5E7EB] bg-white px-8 py-9 text-center shadow-[0_12px_32px_rgba(17,24,39,0.08)]">
          <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#E6F4FF] text-[#0070C9]">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v6M12 17h.01" />
            </svg>
          </span>
          <h1 className="m-0 text-[20px] leading-7 font-semibold">This page couldn{"’"}t be displayed</h1>
          <p className="mt-2 mb-0 text-[14px] leading-6 text-[#6B7280]">Reload the app to open your workspace again.</p>
          {this.props.pending > 0 && <p className="mt-2 mb-0 text-[13px] leading-5 text-[#6B7280]">Your unsaved changes are still kept in this tab.</p>}
          <div className="mt-6">
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border-0 bg-[#0070C9] px-5 font-sans text-[14px] font-semibold text-white cursor-pointer transition-colors hover:bg-[#0063B3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0070C9]"
              onClick={() => window.location.reload()}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 7v5h-5M4 17v-5h5" />
                <path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17" />
              </svg>
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}
