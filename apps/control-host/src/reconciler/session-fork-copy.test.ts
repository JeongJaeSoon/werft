import { describe, expect, test } from "bun:test";
import { runSessionForkCopy } from "./session-fork-copy.ts";

type Pass = ReturnType<
  Parameters<typeof runSessionForkCopy>[0]["open"]
>["pass"];
type Worked = Awaited<ReturnType<Pass>>;

function scene(
  options: {
    dryRun?: boolean;
    open?: () => never;
    waiting?: boolean | (() => never);
    worked?: Worked | (() => never);
  } = {},
) {
  const lines: { fields: unknown; level: string; message: string }[] = [];
  const state = { budgets: [] as number[], closed: 0, opened: 0 };
  const run = () =>
    runSessionForkCopy({
      dryRun: options.dryRun === true,
      logger: {
        info: (message, fields) =>
          lines.push({ level: "info", message, fields }),
        warn: (message, fields) =>
          lines.push({ level: "warn", message, fields }),
      },
      async waiting() {
        return typeof options.waiting === "function"
          ? options.waiting()
          : options.waiting !== false;
      },
      open() {
        state.opened += 1;
        options.open?.();
        return {
          close() {
            state.closed += 1;
          },
          async pass({ budgetMs }) {
            state.budgets.push(budgetMs);
            return typeof options.worked === "function"
              ? options.worked()
              : (options.worked ?? null);
          },
        };
      },
    });
  return { lines, run, state };
}

const fail = (message: string) => (): never => {
  throw new Error(message);
};

describe("the reconciler's fork copy step", () => {
  test("opens no object store when no fork waits, or on a dry run", async () => {
    for (const options of [{ waiting: false }, { dryRun: true }]) {
      const { lines, run, state } = scene(options);
      await run();
      expect(state.opened).toBe(0);
      expect(lines).toEqual([]);
    }
  });

  test("gives one pass ten seconds and closes the store after it", async () => {
    const { lines, run, state } = scene({
      worked: {
        forkId: "fork-1",
        outcome: { status: "copied", checkpoint: {} as never },
      },
    });

    await run();

    expect(state).toEqual({ budgets: [10_000], closed: 1, opened: 1 });
    expect(lines).toEqual([
      {
        level: "info",
        message: "Session fork copy pass completed",
        fields: { fork_id: "fork-1", status: "copied" },
      },
    ]);
  });

  test("warns of a fork that failed, with its reason", async () => {
    const { lines, run } = scene({
      worked: {
        forkId: "fork-1",
        outcome: { status: "failed", reason: "source_missing", detail: "gone" },
      },
    });

    await run();

    expect(lines).toEqual([
      {
        level: "warn",
        message: "Session fork failed",
        fields: { fork_id: "fork-1", reason: "source_missing", detail: "gone" },
      },
    ]);
  });

  test("never fails the pass: settings it was not given, a store that throws and a database that throws are warnings", async () => {
    const skipped = async (options: Parameters<typeof scene>[0]) => {
      const { lines, run, state } = scene(options);
      await run();
      expect(lines.map((line) => [line.level, line.message])).toEqual([
        ["warn", "Session fork copy skipped"],
      ]);
      return state;
    };

    expect(
      await skipped({ open: fail("S3_BUCKET is required") }),
    ).toMatchObject({ closed: 0 });
    // The store was opened, so it is closed whatever the pass did.
    expect(await skipped({ worked: fail("socket hang up") })).toMatchObject({
      closed: 1,
    });
    expect(
      await skipped({ waiting: fail("connection terminated") }),
    ).toMatchObject({ opened: 0 });
  });

  test("a pass the store interrupted says the fork waits", async () => {
    const { lines, run } = scene({
      worked: {
        forkId: "fork-1",
        outcome: { status: "pending" },
        error: new Error("AccessDenied"),
      },
    });

    await run();

    expect(lines).toEqual([
      {
        level: "warn",
        message: "Session fork copy interrupted; the fork waits",
        fields: { fork_id: "fork-1", error: "Error: AccessDenied" },
      },
    ]);
  });
});
