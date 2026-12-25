import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import type { ScheduledCheck } from "@werft-ai/platform";
import {
  GITLEAKS_CONFIG,
  GITLEAKS_MAX_CONCURRENT,
  gitleaksPushScanner,
  gitleaksScanner,
  GITLEAKS_TEXT_PREFIX as PREFIX,
  GITLEAKS_TEXT_PREFIX_LINES as SHIFT,
} from "./gitleaks.ts";

// A stand-in for the gitleaks executable: the real one runs in the image
// smoke (.github/scripts/image-smoke.sh). The scanner passes no environment,
// so every command here is named by its absolute path.
const dir = mkdtempSync(join(tmpdir(), "gitleaks-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;
function fake(body: string): string {
  const path = join(dir, `fake-${++made}.sh`);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}
function scratch(): string {
  return mkdtempSync(join(dir, "scratch-"));
}
const text = (path: string, content = "x") => ({
  path,
  bytes: new TextEncoder().encode(content),
});
const report = (file: string, line = 1) =>
  `printf '[{"RuleID":"a","File":"%s/tree/${file}","StartLine":${line + SHIFT}}]' "$PWD"`;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("gitleaksPushScanner", () => {
  const onDisk = (name: string, content: string | Uint8Array) => {
    const from = join(dir, name);
    writeFileSync(from, content);
    return from;
  };
  const inMinute = () => Date.now() + 60_000;

  test("reads each file past its first bytes, also one that is not text, and says on which lines", async () => {
    const seen = join(dir, "push-seen");
    const entry = (at: number, line: number, end: string) =>
      `{"RuleID":"r${at}","File":"%s/tree/${at}/f","StartLine":${line + SHIFT}${end}}`;
    const executable = fake(
      [
        `for a in "$@"; do printf '%s\\n' "$a"; done >${seen}.argv`,
        `/bin/cat "$PWD/tree/0/f" >${seen}.0`,
        `printf '[${entry(0, 2, `,"EndLine":${3 + SHIFT}`)},${entry(1, 1, "")}]' "$PWD" "$PWD"`,
      ].join("\n"),
    );
    const root = scratch();
    const zipped = Buffer.from([0x50, 0x4b, 3, 4, 0, 10, 0xff, 10, 1]);
    const result = await gitleaksPushScanner({
      executable,
      scratchRoot: root,
    }).scan(
      [
        { from: onDisk("0", zipped), path: "a/data.bin" },
        { from: onDisk("1", "one\ntwo\n"), path: "go.sum" },
      ],
      inMinute(),
    );
    expect(result).toEqual({
      kind: "scanned",
      findings: [
        { at: 0, rule: "r0", line: 2, lastLine: 3 },
        // With no end told, to the end of the file.
        { at: 1, rule: "r1", line: 1, lastLine: 3 },
      ],
    });
    expect(readFileSync(`${seen}.0`)).toEqual(Buffer.concat([PREFIX, zipped]));
    const argv = readFileSync(`${seen}.argv`, "utf8").split("\n");
    expect(argv).toContain("--ignore-gitleaks-allow");
    expect(argv).toContain("--redact");
    expect(readdirSync(root)).toEqual([]);
  });

  /** Finds TOKEN in the first 100,000 bytes of each copy, as one read has them. */
  const reading = fake(
    [
      "sep='['",
      'for f in "$PWD"/tree/*/f; do',
      '  for n in $(/usr/bin/head -c 100000 "$f" | /usr/bin/grep -an TOKEN | /usr/bin/cut -d: -f1); do',
      `    printf '%s{"RuleID":"a","File":"%s","StartLine":%s,"EndLine":%s}' "$sep" "$f" "$n" "$n"`,
      "    sep=,",
      "  done",
      "done",
      `[ "$sep" = '[' ] && printf '['`,
      "printf ']'",
    ].join("\n"),
  );
  const read = async (from: string) => {
    const result = await gitleaksPushScanner({
      executable: reading,
      scratchRoot: scratch(),
    }).scan([{ from, path: "a" }], inMinute());
    if (result.kind === "failed") throw new Error(result.reason);
    return [...result.findings].sort((a, b) => a.line - b.line);
  };
  const onLines = (...lines: number[]) =>
    lines.map((line) => ({ at: 0, rule: "a", line, lastLine: line }));

  test("a long file is read to its end, also across the ends of its pieces, each place once", async () => {
    const bytes = Buffer.from(`${"x".repeat(99)}\n`.repeat(2_000));
    const at = [3, 57_342, 65_534, 114_686, 122_878, 199_990];
    for (const offset of at) bytes.write("TOKEN", offset);
    const lines = at.map((offset) => Math.floor(offset / 100) + 1);
    expect(await read(onDisk("long", bytes))).toEqual(onLines(...lines));
  });

  test("a file in UTF-16 is read as its text, with or without a mark", async () => {
    for (const mark of ["\ufeff", ""]) {
      const text = `${mark}one\n두 줄\nTOKEN\n`;
      const little = Buffer.from(text, "utf16le");
      const big = Buffer.from(text, "utf16le").swap16();
      expect(await read(onDisk("little", little))).toEqual(onLines(3));
      expect(await read(onDisk("big", big))).toEqual(onLines(3));
    }
  });

  test("answers nothing found only for a scan that ended", async () => {
    const files = [{ from: onDisk("a", "x"), path: "a" }];
    const scan = (body: string, deadline: number, timeoutMs?: number) =>
      gitleaksPushScanner({
        executable: fake(body),
        scratchRoot: scratch(),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }).scan(files, deadline);
    expect(await scan("printf '[]'", inMinute())).toEqual({
      kind: "scanned",
      findings: [],
    });
    expect(await scan("printf '[]'", Date.now())).toMatchObject({
      kind: "failed",
      reason: "timeout",
    });
    expect(await scan("/bin/sleep 5", Date.now() + 300)).toMatchObject({
      kind: "failed",
      reason: "timeout",
    });
    expect(await scan("/bin/sleep 5", inMinute(), 300)).toMatchObject({
      kind: "failed",
      reason: "timeout",
    });
    expect(await scan("exit 1", inMinute())).toMatchObject({
      reason: "tool_failed",
    });
    expect(
      await gitleaksPushScanner({
        executable: fake("printf '[]'"),
        scratchRoot: scratch(),
      }).scan([{ from: join(dir, "gone"), path: "a" }], inMinute()),
    ).toMatchObject({ reason: "tool_failed" });
  });
});

describe("gitleaksScanner", () => {
  // h2non/filetype reads up to byte 32773 (the ISO 9660 mark). Only the image
  // smoke runs the real executable, so the unit tests pin the length.
  test("the text prefix reaches past the deepest byte filetype reads", () => {
    expect(PREFIX.byteLength).toBeGreaterThan(32_773);
    expect(PREFIX.toString().trim()).toBe("");
    expect(PREFIX.toString().split("\n")).toHaveLength(SHIFT + 1);
    expect(PREFIX.at(-1)).toBe(0x0a);
  });

  test("scans our copy with our config, our ignore path and no environment", async () => {
    const seen = join(dir, "seen");
    const executable = fake(
      [
        `for a in "$@"; do printf '%s\\n' "$a"; done >${seen}.argv`,
        `/usr/bin/env >${seen}.env`,
        `/bin/pwd >${seen}.cwd`,
        `/bin/cat "$PWD/config.toml" >${seen}.config`,
        `(cd "$PWD/tree" && /usr/bin/find . -type f | /usr/bin/sort) >${seen}.files`,
        `/bin/cat "$PWD/tree/1/f" >${seen}.copied`,
        `printf '[{"RuleID":"generic-api-key","File":"%s/tree/1/f","StartLine":${3 + SHIFT},"Secret":"REDACTED"},{"RuleID":"a","File":"%s/tree/0/f","StartLine":${1 + SHIFT}}]' "$PWD" "$PWD"`,
      ].join("\n"),
    );
    process.env.WERFT_GITLEAKS_TEST_INHERITED = "1";
    const root = scratch();
    const result = await gitleaksScanner({
      executable,
      scratchRoot: root,
    }).scan([
      text("SKILL.md", "---\nname: s\n---\n"),
      text("scripts/run.sh", "echo run\n\nexport X=1\n"),
    ]);
    delete process.env.WERFT_GITLEAKS_TEST_INHERITED;

    expect(result).toEqual({
      kind: "scanned",
      findings: [
        { rule: "a", path: "SKILL.md", line: 1 },
        { rule: "generic-api-key", path: "scripts/run.sh", line: 3 },
      ],
    });
    const cwd = readFileSync(`${seen}.cwd`, "utf8").trim();
    expect(cwd.startsWith(join(realpathSync(root), "werft-gitleaks-"))).toBe(
      true,
    );
    expect(readFileSync(`${seen}.argv`, "utf8").trim().split("\n")).toEqual([
      "dir",
      "--config",
      join(cwd, "config.toml"),
      "--gitleaks-ignore-path",
      cwd,
      "--ignore-gitleaks-allow",
      "--redact",
      "--no-banner",
      "--no-color",
      "--log-level",
      "warn",
      "--exit-code",
      "0",
      "--report-format",
      "json",
      "--report-path",
      "-",
      join(cwd, "tree"),
    ]);
    expect(readFileSync(`${seen}.config`, "utf8")).toBe(
      "[extend]\nuseDefault = true\n",
    );
    expect(GITLEAKS_CONFIG).toBe("[extend]\nuseDefault = true\n");
    expect(readFileSync(`${seen}.files`, "utf8")).toBe("./0/f\n./1/f\n");
    // Text is read past filetype's sniff, so no leading magic can skip it.
    expect(readFileSync(`${seen}.copied`, "utf8")).toBe(
      `${PREFIX}echo run\n\nexport X=1\n`,
    );
    const env = readFileSync(`${seen}.env`, "utf8");
    expect(env).not.toContain("WERFT_GITLEAKS_TEST_INHERITED");
    expect(env).not.toMatch(/^HOME=/m);
    // The copy is gone once the scan has answered.
    expect(readdirSync(root)).toEqual([]);
  });

  // The default config's global allowlist skips these names; the copies
  // carry none of them, only the endings the path-scoped rules need.
  test("copies each file under a name of ours, keeping only rule endings", async () => {
    const seen = join(dir, "names");
    const executable = fake(
      `(cd "$PWD/tree" && /usr/bin/find . -type f | /usr/bin/sort) >${seen}\nprintf '[]'`,
    );
    await gitleaksScanner({ executable, scratchRoot: scratch() }).scan(
      [
        "go.sum",
        "refs/package-lock.json",
        "scripts/gitleaks.toml",
        "icon.svg",
        "vendor/github.com/x/y.go",
        "deploy/secret.yaml",
        "infra/main.TF",
        "nuget.config",
        "certs/key.pfx",
        "site/index.php",
      ].map((path) => text(path)),
    );
    expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual([
      "./0/f",
      "./1/f",
      "./2/f",
      "./3/f",
      "./4/f",
      "./5/f.yaml",
      "./6/f.TF",
      "./7/f.nuget.config",
      "./8/f.pfx",
      "./9/f.php",
    ]);
  });

  test("the leaks-found line gitleaks writes with findings is not a warning", async () => {
    const result = await gitleaksScanner({
      executable: fake(
        `echo '6:11PM WRN leaks found: 1' >&2\n${report("0/f", 2)}`,
      ),
      scratchRoot: scratch(),
    }).scan([text("a.sh", "x\ny\n")]);
    expect(result).toEqual({
      kind: "scanned",
      findings: [{ rule: "a", path: "a.sh", line: 2 }],
    });
  });

  test("a file that is not rule 3's text is copied as it is, lines unshifted", async () => {
    const seen = join(dir, "binary");
    const bytes = [
      Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a),
      Uint8Array.of(0x61, 0x00, 0x62),
    ];
    const result = await gitleaksScanner({
      executable: fake(
        `/bin/cat "$PWD/tree/0/f" >${seen}.0\n/bin/cat "$PWD/tree/1/f" >${seen}.1\nprintf '[{"RuleID":"a","File":"%s/tree/1/f","StartLine":1}]' "$PWD"`,
      ),
      scratchRoot: scratch(),
    }).scan(bytes.map((b, i) => ({ path: `m${i}.png`, bytes: b })));
    expect(result).toEqual({
      kind: "scanned",
      findings: [{ rule: "a", path: "m1.png", line: 1 }],
    });
    expect(readFileSync(`${seen}.0`)).toEqual(Buffer.from(bytes[0] ?? []));
    expect(readFileSync(`${seen}.1`)).toEqual(Buffer.from(bytes[1] ?? []));
  });

  test("an empty report is a scan with no findings", async () => {
    const executable = fake("printf '[]'");
    expect(
      await gitleaksScanner({ executable, scratchRoot: scratch() }).scan([]),
    ).toEqual({ kind: "scanned", findings: [] });
  });

  test("kills the whole process group past the time limit and keeps no copy", async () => {
    const pidFile = join(dir, "timeout.pid");
    const executable = fake(
      `/bin/sleep 30 &\necho $! >${pidFile}\n/bin/sleep 30`,
    );
    const root = scratch();
    const started = performance.now();
    // Long enough for the shell to write the pid file under a loaded runner.
    const result = await gitleaksScanner({
      executable,
      scratchRoot: root,
      timeoutMs: 1000,
    }).scan([text("a.md")]);
    expect(result).toEqual({
      kind: "failed",
      reason: "timeout",
      detail: "gitleaks exceeded 1000ms",
    });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(readdirSync(root)).toEqual([]);
    await Bun.sleep(100);
    expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  test("answers at the time limit when the leader is gone but a child holds the pipes", async () => {
    const executable = fake("/bin/sleep 3 &\nexit 0");
    const started = performance.now();
    const result = await gitleaksScanner({
      executable,
      scratchRoot: scratch(),
      timeoutMs: 200,
    }).scan([]);
    expect(result).toMatchObject({ kind: "failed", reason: "timeout" });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("kills a report that grows past its limit", async () => {
    const pidFile = join(dir, "limit.pid");
    const executable = fake(`/usr/bin/yes '[]' &\necho $! >${pidFile}\nwait`);
    const result = await gitleaksScanner({
      executable,
      scratchRoot: scratch(),
      reportLimitBytes: 1000,
    }).scan([]);
    expect(result).toEqual({
      kind: "failed",
      reason: "output_limit",
      detail: "report over 1000 bytes",
    });
    await Bun.sleep(100);
    expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
  });

  test.each([
    [
      "an error exit",
      "echo 'FTL unable to load config' >&2\nexit 1",
      "tool_failed",
    ],
    [
      "a warning on a clean exit",
      "echo 'WRN skipping file: could not get info' >&2\nprintf '[]'",
      "tool_failed",
    ],
    [
      "stderr past what is kept",
      "/usr/bin/head -c 3000 /dev/zero | /usr/bin/tr '\\0' '\\n' >&2\necho 'WRN skipping file' >&2\nprintf '[]'",
      "tool_failed",
    ],
    [
      "a warning after the leaks line",
      "echo '6:11PM WRN leaks found: 1' >&2\necho '6:11PM WRN skipping file' >&2\nprintf '[]'",
      "tool_failed",
    ],
    ["a report that is not JSON", "printf 'nope'", "unreadable_report"],
    ["a report that is not a list", "printf '{}'", "unreadable_report"],
    [
      "a finding outside our copy",
      'printf \'[{"RuleID":"a","File":"/etc/x","StartLine":1}]\'',
      "unreadable_report",
    ],
    [
      "a finding in a file we did not write",
      report("9/f"),
      "unreadable_report",
    ],
    ["a finding on line 0", report("0/f", 0), "unreadable_report"],
    ["a finding past the last line", report("0/f", 2), "unreadable_report"],
    [
      "a finding with no line",
      'printf \'[{"RuleID":"a","File":"%s/tree/0/f"}]\' "$PWD"',
      "unreadable_report",
    ],
  ])("%s is a failure, not a pass", async (_name, body, reason) => {
    const result = await gitleaksScanner({
      executable: fake(body),
      scratchRoot: scratch(),
    }).scan([text("a")]);
    expect(result).toMatchObject({ kind: "failed", reason });
  });

  test("an error exit names the status and the first error line", async () => {
    const result = await gitleaksScanner({
      executable: fake(
        "echo >&2\necho 'FTL unable to load config' >&2\necho 'more' >&2\nexit 1",
      ),
      scratchRoot: scratch(),
    }).scan([]);
    expect(result).toEqual({
      kind: "failed",
      reason: "tool_failed",
      detail: "exit 1: FTL unable to load config",
    });
    const warned = await gitleaksScanner({
      executable: fake("echo 'WRN one' >&2\necho 'WRN two' >&2\nprintf '[]'"),
      scratchRoot: scratch(),
    }).scan([]);
    expect(warned).toEqual({
      kind: "failed",
      reason: "tool_failed",
      detail: "warning: WRN one",
    });
  });

  test("a missing executable is a failure", async () => {
    const result = await gitleaksScanner({
      executable: join(dir, "missing"),
      scratchRoot: scratch(),
    }).scan([]);
    expect(result).toMatchObject({ kind: "failed", reason: "tool_failed" });
  });

  test("a scratch directory that cannot be made is a failure, and frees its slot", async () => {
    const scanner = gitleaksScanner({
      executable: fake("printf '[]'"),
      scratchRoot: join(dir, "no-such-dir"),
      maxConcurrent: 1,
    });
    expect(await scanner.scan([])).toMatchObject({
      kind: "failed",
      reason: "tool_failed",
    });
    expect(await scanner.scan([])).toMatchObject({
      kind: "failed",
      reason: "tool_failed",
    });
    expect(existsSync(join(dir, "no-such-dir"))).toBe(false);
  });

  test.each([
    "/etc/passwd",
    "../x",
    "a/../../x",
    "a//b",
    "./a",
    "a/",
    "",
    "a\0b",
  ])("refuses the path %p before making a copy", async (path) => {
    const seen = join(dir, `refused-${++made}`);
    const root = scratch();
    const result = await gitleaksScanner({
      executable: fake(`echo ran >${seen}\nprintf '[]'`),
      scratchRoot: root,
    }).scan([text("ok.md"), text(path)]);
    expect(result).toMatchObject({ kind: "failed", reason: "input_rejected" });
    expect(readdirSync(root)).toEqual([]);
    expect(existsSync(seen)).toBe(false);
  });

  test("refuses a path given twice", async () => {
    const result = await gitleaksScanner({
      executable: fake("printf '[]'"),
      scratchRoot: scratch(),
    }).scan([text("a", "x"), text("a", "y")]);
    expect(result).toMatchObject({ kind: "failed", reason: "input_rejected" });
  });

  test("a third and fourth scan at once wait their turn and are scanned, two at a time", async () => {
    const running = join(dir, `running-${++made}`);
    const seen = join(dir, `seen-${made}`);
    const scanner = gitleaksScanner({
      executable: fake(
        [
          `/bin/mkdir -p ${running}/$$`,
          `/bin/ls ${running} | /usr/bin/wc -l >> ${seen}`,
          "/bin/sleep 0.3",
          `/bin/rmdir ${running}/$$`,
          "printf '[]'",
        ].join("\n"),
      ),
      scratchRoot: scratch(),
    });
    const scans = await Promise.all(
      [1, 2, 3, 4].map(() => scanner.scan([text("a")])),
    );
    expect(scans).toEqual(
      Array.from({ length: 4 }, () => ({ kind: "scanned", findings: [] })),
    );
    const counts = readFileSync(seen, "utf8").trim().split("\n").map(Number);
    expect(counts).toHaveLength(4);
    expect(Math.max(...counts)).toBeLessThanOrEqual(GITLEAKS_MAX_CONCURRENT);
    expect(GITLEAKS_MAX_CONCURRENT).toBe(2);
  });

  test("a scan nobody waits on goes after the scans people wait on, the push's before the daily one's", async () => {
    const scanner = gitleaksScanner({
      executable: fake("/bin/sleep 0.2\nprintf '[]'"),
      scratchRoot: scratch(),
      maxConcurrent: 1,
    });
    const ended: string[] = [];
    const track = (name: string, scheduled?: ScheduledCheck) =>
      scanner.scan([], scheduled).then((scan) => {
        ended.push(`${name}:${scan.kind}`);
      });
    await Promise.all([
      track("first"),
      track("daily", "daily"),
      track("push-1", "push"),
      track("push-2", "push"),
      track("upload"),
    ]);
    expect(ended).toEqual([
      "first:scanned",
      "upload:scanned",
      "push-1:scanned",
      "push-2:scanned",
      "daily:scanned",
    ]);
  });

  test("a scan still waiting when its deadline passes leaves without running", async () => {
    const started = join(dir, `started-${++made}`);
    const scanner = gitleaksScanner({
      executable: fake(`printf x >> ${started}\n/bin/sleep 0.5\nprintf '[]'`),
      scratchRoot: scratch(),
      maxConcurrent: 1,
    });
    const first = scanner.scan([]);
    const late = runWithDeadline(
      new RequestDeadline(performance.now() + 100),
      () => scanner.scan([]),
    );
    expect(await late).toEqual({
      kind: "failed",
      reason: "timeout",
      detail: "the deadline passed while the scan waited",
    });
    expect(await first).toEqual({ kind: "scanned", findings: [] });
    expect(readFileSync(started, "utf8")).toBe("x");
  });
});
