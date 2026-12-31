import { describe, expect, test } from "bun:test";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { checkedWith } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import type { SurfaceRoutineProposalCard } from "../surface/ports/routine-proposal-card.ts";
import type {
  RoutineProposalStartStore,
  StartableRoutineProposal,
} from "./ports/conversation-proposal-store.ts";
import {
  type RoutineProposalPresserJudgment,
  startRoutineProposal,
  viewRoutineProposal,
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
  state: "open",
  closedToGuests: false,
  card: {
    text: "I can post it nightly.",
    draft: { name: "Nightly report" } as SurfaceRoutineProposalCard,
  },
};
const CLOSED = { ...PROPOSAL, closedToGuests: true };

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
  guest: false,
};

function world(
  input: {
    proposal?: StartableRoutineProposal | null;
    judged?: RoutineProposalPresserJudgment;
    started?: Awaited<ReturnType<RoutineProposalStartStore["start"]>>;
    closeFails?: boolean;
    guests?: "absent" | "present" | "unknown";
    sharing?: "internal" | "external" | null;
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
      if (input.sharing === undefined) {
        throw new Error("a task's draft asks no one who shares its channel");
      }
      return input.sharing;
    },
    guestsIn: async () => input.guests ?? "absent",
    messages: {
      async closeStarted(proposal: unknown) {
        closed.push(proposal);
        if (input.closeFails) throw new Error("not_posted");
      },
    },
    checked: <T>(_owner: unknown, run: () => T) =>
      checkedWith(
        {
          rules: companyRules({ name: "Customer", regex: /C-\d+/g }),
        },
        run,
      ),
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
    view: () => viewRoutineProposal(deps, PRESS),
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
        hiddenFromWriter: false,
        nameHiddenFromWriter: false,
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
    ["a member with no account linked", { status: "unlinked" }, "refused"],
    [
      "a presser allowed with no linked account",
      {
        status: "allowed",
        principal: { ownerId: WORKSPACE },
        userId: null,
        guest: true,
      },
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

  test("[보안] one whose card hid a part of the draft is kept as hiding it from the presser", async () => {
    const text = "Sum up C-1234.";
    for (const [words, hidden] of [
      [{ instructions: text }, [true, false]],
      [{ name: text }, [false, true]],
    ] as const) {
      const w = world({
        proposal: { ...PROPOSAL, draft: { ...PROPOSAL.draft, ...words } },
      });
      expect(await w.press()).toBe("started");
      expect(w.starts).toMatchObject([
        { hiddenFromWriter: hidden[0], nameHiddenFromWriter: hidden[1] },
      ]);
    }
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

const PLACES = [
  ["of members alone", { sharing: "internal", guests: "absent" }, false],
  ["a guest is in", { sharing: "internal", guests: "present" }, true],
  [
    "whose people are not known",
    { sharing: "internal", guests: "unknown" },
    true,
  ],
  ["another organization shares", { sharing: "external" }, true],
  ["whose sharing is not known", { sharing: null }, true],
] as const;

describe("[보안] a draft no guest is to know of", () => {
  test.each(PLACES)(
    "is read and turned on by a member, who is told whether its channel %s gets its runs",
    async (_, place, unposted) => {
      const w = world({ proposal: CLOSED, ...place });
      expect(await w.view()).toEqual({
        status: "open",
        card: CLOSED.card as never,
        postsAt: unposted ? "nowhere" : "drafted",
      });
      expect(await w.press()).toBe(unposted ? "started_unposted" : "started");
      expect(w.starts).toHaveLength(1);
    },
  );

  test("a look-around posts in the agent's home channel, whoever is in its own", async () => {
    const proposal = {
      ...CLOSED,
      draft: { ...CLOSED.draft, sources: [{ kind: "past_tasks" as const }] },
    };
    for (const guests of ["present", "absent"] as const) {
      const w = world({ proposal, sharing: "internal", guests });
      expect(await w.view()).toMatchObject({ postsAt: "home" });
      expect(await w.press()).toBe("started_home");
    }
    const open = { ...proposal, closedToGuests: false };
    const w = world({ proposal: open, sharing: "internal" });
    expect(await w.view()).toMatchObject({ postsAt: "drafted" });
    expect(await w.press()).toBe("started");
  });

  test("asks no one who is in a direct message", async () => {
    const channelId = "D0TALK";
    const w = world({ proposal: { ...CLOSED, channelId } });
    expect(await w.press({ ...PRESS, channelId })).toBe("started");
  });

  test("is neither read nor turned on by a guest", async () => {
    const w = world({ proposal: CLOSED, judged: { ...ALLOWED, guest: true } });
    expect(await w.view()).toEqual({ status: "refused" });
    expect(await w.press()).toBe("refused");
    expect(w.starts).toEqual([]);
  });

  test("any other is turned on by a guest who may start work there", async () => {
    const w = world({ judged: { ...ALLOWED, guest: true } });
    expect(await w.press()).toBe("started");
  });

  test.each([
    ["one refused", { judged: { status: "refused" } }, "refused"],
    [
      "one its member has to link an account for",
      { judged: { status: "unlinked" } },
      "unlinked",
    ],
    ["one gone", { proposal: null }, "expired"],
    ["one closed", { proposal: { ...CLOSED, state: "expired" } }, "expired"],
    [
      "one turned on",
      { proposal: { ...CLOSED, state: "started" } },
      "already_started",
    ],
    [
      "one with no card",
      { proposal: { ...CLOSED, card: null } },
      "unavailable",
    ],
  ] as const)("shows nothing of %s", async (_, input, status) => {
    expect(await world(input).view()).toEqual({ status });
  });
});
