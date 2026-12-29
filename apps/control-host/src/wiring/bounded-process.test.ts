import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { Hono } from "hono";
import type { ApiEnvironment } from "../api/app.ts";
import { requestDeadline } from "../api/deadline.ts";
import { boundedTurns, runBounded } from "./bounded-process.ts";

const never = new Promise<never>(() => {});

describe("boundedTurns", () => {
  test("a waiter leaves the line before its deadline, with time left for its caller's answer", async () => {
    const inTurn = boundedTurns(1);
    void inTurn(
      undefined,
      () => "waited out",
      () => never,
    );
    const deadline = new RequestDeadline(performance.now() + 1_500);
    let leftWith = Number.NaN;
    const answer = await runWithDeadline(deadline, () =>
      inTurn(
        undefined,
        () => {
          leftWith = deadline.remainingMs();
          return "waited out";
        },
        async () => "ran",
      ),
    );
    expect(answer).toBe("waited out");
    expect(leftWith).toBeGreaterThan(500);
  });

  test("a request that waited out its turn answers the check's own failure, not the deadline's 503", async () => {
    const inTurn = boundedTurns(1);
    void inTurn(
      undefined,
      () => "waited out",
      () => never,
    );
    const app = new Hono<ApiEnvironment>();
    app.use(
      "*",
      requestDeadline({
        deadlineMs: 1_500,
        logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        expired: () => new Error("deadline"),
      }),
    );
    app.get("/check", async (context) => {
      const answer = await inTurn(
        undefined,
        () => "gate_unavailable",
        async () => "checked",
      );
      // What a real handler still does between the check and its answer.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return context.json({ answer });
    });
    app.onError((error, context) => context.text(error.message, 503));

    const response = await app.request("/check");
    expect(await response.text()).toBe('{"answer":"gate_unavailable"}');
    expect(response.status).toBe(200);
  });

  test("a deadline already past when a slot is free runs nothing and gives the slot back", async () => {
    const inTurn = boundedTurns(1);
    let ran = 0;
    const answer = await runWithDeadline(
      new RequestDeadline(performance.now() - 1),
      () =>
        inTurn(
          undefined,
          () => "waited out",
          async () => {
            ran += 1;
            return "ran";
          },
        ),
    );
    expect(answer).toBe("waited out");
    expect(ran).toBe(0);
    expect(
      await inTurn(
        undefined,
        () => "waited out",
        async () => "next",
      ),
    ).toBe("next");
  });
});

test("a run is given nothing of this process's environment", async () => {
  const word = `a plain word ${crypto.randomUUID()}`;
  process.env.BOUNDED_PROCESS_TEST = word;
  try {
    const run = await runBounded("/usr/bin/env", [], tmpdir(), {
      name: "check",
      timeoutMs: 5_000,
      reportLimitBytes: 64 * 1024,
    });
    expect(run).toMatchObject({ kind: "exited", code: 0 });
    expect(JSON.stringify(run)).not.toContain(word);
    expect(run.kind === "exited" && run.stdout.toString()).not.toContain(word);
  } finally {
    delete process.env.BOUNDED_PROCESS_TEST;
  }
});

test("a run whose leader is gone but whose child holds the pipes ends at its time limit", async () => {
  const started = performance.now();
  const run = await runBounded(
    "/bin/sh",
    ["-c", "/bin/sleep 3 &\nexit 0"],
    tmpdir(),
    { name: "check", timeoutMs: 200, reportLimitBytes: 1024 },
  );
  expect(run).toMatchObject({ kind: "failed", reason: "timeout" });
  expect(performance.now() - started).toBeLessThan(2000);
});

