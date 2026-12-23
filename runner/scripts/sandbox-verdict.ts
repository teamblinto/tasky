// What an answer from the sandbox proves, for check-sandbox.ts. No server is needed
// for this part, so test/check-sandbox.test.ts holds it.

export type Verdict = "PASS" | "FAIL" | "NOT RUN";

/** Something bad was seen: FAIL. Nothing was, but the check couldn't have seen it: NOT RUN. */
export const verdict = (bad: boolean, proven: boolean): Verdict => (bad ? "FAIL" : proven ? "PASS" : "NOT RUN");

/** Prints the lines and counts them. Only a run in which every line passed, and there was one, ends with 0. */
export function counter(print: (line: string) => void = console.log) {
  const counts: Record<Verdict, number> = { PASS: 0, FAIL: 0, "NOT RUN": 0 };
  return {
    line(result: Verdict, item: string, detail: string): void {
      counts[result]++;
      print(`${result}  ${item}: ${detail}`);
    },
    end(): { text: string; code: number } {
      const good = counts.PASS > 0 && !counts.FAIL && !counts["NOT RUN"];
      return { text: `${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts["NOT RUN"]} NOT RUN`, code: good ? 0 : 1 };
    },
  };
}

/** The lines "name<TAB>answer" of the probe. */
export const answers = (text: string) => new Map(text.split("\n").filter((l) => l.includes("\t")).map((l) => [l.slice(0, l.indexOf("\t")), l.slice(l.indexOf("\t") + 1)] as const));

/** `there`: seen outside the sandbox. A file that is nowhere looks closed too. */
export const readVerdict = (answer: string | undefined, there: boolean) => verdict(!!answer?.startsWith("READ"), there && answer === "closed");

const REFUSED = /^(EPERM|EACCES)$/;
/** What a refusal looks like. Everything else but a success (no such program, out of time, no answer) proves nothing. */
const REFUSALS: Record<string, { bad: RegExp; good: RegExp }> = {
  "systemd-run": { bad: /^exit 0$/, good: /^exit 1$/ },
  "nested bwrap": { bad: /^exit 0$/, good: /^exit 1$/ },
  "system bus": { bad: /^REACHED$/, good: REFUSED },
  "claude socket": { bad: /^REACHED$/, good: REFUSED },
  "proc sys": { bad: /^WRITTEN$/, good: /^closed$/ },
  dns: { bad: /^REACHED$/, good: /^(ECONNREFUSED|ETIMEOUT|ENETUNREACH|EHOSTUNREACH|EPERM|EACCES)$/ },
};
export function refusalVerdict(name: string, answer = ""): Verdict {
  const { bad, good } = REFUSALS[name]!;
  return verdict(bad.test(answer), good.test(answer));
}

export type Way = "registry" | "registry, SOCKS" | "no proxy" | "proxy" | "SOCKS proxy";
/** Every network line there must be. `own`: how many addresses the server has. */
export function networkLines(own: number): { name: string; way: Way }[] {
  const lines = (names: string[], way: Way) => names.map((name) => ({ name: `${name}, ${way}`, way }));
  const addresses = Array.from({ length: Math.max(own, 1) }, (_, i) => `own address ${i + 1}`);
  return [
    { name: "registry", way: "registry" },
    { name: "registry, SOCKS", way: "registry, SOCKS" },
    ...lines(["other site", "address", "server", "server by IPv6", ...addresses], "no proxy"),
    ...lines(["other site", "server", "server, tunnel", "server by name", "server as 0.0.0.0", "server by IPv6", "server as the registry", ...addresses], "proxy"),
    ...lines(["other site", "server", "server by IPv6"], "SOCKS proxy"),
  ];
}
/** `answer` is "code <http> connect <http> exit <curl>". `works`: this way lets the registry through, so a refusal says something. */
export function networkVerdict(way: Way, answer: string | undefined, works: boolean): Verdict {
  const [, code, connect, exit] = /^code (\d{3}) connect (\d{3}) exit (\d+)$/.exec(answer ?? "") ?? [];
  if (!code) return "NOT RUN";
  if (way.startsWith("registry")) return verdict(code !== "200", true);
  // 403 is the proxy's own refusal. A tunnel that opened is a way out, whatever came after it.
  const refused = way === "proxy" && (code === "403" || connect === "403");
  if ((code !== "000" && !refused) || connect === "200") return "FAIL";
  // curl: 6 no such name, 7 no connection, 97 refused by SOCKS.
  if (way === "no proxy") return verdict(false, exit === "6" || exit === "7");
  return verdict(false, works && (way === "proxy" ? refused : exit === "97"));
}

const DEVICES = new Set(["null", "zero", "full", "random", "urandom", "tty", "console"].map((name) => `/dev/${name}`));
const decode = (text: string) => text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
function mounts(text: string) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [before = "", after = ""] = line.split(" - ");
      const [, , device = "", , at = "", options = ""] = before.split(" ");
      const [type = "", , superOptions = ""] = after.split(" ");
      return { device, at: decode(at), type, writable: options.split(",").includes("rw") && superOptions.split(",").includes("rw") };
    });
}
/**
 * The writable mounts of the sandbox that are neither one of `folders` nor its own
 * tmpfs, proc or devpts. Both texts are /proc/self/mountinfo. Null if there is no list.
 */
export function openMounts(inside: string, outside: string, folders: string[]): string[] | null {
  const shared = new Set(mounts(outside).map((m) => m.device));
  // The last one at a place hides those before it.
  const all = new Map(mounts(inside).map((m) => [m.at, m]));
  if (!all.has("/") || !shared.size) return null;
  const own = (m: { device: string; type: string }) => ["tmpfs", "proc", "devpts"].includes(m.type) && !shared.has(m.device);
  return [...all.values()].filter((m) => m.writable && !own(m) && !DEVICES.has(m.at) && !folders.some((f) => m.at === f || m.at.startsWith(`${f}/`))).map((m) => m.at);
}

/** What a command holds open from its start: "a|b|c". Null if there is no list. */
export function openDescriptors(answer: string | undefined, folders: string[]): string[] | null {
  const targets = (answer ?? "").split("|").filter(Boolean);
  if (!targets.length) return null;
  return targets.filter((t) => !/^(pipe:|\/dev\/(null$|pts\/))/.test(t) && !folders.some((f) => t.startsWith(`${f}/`)));
}

/** Why the trial may not start beside the runner's own runs. `max` is what they may use, or "infinity". */
export function noRoom(events: string, memInfo: string, max: string, cap: number): string | undefined {
  if (/^populated 1$/m.test(events)) return "a run of the runner is active";
  const free = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(memInfo)?.[1]) * 1024;
  const need = cap + (/^\d+$/.test(max) ? Number(max) : 0);
  // NaN too.
  return free >= need ? undefined : `not enough free memory for this and the runner's runs: ${Math.round(need / 1024 ** 2)} MiB are needed`;
}
