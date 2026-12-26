import { describe, expect, test } from "bun:test";
import type { SecurityLevel } from "@werft-ai/contracts";
import { LAUNCH_PLAN_BATCH, writeLaunchPlans } from "./launch-plans.ts";
import type { SchedulerLogger } from "./options.ts";
import type { InstalledIsolation } from "./ports/execution-backend.ts";
import type {
  LaunchPlanCandidate,
  LaunchPlanRecord,
  LaunchPlanWrite,
} from "./ports/scheduler-store.ts";

const BOTH: InstalledIsolation = { standard: true, highest: true };
const NEITHER: InstalledIsolation = { standard: false, highest: false };

const candidate = (
  sessionId: string,
  agentLevel: SecurityLevel | null,
): LaunchPlanCandidate => ({
  sessionId,
  workspaceId: `workspace-of-${sessionId}`,
  agentId: agentLevel === null ? null : `agent-of-${sessionId}`,
  agentLevel,
});

/** A store that lists `candidates` and writes what `write` answers for each. */
function fakeStore(
  candidates: LaunchPlanCandidate[],
  write: (plan: LaunchPlanRecord) => LaunchPlanWrite = () => "written",
) {
  const listed: Array<{ installed: InstalledIsolation; limit: number }> = [];
  const recorded: LaunchPlanRecord[] = [];
  return {
    listed,
    recorded,
    sessionsToPlan: async (input: {
      installed: InstalledIsolation;
      limit: number;
    }) => {
      listed.push(input);
      return candidates.slice(0, input.limit);
    },
    recordLaunchPlan: async (plan: LaunchPlanRecord) => {
      recorded.push(plan);
      return write(plan);
    },
  };
}

function recordingLogger() {
  const records: Array<{
    level: string;
    message: string;
    fields?: Readonly<Record<string, unknown>>;
  }> = [];
  const at =
    (level: string) =>
    (message: string, fields?: Readonly<Record<string, unknown>>) => {
      records.push({ level, message, ...(fields ? { fields } : {}) });
    };
  const logger: SchedulerLogger = {
    error: at("error"),
    info: at("info"),
    warn: at("warn"),
  };
  return { logger, records };
}

describe("writeLaunchPlans", () => {
  // The six answers `chooseWorkerIsolation` has, each as the row it becomes.
  test.each([
    {
      name: "a reduced agent launches in the default runtime on any installation",
      agent: "reduced",
      installed: NEITHER,
      row: {
        outcome: "launch",
        level: "reduced",
        runtime: "default",
        deviation: null,
        decidedBy: "agent_setting",
      },
    },
    {
      name: "a standard agent launches standard where the installation has it",
      agent: "standard",
      installed: BOTH,
      row: {
        outcome: "launch",
        level: "standard",
        runtime: "standard",
        deviation: null,
        decidedBy: "agent_setting",
      },
    },
    {
      name: "a standard agent where it is missing launches the default and says so",
      agent: "standard",
      installed: { standard: false, highest: true },
      row: {
        outcome: "launch",
        level: "standard",
        runtime: "default",
        deviation: "standard_unavailable",
        decidedBy: "installation",
      },
    },
    {
      name: "a highest agent launches highest where the installation has it",
      agent: "highest",
      installed: BOTH,
      row: {
        outcome: "launch",
        level: "highest",
        runtime: "highest",
        deviation: null,
        decidedBy: "agent_setting",
      },
    },
    {
      name: "a highest agent where it is missing launches standard, keeps the level it asked, and says so",
      agent: "highest",
      installed: { standard: true, highest: false },
      row: {
        outcome: "launch",
        level: "highest",
        runtime: "standard",
        deviation: "highest_unavailable",
        decidedBy: "installation",
      },
    },
    {
      name: "a highest agent where neither runtime is installed is held, with no runtime",
      agent: "highest",
      installed: NEITHER,
      row: {
        outcome: "hold",
        level: "highest",
        runtime: null,
        deviation: "highest_unavailable",
        decidedBy: "installation",
      },
    },
  ] as const)("$name", async ({ agent, installed, row }) => {
    const store = fakeStore([candidate("s1", agent)]);
    const { logger } = recordingLogger();

    await writeLaunchPlans({ store, installed, logger });

    expect(store.recorded).toEqual([
      {
        ...candidate("s1", agent),
        installed,
        ...row,
      },
    ]);
  });

  test("a session with no agent is planned at the default level and keeps no agent level", async () => {
    const store = fakeStore([candidate("s1", null)]);
    const { logger } = recordingLogger();

    await writeLaunchPlans({ store, installed: BOTH, logger });

    expect(store.recorded).toMatchObject([
      {
        sessionId: "s1",
        agentId: null,
        agentLevel: null,
        level: "standard",
        runtime: "standard",
      },
    ]);
  });

  test("one session whose plan cannot be written is failed and the others are written", async () => {
    const store = fakeStore(
      [candidate("a", "standard"), candidate("b", "standard")],
      (plan) => {
        if (plan.sessionId === "a") throw new Error("write refused");
        return "written";
      },
    );
    const { logger, records } = recordingLogger();

    const result = await writeLaunchPlans({ store, installed: BOTH, logger });

    expect(result).toEqual({ written: ["b"], held: [], failed: ["a"] });
    expect(records).toMatchObject([
      {
        level: "error",
        message: "Launch plan not written",
        fields: { session_id: "a", error: new Error("write refused") },
      },
    ]);
  });

  test("a hold says so once as it is written, and a plan left unchanged or skipped says nothing", async () => {
    const answers: Record<string, LaunchPlanWrite> = {
      fresh: "written",
      same: "unchanged",
      gone: "skipped",
    };
    const store = fakeStore(
      [
        candidate("fresh", "highest"),
        candidate("same", "highest"),
        candidate("gone", "highest"),
      ],
      (plan) => answers[plan.sessionId] ?? "skipped",
    );
    const { logger, records } = recordingLogger();

    const result = await writeLaunchPlans({
      store,
      installed: NEITHER,
      logger,
    });

    expect(result).toEqual({
      written: ["fresh"],
      held: ["fresh"],
      failed: [],
    });
    expect(records).toMatchObject([
      {
        level: "warn",
        fields: { session_id: "fresh", reason: "highest_unavailable" },
      },
    ]);
  });

  test("plans at most one batch of sessions, and asks the store for no more", async () => {
    const waiting = Array.from({ length: LAUNCH_PLAN_BATCH + 50 }, (_, i) =>
      candidate(`s${i}`, "standard"),
    );
    const store = fakeStore(waiting);
    const { logger } = recordingLogger();

    const result = await writeLaunchPlans({ store, installed: BOTH, logger });

    expect(store.listed).toEqual([
      { installed: BOTH, limit: LAUNCH_PLAN_BATCH },
    ]);
    expect(result.written).toHaveLength(LAUNCH_PLAN_BATCH);
    expect(LAUNCH_PLAN_BATCH).toBe(100);
  });
});
