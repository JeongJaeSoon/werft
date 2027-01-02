import { describe, expect, test } from "bun:test";
import { createProxyLogger } from "./logger.ts";
import { createReportLine } from "./report-line.ts";

async function until(done: () => boolean, ms = 2_000): Promise<void> {
  for (let waited = 0; waited < ms && !done(); waited += 5) await Bun.sleep(5);
}

// The line's pauses, kept instead of scheduled: the test reads each length
// and ends the pause itself. Only the line given `wait` lands here, so a timer
// another file left running in this process cannot.
function heldPauses(): {
  pauses: Array<{ ms: number; end: () => void }>;
  wait: (end: () => void, ms: number) => void;
} {
  const pauses: Array<{ ms: number; end: () => void }> = [];
  return { pauses, wait: (end, ms) => void pauses.push({ ms, end }) };
}

describe("createReportLine", () => {
  test("sends sixteen at a time and the rest in order as each ends", async () => {
    const started: number[] = [];
    const answers: Array<(response: Response) => void> = [];
    const report = createReportLine<number>({
      kind: "test",
      logger: createProxyLogger("error", () => {}),
      fieldsOf: (n) => ({ n }),
      send: (n) => {
        started.push(n);
        return new Promise((resolve) => answers.push(resolve));
      },
    });
    for (let n = 0; n < 20; n++) report(n);
    expect(started).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);

    answers[0]?.(new Response(null, { status: 204 }));
    await until(() => started.length === 17);
    expect(started.length).toBe(17);
    expect(started[16]).toBe(16);

    for (let i = 1; i < 20; i++) {
      await until(() => answers.length > i);
      answers[i]?.(new Response(null, { status: 204 }));
    }
    await until(() => started.length === 20);
    expect(started).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
  });

  test("a report the control host could not take stays in line and goes again first", async () => {
    const sent: string[] = [];
    const logged: string[] = [];
    let busyOnce = true;
    const report = createReportLine<string>({
      kind: "test",
      logger: createProxyLogger("warn", (line) => logged.push(line)),
      fieldsOf: (name) => ({ name }),
      sentAtOnce: 1,
      send: async (name) => {
        sent.push(name);
        if (name === "a" && busyOnce) {
          busyOnce = false;
          return new Response(null, {
            status: 503,
            headers: { "retry-after": "0" },
          });
        }
        return new Response(null, { status: 204 });
      },
    });
    report("a");
    report("b");
    report("c");
    await Bun.sleep(200);
    expect(sent).toEqual(["a"]);
    await until(() => sent.length === 4);
    expect(sent).toEqual(["a", "a", "b", "c"]);
    expect(logged.map((line) => JSON.parse(line).fields)).toEqual([
      { kind: "test", name: "a", status: 503, waiting: 3 },
    ]);
  });

  test("a report whose sending threw stays in line and goes again after a pause", async () => {
    const sent: string[] = [];
    let failOnce = true;
    const report = createReportLine<string>({
      kind: "test",
      logger: createProxyLogger("error", () => {}),
      fieldsOf: (name) => ({ name }),
      sentAtOnce: 1,
      send: async (name) => {
        sent.push(name);
        if (failOnce) {
          failOnce = false;
          throw new Error("connection refused");
        }
        return new Response(null, { status: 204 });
      },
    });
    report("a");
    report("b");
    await Bun.sleep(50);
    expect(sent).toEqual(["a"]);
    await until(() => sent.length === 3);
    expect(sent).toEqual(["a", "a", "b"]);
  });

  test("400, 401 and 413 leave the line with a warning naming status, kind and count", async () => {
    const sent: string[] = [];
    const logged: string[] = [];
    const statusOf = new Map([
      ["a", 400],
      ["b", 401],
      ["c", 413],
      ["d", 204],
    ]);
    const report = createReportLine<string>({
      kind: "package hold",
      logger: createProxyLogger("warn", (line) => logged.push(line)),
      fieldsOf: (name) => ({ name }),
      sentAtOnce: 1,
      send: async (name) => {
        sent.push(name);
        return new Response(null, { status: statusOf.get(name) ?? 500 });
      },
    });
    for (const name of ["a", "b", "c", "d"]) report(name);
    await until(() => sent.length === 4);
    await Bun.sleep(20);
    expect(sent).toEqual(["a", "b", "c", "d"]);
    expect(
      logged.map((line) => {
        const { message, fields } = JSON.parse(line);
        return { message, fields };
      }),
    ).toEqual([
      {
        message: "Report refused, removed from line",
        fields: { kind: "package hold", name: "a", status: 400, removed: 1 },
      },
      {
        message: "Report refused, removed from line",
        fields: { kind: "package hold", name: "b", status: 401, removed: 2 },
      },
      {
        message: "Report refused, removed from line",
        fields: { kind: "package hold", name: "c", status: 413, removed: 3 },
      },
    ]);
  });

  test.each([
    ["0", "0"],
    ["empty", ""],
  ])(
    "a retry-after of %s waits the doubling pause, not resending at once",
    async (_, retryAfter) => {
      let sends = 0;
      let busy = true;
      const report = createReportLine<number>({
        kind: "test",
        logger: createProxyLogger("error", () => {}),
        fieldsOf: (n) => ({ n }),
        send: async () => {
          sends += 1;
          return busy
            ? new Response(null, {
                status: 503,
                headers: { "retry-after": retryAfter },
              })
            : new Response(null, { status: 204 });
        },
      });
      for (let n = 0; n < 16; n++) report(n);
      await Bun.sleep(300);
      busy = false;
      expect(sends).toBe(16);
    },
  );

  test("a retry-after past thirty seconds pauses thirty seconds", async () => {
    const { pauses, wait } = heldPauses();
    const report = createReportLine<string>({
      kind: "test",
      logger: createProxyLogger("error", () => {}),
      fieldsOf: (name) => ({ name }),
      wait,
      send: async () =>
        new Response(null, {
          status: 503,
          // Past what a timer holds, it would fire at once.
          headers: { "retry-after": "2147484" },
        }),
    });
    report("a");
    await until(() => pauses.length === 1);
    expect(pauses.map((pause) => pause.ms)).toEqual([30_000]);
  });

  test("sixteen sent together and failing count as one failure", async () => {
    const { pauses, wait } = heldPauses();
    let sends = 0;
    const report = createReportLine<number>({
      kind: "test",
      logger: createProxyLogger("error", () => {}),
      fieldsOf: (n) => ({ n }),
      wait,
      send: async () => {
        sends += 1;
        throw new Error("connection refused");
      },
    });
    // A pause another file's line asks for while this one runs.
    const stray = setTimeout(() => {}, 2_500);
    try {
      for (let n = 0; n < 16; n++) report(n);
      await until(() => pauses.length === 1 && sends === 16);
      await Bun.sleep(20);
      pauses[0]?.end();
      await until(() => pauses.length === 2 && sends === 32);
      await Bun.sleep(20);
      expect(sends).toBe(32);
      expect(pauses.map((pause) => pause.ms)).toEqual([1_000, 2_000]);
    } finally {
      clearTimeout(stray);
    }
  });

  test("403, 429 and 500 keep the report in line to go again", async () => {
    const { pauses, wait } = heldPauses();
    const sent: string[] = [];
    const logged: string[] = [];
    const statusOnce = new Map([
      ["a", 403],
      ["b", 429],
      ["c", 500],
    ]);
    const report = createReportLine<string>({
      kind: "test",
      logger: createProxyLogger("warn", (line) => logged.push(line)),
      fieldsOf: (name) => ({ name }),
      sentAtOnce: 1,
      wait,
      send: async (name) => {
        sent.push(name);
        const status = statusOnce.get(name) ?? 204;
        statusOnce.delete(name);
        return new Response(null, { status });
      },
    });
    for (const name of ["a", "b", "c"]) report(name);
    for (let i = 1; i <= 3; i++) {
      await until(() => pauses.length === i);
      pauses[i - 1]?.end();
    }
    await until(() => sent.length === 6);
    expect(sent).toEqual(["a", "a", "b", "b", "c", "c"]);
    expect(
      logged.map((line) => {
        const { message, fields } = JSON.parse(line);
        return `${message} ${fields.status}`;
      }),
    ).toEqual([
      "Report not taken, kept in line 403",
      "Report not taken, kept in line 429",
      "Report not taken, kept in line 500",
    ]);
  });

  test("stop names what is still in line", async () => {
    const logged: string[] = [];
    const line = () =>
      createReportLine<string>({
        kind: "package hold",
        logger: createProxyLogger("warn", (line) => logged.push(line)),
        fieldsOf: (name) => ({ name }),
        sentAtOnce: 1,
        send: () => new Promise<Response>(() => {}),
      });
    line().stop();
    expect(logged).toEqual([]);
    const report = line();
    for (const name of ["a", "b", "c"]) report(name);
    report.stop();
    expect(
      logged.map((line) => {
        const { message, fields } = JSON.parse(line);
        return { message, fields };
      }),
    ).toEqual([
      {
        message: "Reports left in line at shutdown",
        fields: { kind: "package hold", waiting: 2, sending: 1, dropped: 3 },
      },
    ]);
  });

  test("a wait for the line to settle ends in its time though nothing answers, and a stopped line sends no more", async () => {
    const answers: Array<(response: Response) => void> = [];
    const report = createReportLine<string>({
      kind: "model call",
      logger: createProxyLogger("error", () => undefined),
      fieldsOf: (name) => ({ name }),
      sentAtOnce: 1,
      send: () => new Promise((resolve) => answers.push(resolve)),
    });
    for (const name of ["a", "b"]) report(name);
    const began = performance.now();
    await report.settled(50);
    expect(performance.now() - began).toBeGreaterThanOrEqual(45);
    report.stop();
    answers[0]?.(new Response(null, { status: 204 }));
    await report.settled();
    expect(answers.length).toBe(1);
  });
});
