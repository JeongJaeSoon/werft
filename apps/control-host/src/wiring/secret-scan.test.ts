import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import type { PushScanResult, ScheduledCheck } from "@werft-ai/platform";
import {
  fakeSecret,
  slowToSearch,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";
import {
  INLINE_SCAN_BYTES,
  pushSecretScanner,
  type ScanThread,
  scanThread,
  skillSecretScanner,
  textSecretScanner,
} from "./secret-scan.ts";
import {
  SCAN_OVERLAP_BYTES,
  SCAN_PIECE_BYTES,
  scanFiles,
} from "./secret-scan-files.ts";

const dir = mkdtempSync(join(tmpdir(), "secret-scan-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let made = 0;

const secret = fakeSecret("github-pat");
const text = (path: string, content = "x") => ({
  path,
  bytes: new TextEncoder().encode(content),
});
const onDisk = (content: string | Uint8Array) => {
  const from = join(dir, `file-${++made}`);
  writeFileSync(from, content);
  return from;
};
/** A thread that runs `body` in place of the scan. */
const threadOf = (body: string) => {
  const entry = join(dir, `thread-${++made}.ts`);
  writeFileSync(
    entry,
    `import { parentPort } from "node:worker_threads";\n${body}\n`,
  );
  return scanThread(pathToFileURL(entry));
};
const clean = { kind: "scanned", findings: [] } as const;
/** `run`, and the longest this process's event loop stood still meanwhile. */
async function longestHold<T>(run: () => Promise<T>) {
  let longest = 0;
  let last = performance.now();
  const tick = () => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  };
  const ticking = setInterval(tick, 5);
  const started = performance.now();
  const result = await run();
  const took = performance.now() - started;
  clearInterval(ticking);
  tick();
  return { result, longest, took };
}
/** Larger than what is scanned beside requests. */
const large = "lorem ipsum dolor\n".repeat(INLINE_SCAN_BYTES / 16);

describe("a push, a skill and a text for GitHub are read the same way", () => {
  const scans = {
    push: (bytes: Uint8Array) =>
      pushSecretScanner().scan([{ path: "a", from: onDisk(bytes) }]),
    skill: (bytes: Uint8Array) =>
      skillSecretScanner().scan([{ path: "a", bytes }]),
    text: (bytes: Uint8Array) =>
      textSecretScanner().scan([{ path: "a", bytes }]),
  };
  for (const [what, scan] of Object.entries(scans)) {
    const linesOf = async (bytes: Uint8Array) => {
      const result = await scan(bytes);
      if (result.kind === "failed") throw new Error(result.reason);
      return result.findings.map(({ line }) => line).sort((a, b) => a - b);
    };

    test(`${what}: a long one to its end, also across the ends of its pieces, each place once`, async () => {
      const step = SCAN_PIECE_BYTES - SCAN_OVERLAP_BYTES;
      const bytes = Buffer.from(
        `${"x ".repeat(49)}x\n`.repeat(Math.ceil((step * 2 + 1000) / 100)),
      );
      const at = [200, step - 20, SCAN_PIECE_BYTES - 20, step * 2 + 500].map(
        (offset) => Math.floor(offset / 100) * 100,
      );
      // Over two lines' end each, so that none lies whole within a line.
      for (const offset of at) bytes.write(` ${secret} `, offset + 40);
      expect(await linesOf(bytes)).toEqual(
        at.map((offset) => offset / 100 + 1),
      );
    }, 20_000);

    test(`${what}: UTF-16 as its text, with or without a mark`, async () => {
      for (const mark of ["\ufeff", ""]) {
        const little = Buffer.from(`${mark}one\n두 줄\n${secret}\n`, "utf16le");
        expect(await linesOf(little)).toEqual([3]);
        expect(await linesOf(Buffer.from(little).swap16())).toEqual([3]);
      }
    });

    test(`${what}: one that is not text`, async () => {
      const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff];
      expect(
        await linesOf(Buffer.concat([Buffer.from(head), Buffer.from(secret)])),
      ).toEqual([3]);
      expect(await linesOf(Uint8Array.from(head))).toEqual([]);
    });
  }
});

test("nothing in the files lets a value by: a comment, a settings file, a name the rules skip", async () => {
  const line = `token = "${secret}"\n`;
  const files = [
    text("allowed.sh", `${line.trimEnd()} # gitleaks:allow\n`),
    text(".gitleaksignore", "run.sh:github-pat:1\n"),
    text(".gitleaks.toml", '[allowlist]\npaths = [".*"]\n'),
    text("go.sum", line),
    text("package-lock.json", line),
    text("image.svg", line),
    text("node_modules/x/gitleaks.toml", line),
    text("node_modules/x/main.tf", line),
    text("run.sh", line),
    text("vendor/github.com/x.yaml", line),
  ];
  const result = await skillSecretScanner().scan(files);
  expect(result).toEqual({
    kind: "scanned",
    findings: [
      "allowed.sh",
      "go.sum",
      "image.svg",
      "node_modules/x/gitleaks.toml",
      "node_modules/x/main.tf",
      "package-lock.json",
      "run.sh",
      "vendor/github.com/x.yaml",
    ].map((path) => ({ rule: "github-pat", path, line: 1 })),
  });
});

test("one place is named once, by the rule an ignore file knows it by", async () => {
  const value = fakeSecret("github-pat", 1);
  const result = await textSecretScanner().scan([
    text("a", `export GITHUB_TOKEN=${value}\n`),
  ]);
  expect(result).toEqual({
    kind: "scanned",
    findings: [{ at: 0, rule: "github-pat", line: 1, lastLine: 1 }],
  });
});

test("a value over several lines is told with the last of them", async () => {
  const key = fakeSecret("private-key");
  const result = await textSecretScanner().scan([text("a", `one\n${key}\n`)]);
  if (result.kind === "failed") throw new Error(result.reason);
  expect(result.findings).toEqual([
    {
      at: 0,
      rule: "private-key",
      line: 2,
      lastLine: 1 + key.trimEnd().split("\n").length,
    },
  ]);
});

describe("a scan that did not end is a failure, never `scanned`", () => {
  test("a file that is gone", async () => {
    expect(
      await pushSecretScanner().scan([{ from: join(dir, "gone"), path: "a" }]),
    ).toEqual({ kind: "failed", reason: "tool_failed", detail: "ENOENT" });
  });

  test("a search that fails", async () => {
    const failed = {
      kind: "failed",
      reason: "timeout",
      detail: "TIME_LIMIT",
    } as const;
    const files = [text("a", secret)];
    // In place of the thread, whose own search would not fail.
    const thread = { run: scanFiles };
    const skill = whileChecksFail(() =>
      skillSecretScanner({ thread }).scan(files),
    );
    expect(await skill).toEqual(failed);
    const written = whileChecksFail(() =>
      textSecretScanner({ thread }).scan(files),
    );
    expect(await written).toEqual(failed);
  });

  test("a text past its time limit, beside requests and on the thread", async () => {
    const slow = { kind: "failed", reason: "timeout" };
    expect(await scanFiles([text("a", large)], 0)).toMatchObject(slow);
    const scanner = textSecretScanner({ timeoutMs: 0 });
    expect(await scanner.scan([text("a", large + secret)])).toMatchObject(slow);
  });

  test("a small text that is slow to read is read to its end on the thread, and holds no request up", async () => {
    const ran: number[] = [];
    const real = scanThread();
    const thread: ScanThread = {
      run(files, limit) {
        ran.push(files.length);
        return real.run(files, limit);
      },
    };
    const scanner = textSecretScanner({ thread, timeoutMs: 30_000 });
    const { result, longest } = await longestHold(() =>
      scanner.scan([text("a", slowToSearch(200_000))]),
    );
    expect(result.kind).toBe("scanned");
    expect(ran).toEqual([1]);
    expect(longest).toBeLessThan(500);
  }, 40_000);

  test("a thread that hangs is dropped at the limit, and the next scan runs", async () => {
    // Hangs on its first scan alone: the one started after it is another.
    const mark = join(dir, `hung-${++made}`);
    const thread = threadOf(`
      import { existsSync, writeFileSync } from "node:fs";
      parentPort.on("message", () => {
        if (!existsSync(${JSON.stringify(mark)})) {
          writeFileSync(${JSON.stringify(mark)}, "");
          for (;;) {}
        }
        parentPort.postMessage({ kind: "scanned", findings: [] });
      });`);
    const scanner = pushSecretScanner({ thread, timeoutMs: 200 });
    const file = [{ path: "a", from: onDisk("x") }];
    const started = performance.now();
    expect(await scanner.scan(file)).toMatchObject({ reason: "timeout" });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(await scanner.scan(file)).toEqual(clean);
  });

  test("a thread that breaks fails its scan, and the next scan runs", async () => {
    const mark = join(dir, `broke-${++made}`);
    const thread = threadOf(`
      import { existsSync, writeFileSync } from "node:fs";
      parentPort.on("message", () => {
        if (!existsSync(${JSON.stringify(mark)})) {
          writeFileSync(${JSON.stringify(mark)}, "");
          throw new Error("broke");
        }
        parentPort.postMessage({ kind: "scanned", findings: [] });
      });`);
    const scanner = pushSecretScanner({ thread });
    const file = [{ path: "a", from: onDisk("x") }];
    expect(await scanner.scan(file)).toMatchObject({ reason: "tool_failed" });
    expect(await scanner.scan(file)).toEqual(clean);
  });
});

test("the time a new process takes to prepare the rules is not the time of its first scan", () => {
  // In a process of its own: this one has them prepared.
  const { stdout } = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `const { whileFinding } = await import("@werft-ai/testkit/secret-shapes");
      const { scanFiles } = await import("./secret-scan-files.ts");
      let clock = 0;
      performance.now = () => clock;
      const files = ["a", "b"].map((path) => ({ path, bytes: new Uint8Array(1) }));
      // Only what prepares the rules is asked without a limit.
      const scanned = await whileFinding((text, options) => {
        if (options === undefined) clock += 500;
        return [];
      }, () => scanFiles(files, 30));
      console.log(JSON.stringify({ scanned, clock }));`,
    ],
    { cwd: import.meta.dir },
  );
  expect(JSON.parse(stdout.toString())).toEqual({ scanned: clean, clock: 500 });
});

