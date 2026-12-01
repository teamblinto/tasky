// Prototype components/LoadingScreen.jsx, markup verbatim.
export function LoadingScreen({ message = "Verifying access…" }: { message?: string }) {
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
      <span className="text-sm text-[#6B7280]">{message}</span>
    </div>
  );
}