// The 30 s upload deadline and the checks' times, all at a fifth: the margin
// before the deadline (LEAVES_BEFORE_DEADLINE_MS) stays a real second.
describe("a check that has its turn and runs past the request deadline", () => {
  const DEADLINE_MS = 6_000;
  const dir = mkdtempSync(join(tmpdir(), "bounded-deadline-test-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let made = 0;

  /** A stand-in for a check; `body` is what it does after it logs its start. */
  function stand(body: string) {
    const id = ++made;
    const log = join(dir, `pids-${id}`);
    const counts = join(dir, `counts-${id}`);
    const path = join(dir, `fake-${id}.sh`);
    writeFileSync(
      path,
      [
        "#!/bin/sh",
        "n=1",
        `for p in $(/bin/cat ${log} 2>/dev/null); do kill -0 $p 2>/dev/null && n=$((n+1)); done`,
        `echo $$ >> ${log}`,
        `echo $n >> ${counts}`,
        body,
        "",
      ].join("\n"),
    );
    chmodSync(path, 0o755);
    const inTurn = boundedTurns(2);
    return {
      check: () =>
        inTurn<string>(
          undefined,
          () => "timeout",
          async (limitMs) => {
            const run = await runBounded(path, [], dir, {
              name: "check",
              // Longer than any check here: only the deadline may stop one.
              timeoutMs: Math.min(60_000, limitMs),
              reportLimitBytes: 1024,
            });
            if (run.kind === "failed") return run.reason;
            return run.code === 0 ? "judged" : "tool_failed";
          },
        ),
      started: () => readFileSync(log, "utf8").trim().split("\n").map(Number),
      concurrent: () =>
        readFileSync(counts, "utf8").trim().split("\n").map(Number),
    };
  }

  /** `count` uploads at once; each is `earlierMs` into its request when it asks for the check. */
  async function uploads(
    check: ReturnType<typeof stand>["check"],
    count: number,
    earlierMs = 0,
  ) {
    const app = new Hono<ApiEnvironment>();
    app.use(
      "*",
      requestDeadline({
        deadlineMs: DEADLINE_MS,
        logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        expired: () => new Error("BACKEND_UNAVAILABLE"),
      }),
    );
    app.get("/upload", async (context) => {
      await new Promise((resolve) => setTimeout(resolve, earlierMs));
      const answer = await check();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return context.text(
        answer === "judged" ? answer : `gate_unavailable:${answer}`,
      );
    });
    app.onError((error, context) => context.text(error.message, 503));
    const answers = await Promise.all(
      Array.from({ length: count }, async () => {
        const response = await app.request("/upload");
        return `${response.status} ${await response.text()}`;
      }),
    );
    return answers.sort();
  }

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const gone = async (pids: number[]) => {
    await Bun.sleep(200);
    return pids.filter(alive);
  };

  test("a third and fourth upload behind a 20 s check answer gate_unavailable, not the deadline's 503", async () => {
    const check = stand("/bin/sleep 4\nprintf '[]'");
    const answers = await uploads(check.check, 4);
    expect(answers).toEqual([
      "200 gate_unavailable:timeout",
      "200 gate_unavailable:timeout",
      "200 judged",
      "200 judged",
    ]);
    expect(check.concurrent()).toHaveLength(4);
    expect(Math.max(...check.concurrent())).toBeLessThanOrEqual(2);
    expect(await gone(check.started())).toEqual([]);
  }, 30_000);

  test("a lone 25 s check that outlasts what its request has left answers gate_unavailable", async () => {
    const check = stand("/bin/sleep 5.5\nprintf '[]'");
    const started = performance.now();
    const answers = await uploads(check.check, 1, 1_000);
    expect(answers).toEqual(["200 gate_unavailable:timeout"]);
    expect(performance.now() - started).toBeLessThan(DEADLINE_MS);
    expect(await gone(check.started())).toEqual([]);
  }, 30_000);

  test("a fifth upload behind 11 s slow failures answers gate_unavailable, not the deadline's 503", async () => {
    const check = stand("/bin/sleep 2.2\nexit 1");
    const answers = await uploads(check.check, 5);
    expect(answers).toEqual([
      "200 gate_unavailable:timeout",
      "200 gate_unavailable:tool_failed",
      "200 gate_unavailable:tool_failed",
      "200 gate_unavailable:tool_failed",
      "200 gate_unavailable:tool_failed",
    ]);
    expect(check.concurrent()).toHaveLength(5);
    expect(Math.max(...check.concurrent())).toBeLessThanOrEqual(2);
    expect(await gone(check.started())).toEqual([]);
  }, 30_000);
});
