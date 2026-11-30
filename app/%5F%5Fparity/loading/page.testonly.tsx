// Parity fixture (test builds only): the prototype's LoadingScreen markup
// (src/components/LoadingScreen.jsx), class strings copied verbatim, with the
// message the prototype's "/" shows while it decides where to go. Phase 2
// builds the real LoadingScreen component on the same markup.
export default function ParityLoadingPage() {
  return (
    <div
      className="flex h-screen flex-col items-center justify-center gap-5 bg-white font-sans"
      role="status"
      aria-live="polite"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
      <img
        className="zt-loading-logo h-auto w-48 max-w-[80vw]"
        src="/tasky-logo.svg"
        width="436"
        height="128"
        alt="Tasky"
      />
      <span className="text-sm text-[#6B7280]">Loading your workspace…</span>
    </div>
  );
}
