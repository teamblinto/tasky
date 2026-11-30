// Must fail the SEC-27 browser-storage ban (4 places).
export function save(v: string) {
  localStorage.setItem("k", v);
  window.sessionStorage.setItem("k", v);
  globalThis["localStorage"].getItem("k");
  return sessionStorage.length;
}
