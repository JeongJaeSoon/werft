import { describe, expect, test } from "bun:test";
import {
  type LookAroundTargetKey,
  PROPOSAL_BODY_MAX,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  LOOK_AROUND_CHANGE_UNREAD,
  type LookAroundTargetChange,
  type LookAroundTargetReading,
} from "../../../routines/index.ts";
import type { WerftMcpCall } from "../part.ts";
import {
  LOOK_AROUND_TARGETS_PER_CALL,
  type LookAroundProposalInput,
  type LookAroundProposalOutcome,
  type LookAroundTargetDue,
  lookAroundPart,
  WERFT_PROPOSE_TASK_TOOL,
} from "./look-around.ts";

const CALL: WerftMcpCall = {
  sessionId: "session-1",
  attemptId: "att-1",
  requestId: "req-1",
};

const RUN = {
  workspaceId: "ws-1",
  agentId: "agent-1",
  routineId: "routine-1",
  sources: [
    { id: "src-issues", kind: "issues" as const, repositoryId: "repo-1" },
  ],
};

const key = (n: number) =>
  JSON.stringify(["src-issues", "number", n]) as LookAroundTargetKey;

function partWith(
  outcome: LookAroundProposalOutcome,
  inRun = true,
  options: {
    readings?: Record<string, LookAroundTargetReading>;
    due?: LookAroundTargetDue[] | Error;
    change?: LookAroundTargetChange;
  } = {},
) {
  const changeRead: string[] = [];
  const asked: { call: WerftMcpCall; input: LookAroundProposalInput }[] = [];
  const checked: WerftMcpCall[] = [];
  const read: string[] = [];
  const dueAsked: unknown[] = [];
  const withdrawn: unknown[] = [];
  const warned: string[] = [];
  const [tool] =
    lookAroundPart({
      store: {
        openedByLookAround: async (call) => {
          checked.push(call);
          return inRun;
        },
        lookAroundRun: async () => (inRun ? RUN : null),
        propose: async (call, input) => {
          asked.push({ call, input });
          return outcome;
        },
        targetsDue: async (routine, input) => {
          dueAsked.push({ routine, ...input });
          if (options.due instanceof Error) throw options.due;
          return options.due ?? [];
        },
        withdrawForTarget: async (routine, input) => {
          withdrawn.push({ routine, ...input });
          return true;
        },
      },
      readTarget: async (scope, target) => {
        expect(scope).toBe(RUN);
        read.push(target);
        return options.readings?.[target] ?? "open";
      },
      readChange: async (scope, target) => {
        expect(scope).toBe(RUN);
        changeRead.push(target);
        return options.change ?? LOOK_AROUND_CHANGE_UNREAD;
      },
      logger: { warn: (message) => warned.push(message) },
    }).tools ?? [];
  if (tool === undefined) throw new Error("no tool");
  return {
    tool,
    asked,
    checked,
    read,
    changeRead,
    dueAsked,
    withdrawn,
    warned,
  };
}

const ARGS = {
  source_id: "src-issues",
  item: { kind: "issue", number: 7 },
  changed_at: "2026-12-20T09:00:00+09:00",
  offer: "The deploy test fails now and then; may I fix it?",
  changes: true,
  goal: "Fix the flaky test",
  done_when: "CI is green on main",
};

