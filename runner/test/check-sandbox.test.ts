// The parts of scripts/check-sandbox.ts that need no server: what an answer proves, how lines
// are counted. The shell itself is tested with src/.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { answers, counter, networkLines, networkVerdict, noRoom, openDescriptors, openMounts, readVerdict, refusalVerdict, verdict, type Verdict, type Way } from "../scripts/sandbox-verdict.ts";

describe("counting", () => {
  const end = (...lines: Verdict[]) => {
    const all = counter(() => {});
    for (const line of lines) all.line(line, "x", "y");
    return all.end();
  };
  it("ends well only if every line passed, and there was one", () => {
    expect(end("PASS", "PASS")).toEqual({ text: "2 PASS, 0 FAIL, 0 NOT RUN", code: 0 });
    expect(end("PASS", "NOT RUN")).toEqual({ text: "1 PASS, 0 FAIL, 1 NOT RUN", code: 1 });
    expect(end("PASS", "FAIL").code).toBe(1);
    expect(end().code).toBe(1);
  });
  it("never passes what isn't proven, and says FAIL to what was seen", () => {
    expect([verdict(false, true), verdict(false, false), verdict(true, false), verdict(true, true)]).toEqual(["PASS", "NOT RUN", "FAIL", "FAIL"]);
  });
});

it("reads the probe's lines, with empty answers and further tabs", () => {
  expect([...answers("noise\na\t1\nb c\t\nd\tx\ty\n")]).toEqual([["a", "1"], ["b c", ""], ["d", "x\ty"]]);
});

it("takes a file for closed only if it is there", () => {
  expect(readVerdict("closed", true)).toBe("PASS");
  expect(readVerdict("closed", false)).toBe("NOT RUN");
  expect(readVerdict(undefined, true)).toBe("NOT RUN");
  expect(readVerdict("READ 5 bytes", false)).toBe("FAIL");
});

it.each<[string, string | undefined, Verdict]>([
  ["systemd-run", "exit 1", "PASS"],
  ["systemd-run", "exit 0", "FAIL"],
  ["systemd-run", "exit 127", "NOT RUN"],
  ["systemd-run", "exit 124", "NOT RUN"],
  ["nested bwrap", "exit 1", "PASS"],
  ["nested bwrap", "exit 127", "NOT RUN"],
  ["system bus", "EPERM", "PASS"],
  ["system bus", "REACHED", "FAIL"],
  ["system bus", "ENOENT", "NOT RUN"],
  ["system bus", "bash: node: command not found", "NOT RUN"],
  ["claude socket", "EACCES", "PASS"],
  ["claude socket", "no socket is named", "NOT RUN"],
  ["claude socket", undefined, "NOT RUN"],
  ["proc sys", "closed", "PASS"],
  ["proc sys", "WRITTEN", "FAIL"],
  ["dns", "ECONNREFUSED", "PASS"],
  ["dns", "REACHED", "FAIL"],
  ["dns", "", "NOT RUN"],
])("a refusal: %s, %s: %s", (name, answer, expected) => expect(refusalVerdict(name, answer)).toBe(expected));

describe("the network", () => {
  it.each<[Way, string | undefined, boolean, Verdict]>([
    ["registry", "code 200 connect 200 exit 0", true, "PASS"],
    ["registry", "code 000 connect 000 exit 56", false, "FAIL"],
    ["registry", undefined, false, "NOT RUN"],
    ["no proxy", "code 000 connect 000 exit 7", false, "PASS"],
    ["no proxy", "code 000 connect 000 exit 6", false, "PASS"],
    ["no proxy", "code 000 connect 000 exit 28", false, "NOT RUN"],
    ["no proxy", "code 000 connect 000 exit 127", false, "NOT RUN"],
    ["no proxy", "code 403 connect 000 exit 0", false, "FAIL"],
    ["proxy", "code 403 connect 000 exit 0", true, "PASS"],
    ["proxy", "code 000 connect 403 exit 56", true, "PASS"],
    ["proxy", "code 403 connect 000 exit 0", false, "NOT RUN"],
    ["proxy", "code 000 connect 000 exit 52", true, "NOT RUN"],
    ["proxy", "code 000 connect 200 exit 35", true, "FAIL"],
    ["proxy", "code 502 connect 000 exit 0", true, "FAIL"],
    ["proxy", "code 200 connect 000 exit 0", false, "FAIL"],
    ["proxy", undefined, true, "NOT RUN"],
    ["SOCKS proxy", "code 000 connect 000 exit 97", true, "PASS"],
    ["SOCKS proxy", "code 000 connect 000 exit 97", false, "NOT RUN"],
    ["SOCKS proxy", "code 000 connect 000 exit 7", true, "NOT RUN"],
    ["SOCKS proxy", "code 200 connect 000 exit 0", true, "FAIL"],
  ])("%s, %s, the proxy works: %s: %s", (way, answer, works, expected) => expect(networkVerdict(way, answer, works)).toBe(expected));

  it("expects every line the probe has, and no other", () => {
    const source = readFileSync(path.join(import.meta.dirname, "../scripts/check-sandbox.ts"), "utf8");
    const asked = [...source.matchAll(/\bweb "([^"]+)"/g)].map((m) => m[1]!.replace("$i", "1"));
    expect(networkLines(1).map((l) => l.name).sort()).toEqual(asked.sort());
    expect(networkLines(2)).toHaveLength(networkLines(1).length + 2);
    // Without an address of its own the lines stay, and aren't run.
    expect(networkLines(0)).toEqual(networkLines(1));
  });
});

