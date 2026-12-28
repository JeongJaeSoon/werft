import { describe, expect, test } from "bun:test";
import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  RoutineProposalStartStore,
  StartableRoutineProposal,
} from "./ports/conversation-proposal-store.ts";
import {
  type RoutineProposalPresserJudgment,
  startRoutineProposal,
} from "./routine-proposal-start.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const PRESSER = crypto.randomUUID();
const TURN = crypto.randomUUID() as ConversationTurnId;
// 12:00 in Seoul.
const NOW = Date.parse("2026-12-17T03:00:00.000Z");

const PROPOSAL: StartableRoutineProposal = {
  id: crypto.randomUUID(),
  workspaceId: WORKSPACE,
  agentId: AGENT,
  turnId: TURN,
  channelId: "C0ROOM1",
  cardThreadTs: "1765900000.000100",
  externalShared: false,
  sharingObservedAt: null,
  draft: {
    name: "Nightly report",
    instructions: "Sum up the day's failed builds.",
    schedule: { kind: "daily", time: "09:00" },
    timeZone: "Asia/Seoul",
    runTokenMax: null,
  },
  teamChangedAt: "2026-12-14 00:00:00.000001+00",
};

const PRESS = {
  proposalId: PROPOSAL.id,
  agentId: AGENT,
  workspaceId: WORKSPACE,
  channelId: PROPOSAL.channelId,
  threadTs: "1765900000.000100",
};

const ALLOWED: RoutineProposalPresserJudgment = {
  status: "allowed",
  principal: { ownerId: WORKSPACE },
  userId: PRESSER,
};

function world(
  input: {
    proposal?: StartableRoutineProposal | null;
    judged?: RoutineProposalPresserJudgment;
    started?: Awaited<ReturnType<RoutineProposalStartStore["start"]>>;
    closeFails?: boolean;
  } = {},
) {
  const starts: Parameters<RoutineProposalStartStore["start"]>[0][] = [];
  const judged: unknown[] = [];
  const closed: unknown[] = [];
  const warned: string[] = [];
  const deps = {
    store: {
      startable: async () =>
        input.proposal === undefined ? PROPOSAL : input.proposal,
      async start(request: Parameters<RoutineProposalStartStore["start"]>[0]) {
        starts.push(request);
        return input.started ?? "started";
      },
    },
    async judgePresser(press: unknown) {
      judged.push(press);
      return input.judged ?? ALLOWED;
    },
    sharingOf: async () => {
      throw new Error("a task's draft asks no one who shares its channel");
    },
    messages: {
      async closeStarted(proposal: unknown) {
        closed.push(proposal);
        if (input.closeFails) throw new Error("not_posted");
      },
    },
    now: () => NOW,
    logger: {
      info: () => {},
      warn: (message: string) => {
        warned.push(message);
      },
    },
  };
  return {
    press: (press = PRESS) => startRoutineProposal(deps, press),
    starts,
    judged,
    closed,
    warned,
  };
}

describe("a press of a routine draft's [Start]", () => {
  test("turns it on as the presser's, its first run its next one in its own zone, and redraws its card", async () => {
    const w = world();
    expect(await w.press()).toBe("started");
    expect(w.starts).toEqual([
      {
        workspaceId: WORKSPACE,
        proposalId: PROPOSAL.id,
        createdByUserId: PRESSER,
        teamChangedAt: PROPOSAL.teamChangedAt,
        schedule: { kind: "daily", time: "09:00" },
        timeZone: "Asia/Seoul",
        // 09:00 tomorrow in Seoul, not today's past one.
        nextRunAt: Date.parse("2026-12-18T00:00:00.000Z"),
        audit: {
          principal: { ownerId: WORKSPACE },
          receiptId: expect.any(String),
        },
      } as never,
    ]);
    expect(w.closed).toEqual([{ turnId: TURN, agentId: AGENT }]);
  });

  test("its card left as it was still leaves it on", async () => {
    const w = world({ closeFails: true });
    expect(await w.press()).toBe("started");
    expect(w.warned).toEqual(["Started routine proposal's card not closed"]);
  });

  test.each([
    // Told as closed: pressing again would not change it.
    ["one that is gone", { proposal: null }, PRESS, "expired"],
    [
      "another agent's",
      { proposal: { ...PROPOSAL, agentId: crypto.randomUUID() } },
      PRESS,
      "unavailable",
    ],
    [
      "from another channel",
      {},
      { ...PRESS, channelId: "C0OTHER" },
      "unavailable",
    ],
    [
      "from another thread",
      {},
      { ...PRESS, threadTs: "1765900000.000999" },
      "unavailable",
    ],
    [
      "before its card went out",
      { proposal: { ...PROPOSAL, cardThreadTs: null } },
      PRESS,
      "unavailable",
    ],
  ] as const)(
    "%s turns nothing on, and judges no one",
    async (_, input, press, result) => {
      const w = world(input);
      expect(await w.press(press)).toBe(result);
      expect(w.judged).toEqual([]);
      expect(w.starts).toEqual([]);
    },
  );

  test.each([
    ["a press that reached no agent", { status: "dropped" }, "unavailable"],
    ["a presser refused", { status: "refused" }, "refused"],
    [
      "a presser who waits for the agent's managing team",
      { status: "unassigned" },
      "unassigned",
    ],
    [
      "a presser allowed with no linked account",
      { status: "allowed", principal: { ownerId: WORKSPACE }, userId: null },
      "refused",
    ],
  ] as const)("%s turns nothing on", async (_, judged, result) => {
    const w = world({ judged: judged as RoutineProposalPresserJudgment });
    expect(await w.press()).toBe(result);
    expect(w.starts).toEqual([]);
    expect(w.closed).toEqual([]);
  });

  test("[보안] the agent's managing team changing while it was judged leaves its card to be pressed again", async () => {
    const w = world({ started: "team_changed" });
    expect(await w.press()).toBe("unavailable");
    expect(w.closed).toEqual([]);
  });

  test("a once whose time passed turns nothing on: no run is left to it", async () => {
    const w = world({
      proposal: {
        ...PROPOSAL,
        draft: {
          ...PROPOSAL.draft,
          schedule: { kind: "once", date: "2026-12-17", time: "09:00" },
        },
      },
    });
    expect(await w.press()).toBe("expired");
    expect(w.starts).toEqual([]);
  });

  test("a task's draft is turned on in a channel another organization shares, and no one is asked who shares it", async () => {
    const shared = { ...PROPOSAL, externalShared: true };
    expect(await world({ proposal: shared }).press()).toBe("started");
  });

  test.each(["expired", "already_started"] as const)(
    "one the store says %s redraws nothing",
    async (started) => {
      const w = world({ started });
      expect(await w.press()).toBe(started);
      expect(w.closed).toEqual([]);
    },
  );
});