describe("propose_task", () => {
  test("writes, and is shown only in a session a look-around run opened", async () => {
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
      change: { at: Date.parse("2026-12-20T00:00:00Z"), undated: "" },
      draft: {
        goal: "Fix the flaky test",
        doneWhen: "CI is green on main",
        repository: "o/r",
        offer: "The deploy test fails now and then; may I fix it?",
        changes: true,
      },
      importance: "low",
    });
  });

  test("a watched channel's post is one item, as old as its ts whatever the call says, and a ts of another shape is refused", async () => {
    const { tool, asked } = partWith({
      outcome: "opened",
      expiresAt: new Date(),
    });
    const post = (ts: string) =>
      tool.call({ ...ARGS, item: { kind: "message", ts } }, CALL);
    expect((await post("100.000001")).isError).toBeUndefined();
    expect(asked.map(({ input }) => [input.item, input.change])).toEqual([
      [
        { kind: "message", ts: "100.000001" },
        { at: 100_000.001, undated: "" },
      ],
    ]);
    for (const ts of ["100", "100.1", "the first post", ""]) {
      expect((await post(ts)).isError).toBe(true);
    }
    expect(asked).toHaveLength(1);
  });

  test("an issue or pull request changed as the server read it did, whatever the call says", async () => {
    for (const kind of ["issue", "pull_request"]) {
      for (const change of [
        { at: 0, undated: "" },
        { at: 1_000, undated: "a commit" },
        LOOK_AROUND_CHANGE_UNREAD,
      ]) {
        const { tool, asked, changeRead } = partWith(
          { outcome: "opened", expiresAt: new Date() },
          true,
          { change },
        );
        await tool.call({ ...ARGS, item: { kind, number: 7 } }, CALL);
        expect(asked[0]?.input.change).toEqual(change);
        expect(changeRead).toEqual([key(7)]);
      }
    }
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

  const two =
    "배포 시험이 이번 주에 두 번 실패해서, 원인을 찾아보면 어떨까 합니다. v1.4.2 이후의 기록부터 보겠습니다.";
  test.each([
    ["a third sentence", `${two} 끝나면 알려 드리겠습니다.`],
    ["a second line", "원인을 찾아보겠습니다\n기록부터 봅니다"],
    ["more than the card takes", "가".repeat(PROPOSAL_BODY_MAX + 1)],
  ])(
    "an offer with %s is not proposed, and the model can say it again",
    async (_, offer) => {
      const { tool, asked } = partWith({
        outcome: "opened",
        expiresAt: new Date(),
      });
      const refused = await tool.call({ ...ARGS, offer }, CALL);
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain('"next":"fix_call"');
      expect(refused.content[0]?.text).toContain("`offer`");
      expect(refused.content[0]?.text).not.toContain(offer);
      expect(asked).toEqual([]);
      const said = await tool.call({ ...ARGS, offer: ` ${two}\n` }, CALL);
      expect(said.isError).toBeUndefined();
      expect(asked.map(({ input }) => input.draft.offer)).toEqual([two]);
    },
  );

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
      expect(result.content[0]?.text).toContain('"code":"bad_request"');
      expect(asked).toEqual([]);
    });
  }

  test("a skip is told as not proposed, and a refusal as a tool error", async () => {
    for (const reason of ["expired_without_change", "change_unread"] as const) {
      const skipped = await partWith({
        outcome: "skipped",
        reason,
      }).tool.call(ARGS, CALL);
      expect(skipped.isError).toBeUndefined();
      expect(skipped.content[0]?.text).toStartWith("Not proposed");
    }
    const refused = await partWith({
      outcome: "refused",
      reason: "not_look_around",
    }).tool.call(ARGS, CALL);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain('"code":"look_around_only"');
  });
});

describe("propose_task: the target as the server reads it", () => {
  const opened = { outcome: "opened", expiresAt: new Date() } as const;

  test("its state when proposed is what the server read, open or closed; anything else is none", async () => {
    for (const [reading, stored] of [
      ["open", "open"],
      ["closed", "closed"],
      ["unknown", null],
      ["gone", null],
      ["renamed", null],
    ] as const) {
      const { tool, asked, read } = partWith(opened, true, {
        readings: { [key(7)]: reading },
      });
      await tool.call(ARGS, CALL);
      expect(read).toEqual([key(7)]);
      expect(asked[0]?.input.targetState).toBe(stored);
    }
  });

  test("with no run, it reads nothing and looks at no other proposal", async () => {
    const { tool, read, changeRead, dueAsked } = partWith(opened, false);
    await tool.call(ARGS, CALL);
    expect([read, changeRead, dueAsked]).toEqual([[], [], []]);
  });

  const due = (n: number, proposedState: "open" | "closed" | null) => ({
    proposalId: `p-${n}` as TaskProposalId,
    target: key(n),
    proposedState,
  });

  test("the routine's other open proposals are looked at, a few a call: gone ones and ones closed since are withdrawn", async () => {
    const { tool, asked, dueAsked, withdrawn } = partWith(opened, true, {
      due: [
        due(1, "open"),
        due(2, "open"),
        due(3, null),
        due(4, "closed"),
        due(5, "open"),
        due(6, "open"),
      ],
      readings: {
        [key(1)]: "gone",
        [key(2)]: "closed",
        [key(3)]: "closed",
        [key(4)]: "closed",
        [key(5)]: "unknown",
        [key(6)]: "renamed",
      },
    });
    await tool.call(ARGS, CALL);
    const routine = { workspaceId: "ws-1", routineId: "routine-1" };
    expect(dueAsked).toEqual([
      {
        routine,
        limit: LOOK_AROUND_TARGETS_PER_CALL,
        except: asked[0]?.input.proposalId,
      },
    ]);
    expect(withdrawn).toEqual([
      { routine, proposalId: "p-1", reason: "target_gone" },
      { routine, proposalId: "p-2", reason: "target_closed" },
    ]);
  });

  test("a look that fails leaves the call's answer as it was, and is logged", async () => {
    const { tool, warned } = partWith(opened, true, {
      due: new Error("store down"),
    });
    const result = await tool.call(ARGS, CALL);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toStartWith("Proposed");
    expect(warned).toEqual(["Look-around targets not looked at"]);
  });
});