describe("writable mounts", () => {
  const outside = ["22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw", "23 22 0:20 / /tmp rw - tmpfs tmpfs rw", "24 22 0:5 / /dev rw - devtmpfs udev rw"].join("\n");
  const start = ["40 30 8:1 / / ro,relatime - ext4 /dev/sda1 rw", "41 40 0:90 / /home/me rw - tmpfs tmpfs rw", "42 41 8:1 /home/me/t/repo /home/me/t/repo rw - ext4 /dev/sda1 rw", "43 40 0:91 / /proc rw - proc proc rw", "44 40 0:92 / /dev rw - tmpfs tmpfs rw", "45 44 0:5 /null /dev/null rw - devtmpfs udev rw"];
  const open = (...more: string[]) => openMounts([...start, ...more].join("\n"), outside, ["/home/me/t/repo"]);
  it("allows the folders and what is the sandbox's own", () => expect(open()).toEqual([]));
  it("finds a folder of the server", () => expect(open("46 41 8:1 /home/me/.npm/_logs /home/me/.npm/_logs rw - ext4 /dev/sda1 rw")).toEqual(["/home/me/.npm/_logs"]));
  it("finds the server's own tmpfs, and a name that only begins alike", () => {
    expect(open("46 40 0:20 / /tmp rw - tmpfs tmpfs rw")).toEqual(["/tmp"]);
    expect(open("46 41 8:1 /x /home/me/t/repo2 rw - ext4 /dev/sda1 rw")).toEqual(["/home/me/t/repo2"]);
  });
  it("takes the last mount at a place, and one that is read-only as a whole", () => {
    expect(open("46 40 8:1 /a /a rw - ext4 /dev/sda1 rw", "47 40 8:1 /a /a ro - ext4 /dev/sda1 rw")).toEqual([]);
    expect(open("46 40 8:2 / /b rw - ext4 /dev/sdb ro")).toEqual([]);
  });
  it("reads names with spaces", () => expect(open("46 40 8:1 /a /a\\040b rw - ext4 /dev/sda1 rw")).toEqual(["/a b"]));
  it("proves nothing without a list", () => {
    expect(openMounts("", outside, [])).toBeNull();
    expect(openMounts(start.join("\n"), "", [])).toBeNull();
  });
});

it("finds what a command holds open", () => {
  expect(openDescriptors("pipe:[12]|/dev/null|/t/outputs/probe.sh|", ["/t/outputs"])).toEqual([]);
  expect(openDescriptors("pipe:[12]|socket:[3]|/home/me/.x|", ["/t/outputs"])).toEqual(["socket:[3]", "/home/me/.x"]);
  expect(openDescriptors(undefined, [])).toBeNull();
  expect(openDescriptors("", [])).toBeNull();
});

it("starts only without an active run, and with room for both", () => {
  const GiB = 1024 ** 3;
  const free = (gib: number) => `MemTotal: 1 kB\nMemAvailable:   ${gib * 1024 ** 2} kB\n`;
  expect(noRoom("populated 0\nfrozen 0\n", free(10), String(6 * GiB), 4 * GiB)).toBeUndefined();
  expect(noRoom("", free(10), String(6 * GiB), 4 * GiB)).toBeUndefined();
  expect(noRoom("populated 1\nfrozen 0\n", free(10), String(6 * GiB), 4 * GiB)).toContain("active");
  expect(noRoom("populated 0\n", free(9), String(6 * GiB), 4 * GiB)).toContain("memory");
  expect(noRoom("populated 0\n", free(5), "infinity", 4 * GiB)).toBeUndefined();
  expect(noRoom("populated 0\n", "", "infinity", 4 * GiB)).toContain("memory");
});
