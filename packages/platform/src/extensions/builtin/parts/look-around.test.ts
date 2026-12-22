import { describe, expect, test } from "bun:test";
import type { WerftMcpCall } from "../part.ts";
import {
  type LookAroundProposalInput,
  type LookAroundProposalOutcome,
  lookAroundPart,
  WERFT_PROPOSE_TASK_TOOL,
} from "./look-around.ts";

const CALL: WerftMcpCall = {
  sessionId: "session-1",
  attemptId: "att-1",
  requestId: "req-1",
};

function partWith(outcome: LookAroundProposalOutcome, inRun = true) {
  const asked: { call: WerftMcpCall; input: LookAroundProposalInput }[] = [];
  const checked: WerftMcpCall[] = [];
  const [tool] =
    lookAroundPart({
      store: {
        inLookAroundRun: async (call) => {
          checked.push(call);
          return inRun;
        },
        propose: async (call, input) => {
          asked.push({ call, input });
          return outcome;
        },
      },
    }).tools ?? [];
  if (tool === undefined) throw new Error("no tool");
  return { tool, asked, checked };
}

const ARGS = {
  source_id: "src-issues",
  item: { kind: "issue", number: 7 },
  changed_at: "2026-12-20T09:00:00+09:00",
  goal: "Fix the flaky test",
  done_when: "CI is green on main",
};

describe("propose_task", () => {
  test("writes, and is shown only where the store finds a look-around run for the call", async () => {
    const shown = partWith({ outcome: "opened", expiresAt: new Date() });
    expect(shown.tool.name).toBe(WERFT_PROPOSE_TASK_TOOL);
    expect(shown.tool.writes).toBe(true);
    expect(await shown.tool.availableTo?.(CALL)).toBe(true);
    expect(shown.checked).toEqual([CALL]);
    const hidden = partWith(
      { outcome: "opened", expiresAt: new Date() },
      false,
    );
    expect(await hidden.tool.availableTo?.(CALL)).toBe(false);
  });

  test("passes the place, the item, the change time and the draft, and the call's grant alone", async () => {
    const { tool, asked } = partWith({
      outcome: "opened",
      expiresAt: new Date("2026-12-23T00:00:00Z"),
    });
    const result = await tool.call(
      {
        ...ARGS,
        item: { kind: "task", task_id: "t-1" },
        repository: "o/r",
        importance: "low",
      },
      CALL,
    );
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain("2026-12-23T00:00:00.000Z");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.call).toEqual(CALL);
    expect(asked[0]?.input).toMatchObject({
      sourceId: "src-issues",
      item: { kind: "task", taskId: "t-1" },
      changedAt: Date.parse("2026-12-20T00:00:00Z"),
      draft: {
        goal: "Fix the flaky test",
        doneWhen: "CI is green on main",
        repository: "o/r",
      },
      importance: "low",
    });
  });

  test("a call that says nothing of how much it matters is medium, and a word outside the three is refused", async () => {
    const { tool, asked } = partWith({
      outcome: "opened",
      expiresAt: new Date(),
    });
    await tool.call(ARGS, CALL);
    expect(asked[0]?.input.importance).toBe("medium");
    const refused = await tool.call({ ...ARGS, importance: "urgent" }, CALL);
    expect(refused.isError).toBe(true);
    expect(asked).toHaveLength(1);
  });

  for (const [what, extra] of [
    ["another agent's id", { agent_id: "agent-2" }],
    ["another workspace's id", { workspace_id: "ws-2" }],
    ["a session's id", { session_id: "session-2" }],
    ["a run's id", { routine_run_id: "run-2" }],
  ] as const) {
    test(`an argument naming ${what} is refused, and nothing is asked of the store`, async () => {
      const { tool, asked } = partWith({
        outcome: "opened",
        expiresAt: new Date(),
      });
      const result = await tool.call({ ...ARGS, ...extra }, CALL);
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("Invalid arguments");
      expect(asked).toEqual([]);
    });
  }

  test("a skip is told as not proposed, and a refusal as a tool error", async () => {
    const skipped = await partWith({
      outcome: "skipped",
      reason: "expired_without_change",
    }).tool.call(ARGS, CALL);
    expect(skipped.isError).toBeUndefined();
    expect(skipped.content[0]?.text).toStartWith("Not proposed");
    const refused = await partWith({
      outcome: "refused",
      reason: "not_look_around",
    }).tool.call(ARGS, CALL);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toStartWith("Refused");
  });
});
