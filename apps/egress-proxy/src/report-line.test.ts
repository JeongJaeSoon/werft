import { describe, expect, test } from "bun:test";
import { createProxyLogger } from "./logger.ts";
import { createReportLine } from "./report-line.ts";

async function until(done: () => boolean, ms = 2_000): Promise<void> {
  for (let waited = 0; waited < ms && !done(); waited += 5) await Bun.sleep(5);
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
});