test("the thread gets none of this process's environment", async () => {
  process.env.WERFT_SECRET_SCAN_TEST_INHERITED = "1";
  const thread =
    threadOf(`parentPort.on("message", () => parentPort.postMessage({
    kind: "failed", reason: "tool_failed",
    detail: String(process.env.WERFT_SECRET_SCAN_TEST_INHERITED) }));`);
  const result = await thread.run([], 1_000);
  delete process.env.WERFT_SECRET_SCAN_TEST_INHERITED;
  expect(result).toMatchObject({ detail: "undefined" });
});

test("this process's event loop keeps turning while a large input is read", async () => {
  // Some two seconds of reading.
  const bytes = new TextEncoder().encode(large.repeat(64));
  const from = onDisk(bytes);
  const { result, longest, took } = await longestHold(() =>
    pushSecretScanner().scan([{ path: "a", from }]),
  );
  expect(result).toEqual(clean);
  expect(longest).toBeLessThan(took / 4);
}, 60_000);

describe("whose turn it is on the thread", () => {
  /** Answers after `ms`; `ran` is how many scans it was given. */
  function slowThread(ms: number) {
    const thread: ScanThread & { ran: number } = {
      ran: 0,
      async run(): Promise<PushScanResult> {
        thread.ran += 1;
        await Bun.sleep(ms);
        return clean;
      },
    };
    return thread;
  }
  const big = [text("a", large)];

  test("a scan nobody waits on goes after the scans people wait on, the push's before the daily one's", async () => {
    const scanner = skillSecretScanner({ thread: slowThread(50) });
    const ended: string[] = [];
    const track = (name: string, scheduled?: ScheduledCheck) =>
      scanner.scan(big, scheduled).then(({ kind }) => {
        ended.push(`${name}:${kind}`);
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
    const thread = slowThread(300);
    const scanner = skillSecretScanner({ thread });
    const first = scanner.scan(big);
    const late = runWithDeadline(
      new RequestDeadline(performance.now() + 100),
      () => scanner.scan(big),
    );
    expect(await late).toEqual({
      kind: "failed",
      reason: "timeout",
      detail: "the deadline passed while the scan waited",
    });
    expect(await first).toEqual(clean);
    expect(thread.ran).toBe(1);
  });
});

test.each(["/etc/x", "../x", "a/../x", "a//x", "./x", "", "a\0b"])(
  "refuses a path that names no file of a skill: %j",
  async (path) => {
    const result = await skillSecretScanner().scan([text("ok.md"), text(path)]);
    expect(result).toMatchObject({ kind: "failed", reason: "input_rejected" });
  },
);

test("refuses a path given twice", async () => {
  const result = await skillSecretScanner().scan([text("a"), text("a", "y")]);
  expect(result).toMatchObject({ kind: "failed", reason: "input_rejected" });
});
