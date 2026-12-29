import { describe, expect, test } from "bun:test";
import type {
  ConversationId,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
} from "@werft-ai/contracts";
import type { ConversationWaitToolArgs } from "@werft-ai/contracts/conversation-waits";
import type { ConversationToolTurn } from "../conversations/ports/conversation-read-tool-store.ts";
import {
  GitHubCallError,
  GitHubGateError,
  GitHubUnavailableError,
} from "../github/ports/github-gate.ts";
import {
  conversationWaitRefusal,
  createConversationWaitTool,
} from "./conversation-wait-tool.ts";
import type {
  ConversationWaitArming,
  ConversationWaitStore,
} from "./ports/conversation-wait-store.ts";
import type { WaitAnswer } from "./wait-github-read.ts";

const id = () => crypto.randomUUID();
const MENTION = "1765875600.000100";
const UNTIL = new Date("2026-12-23T09:00:00.000Z");
const WAIT: ConversationWaitToolArgs = {
  action: "wait",
  for: "pr_checks",
  pull_request_number: 412,
  note: "Tell them whether it can be merged.",
};
const CANCEL: ConversationWaitToolArgs = {
  action: "cancel",
  for: "pr_checks",
  pull_request_number: 412,
};
const CHANNEL: ConversationToolTurn["place"] = {
  kind: "channel",
  teamId: "T1",
  channelId: "C1",
  private: false,
};
const NOT_YET: WaitAnswer = {
  kind: "not_yet",
  againInMs: 60_000,
  baseline: {},
  ignored: [],
};
const TAKES = {
  limit: { costUsd: 100 },
  usage: { costUsd: { agentStopped: false } },
};

function rig(
  options: {
    requester?: ConversationToolTurn["requester"];
    place?: ConversationToolTurn["place"];
    arming?: Partial<ConversationWaitArming>;
    sharing?: "internal" | "external" | null | "unbound";
    budget?: typeof TAKES | null;
    repositories?: string[];
    reaches?: boolean;
    answer?: WaitAnswer | Error;
    arm?: Awaited<ReturnType<ConversationWaitStore["arm"]>>;
    open?: number;
    timeZone?: string;
  } = {},
) {
  const turn: ConversationToolTurn = {
    turnId: id() as ConversationTurnId,
    workspaceId: id(),
    agentId: id(),
    conversationId: id() as ConversationId,
    topicId: id() as ConversationTopicId,
    requester: options.requester ?? { kind: "user", id: id() },
    installationId: id(),
    place: options.place ?? CHANNEL,
    thread: null,
  };
  const seen = {
    armed: [] as Parameters<ConversationWaitStore["arm"]>[0][],
    cancelled: [] as Parameters<ConversationWaitStore["cancel"]>[0][],
    reached: [] as Parameters<ConversationWaitStore["askerReaches"]>[0][],
    reads: [] as unknown[],
    toldInDm: [] as string[],
    zonesOf: [] as unknown[],
    uses: [] as string[],
  };
  const tool = createConversationWaitTool({
    store: { admit: async () => ({ outcome: "admitted", turn }) },
    waits: {
      armingOf: async () => ({
        wokenFor: null,
        sourceTs: MENTION,
        authorKind: "member",
        ...options.arming,
      }),
      askerReaches: async (asked) => {
        seen.reached.push(asked);
        return options.reaches ?? true;
      },
      arm: async (input) => {
        seen.armed.push(input);
        return options.arm ?? { outcome: "armed", expiresAt: UNTIL };
      },
      cancel: async (input) => {
        seen.cancelled.push(input);
        return options.open ?? 0;
      },
      tellNoWaitInDm: async (turnId) => {
        seen.toldInDm.push(turnId);
      },
    },
    sharingOf: async (_turn, use) => {
      seen.uses.push(use);
      return options.sharing === undefined ? "internal" : options.sharing;
    },
    budgets: {
      get: async () =>
        (options.budget === undefined ? TAKES : options.budget) as never,
    },
    repositories: {
      conversationRepositories: async () => ({
        repositories: (options.repositories ?? ["acme/api"]).map((name) => ({
          id: `id of ${name}`,
          repo: { owner: name.split("/")[0] ?? "", name: name.slice(5) },
          branch: "main",
        })),
        ci: true,
      }),
    },
    reader: {
      readToArmAsAgent: async (asked) => {
        seen.reads.push(asked);
        const { answer = NOT_YET } = options;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    timeZoneOf: async (asker) => {
      seen.zonesOf.push(asker);
      return options.timeZone ?? null;
    },
  });
  const call = (args: ConversationWaitToolArgs, localUntil?: true) =>
    tool.call({
      runtimeId: id() as ConversationRuntimeId,
      turnId: turn.turnId,
      leaseId: id() as ConversationTurnLeaseId,
      args,
      ...(localUntil && { localUntil }),
    });
  return { turn, call, seen };
}

const refused = (reason: string) => ({ outcome: "refused" as const, reason });

describe("who may wait in a conversation, and where", () => {
  const called = {
    requesterKind: "user",
    turn: "called" as const,
    place: "channel" as const,
    sharing: "internal" as const,
    author: "member" as const,
    agentBudgetTakes: true,
  };
  const woken = { ...called, requesterKind: "agent", turn: "woken" as const };

  test("a person's mention in a channel's thread, and a turn a wait woke", () => {
    expect(conversationWaitRefusal(called)).toBeNull();
    expect(conversationWaitRefusal(woken)).toBeNull();
  });

  test.each([
    ["a turn nobody called", { ...called, turn: null }],
    ["the agent's own turn no wait woke", { ...woken, turn: null }],
    ["a Slack bot's", { ...called, requesterKind: "slack_bot" }],
    ["a routine's", { ...woken, requesterKind: "routine" }],
  ])("%s may not", (_which, input) => {
    expect(conversationWaitRefusal(input)).toBe("tool_not_allowed");
  });

  test.each([
    ["dm_not_supported", { place: "dm", turn: null, sharing: null }],
    ["account_not_linked", { requesterKind: "slack_user" }],
    ["guest_author", { author: "guest" }],
    ["external_author", { author: "external" }],
    ["external_shared_channel", { sharing: "external" }],
    ["audience_unconfirmed", { sharing: null }],
    ["audience_unconfirmed", { author: null }],
    ["budget_refused", { agentBudgetTakes: false }],
  ] as const)("a person is told %s", (reason, change) => {
    expect(conversationWaitRefusal({ ...called, ...change })).toBe(reason);
  });

  test("a woken turn is held to the channel and the budget too", () => {
    expect(conversationWaitRefusal({ ...woken, sharing: "external" })).toBe(
      "external_shared_channel",
    );
    expect(conversationWaitRefusal({ ...woken, sharing: null })).toBe(
      "audience_unconfirmed",
    );
    expect(conversationWaitRefusal({ ...woken, agentBudgetTakes: false })).toBe(
      "budget_refused",
    );
  });
});

describe("waiting on a pull request from a thread", () => {
  test("a runtime that takes it is told the end in the asker's time zone, as the wait's line shows them", async () => {
    const { turn, call, seen } = rig({
      timeZone: "Asia/Seoul",
      arm: { outcome: "armed", expiresAt: new Date("2027-01-01T23:00:00Z") },
    });
    const until = "2027-01-01T23:00:00.000Z";
    expect(await call(WAIT)).toEqual({ outcome: "waiting", until });
    expect(seen.zonesOf).toEqual([]);
    expect(await call(WAIT, true)).toEqual({
      outcome: "waiting",
      until,
      until_local: "2027-01-02 08:00 (Asia/Seoul)",
    });
    expect(seen.zonesOf).toEqual([
      {
        workspaceId: turn.workspaceId,
        agentId: turn.agentId,
        askedBy: { kind: "user", id: turn.requester.id },
      },
    ]);
  });

  test("a turn a wait woke is told it in the zone of who asked first", async () => {
    const first = { kind: "user" as const, id: id() };
    const { call, seen } = rig({
      requester: { kind: "agent", id: id() },
      arming: { wokenFor: first },
    });
    await call(WAIT, true);
    expect(seen.zonesOf).toMatchObject([{ askedBy: first }]);
  });

  test("arms for the person who asked, on the post they called it with, after one read as the agent", async () => {
    const { turn, call, seen } = rig();
    expect(await call(WAIT)).toEqual({
      outcome: "waiting",
      until: UNTIL.toISOString(),
    });
    const target = {
      kind: "pr_checks",
      repositoryId: "id of acme/api",
      pullRequestNumber: 412,
    };
    expect(seen.armed).toHaveLength(1);
    expect(seen.armed[0]).toMatchObject({
      workspaceId: turn.workspaceId,
      armedTurnId: turn.turnId,
      askedBy: { kind: "user", id: turn.requester.id },
      sourceTs: MENTION,
      target,
      againInMs: 60_000,
      until: null,
    });
    expect(seen.reads).toEqual([
      {
        workspaceId: turn.workspaceId,
        agentId: turn.agentId,
        kind: "pr_checks",
        pullRequestNumber: 412,
        repositoryId: "id of acme/api",
      },
    ]);
  });

  test("a turn a wait woke arms again for the person who asked first", async () => {
    const first = { kind: "user" as const, id: id() };
    const { call, seen } = rig({
      requester: { kind: "agent", id: id() },
      arming: { wokenFor: first, authorKind: null },
    });
    expect((await call(WAIT)).outcome).toBe("waiting");
    expect(seen.armed[0]?.askedBy).toEqual(first);
    expect(seen.reached[0]?.userId).toBe(first.id);
  });

  test("what already happened is told at once, without the server's own mark, and arms nothing", async () => {
    const { call, seen } = rig({
      answer: {
        kind: "happened",
        seen: { kind: "pr_checks", headSha: "head" },
        facts: { failed_count: 1, failed: ["lint"], failure_shape: "shape" },
        baseline: {},
        ignored: [],
      },
    });
    expect(await call(WAIT)).toEqual({
      outcome: "already_happened",
      facts: { failed_count: 1, failed: ["lint"] },
    });
    expect(seen.armed).toEqual([]);
  });

  test("in a DM the person is told where it can be asked for, and GitHub is not read", async () => {
    const { turn, call, seen } = rig({
      place: { kind: "dm", personUserId: id() },
      arming: { sourceTs: null, authorKind: null },
    });
    expect(await call(WAIT)).toEqual(refused("dm_not_supported"));
    expect(seen.toldInDm).toEqual([turn.turnId]);
    expect(seen.reads).toEqual([]);
  });
});

describe("which pull requests can be waited on", () => {
  const named = (repository: string) => ({ ...WAIT, repository });

  test("one of the agent's own repositories, named or its only one", async () => {
    const two = { repositories: ["acme/api", "acme/web"] };
    expect(await rig(two).call(WAIT)).toEqual(refused("repository_unclear"));
    expect(await rig({ repositories: [] }).call(WAIT)).toEqual(
      refused("repository_unclear"),
    );
    const { call, seen } = rig(two);
    expect((await call(named("acme/web"))).outcome).toBe("waiting");
    expect(seen.armed[0]?.target).toMatchObject({
      repositoryId: "id of acme/web",
    });
  });

  test("a repository the agent has not, one the person may not reach, and a number nobody opened are answered alike", async () => {
    const notTheAgents = rig();
    expect(await notTheAgents.call(named("acme/secret"))).toEqual(
      refused("not_readable"),
    );
    expect(notTheAgents.seen.reads).toEqual([]);
    const notThePersons = rig({ reaches: false });
    expect(await notThePersons.call(WAIT)).toEqual(refused("not_readable"));
    expect(notThePersons.seen.reads).toEqual([]);
    for (const answer of [
      new GitHubCallError("pull request read", 404, null),
      new GitHubGateError("repository_not_granted" as never, null),
    ]) {
      expect(await rig({ answer }).call(WAIT)).toEqual(refused("not_readable"));
    }
  });

  test("a switch the agent's manager turned off, and GitHub giving no answer, are said as they are", async () => {
    const off = new GitHubGateError("feature_off", null);
    expect(await rig({ answer: off }).call(WAIT)).toEqual(
      refused("ci_read_disabled"),
    );
    for (const answer of [
      new GitHubCallError("pull request read", 502, null),
      new GitHubUnavailableError("no answer"),
    ]) {
      expect(await rig({ answer }).call(WAIT)).toEqual(refused("unavailable"));
    }
  });
});

describe("waiting for a reply", () => {
  const REPLY: ConversationWaitToolArgs = {
    action: "wait",
    for: "slack_reply",
    note: "Go on with what they answer.",
  };

  test("arms for the person who asked in the thread itself, with no repository asked of and GitHub not read", async () => {
    const { turn, call, seen } = rig({ repositories: [] });
    expect((await call(REPLY)).outcome).toBe("waiting");
    expect(seen.armed[0]).toMatchObject({
      askedBy: { kind: "user", id: turn.requester.id },
      sourceTs: MENTION,
      target: { kind: "slack_reply" },
    });
    expect(seen.reached[0]).toMatchObject({
      userId: turn.requester.id,
      repositoryId: null,
    });
    expect(seen.reads).toEqual([]);
  });

  test("another thread, or a link to one, is refused as that and nothing is armed or taken back", async () => {
    for (const thread of [
      "1765875600.000900",
      "https://acme.slack.com/archives/C2/p1765875600000900",
    ]) {
      const { call, seen } = rig({ open: 1 });
      expect(await call({ ...REPLY, thread })).toEqual(refused("other_thread"));
      expect(
        await call({ action: "cancel", for: "slack_reply", thread }),
      ).toEqual(refused("other_thread"));
      expect(seen.armed).toEqual([]);
      expect(seen.cancelled).toEqual([]);
    }
  });

  test("[보안] the person and the channel are asked of as for a pull request", async () => {
    for (const [reason, options] of [
      ["external_shared_channel", { sharing: "external" }],
      ["audience_unconfirmed", { sharing: null }],
      ["guest_author", { arming: { authorKind: "guest" } }],
      ["budget_refused", { budget: null }],
      ["tool_not_allowed", { arming: { sourceTs: null } }],
      ["tool_not_allowed", { reaches: false }],
      ["dm_not_supported", { place: { kind: "dm", personUserId: id() } }],
    ] as const) {
      const { call, seen } = rig(options);
      expect(await call(REPLY)).toEqual(refused(reason));
      expect(seen.armed).toEqual([]);
    }
  });

  test("in a channel others share, a wait on a pull request uses a connected tool, and one for a reply does not", async () => {
    const { call, seen } = rig();
    await call(WAIT);
    await call(REPLY);
    expect(seen.uses).toEqual(["tools", "call"]);
  });
});

describe("taking a wait back", () => {
  test("ends the thread's own, and says so when there was none", async () => {
    const { turn, call, seen } = rig({ open: 1 });
    expect(await call(CANCEL)).toEqual({ outcome: "cancelled" });
    expect(seen.cancelled).toEqual([
      {
        workspaceId: turn.workspaceId,
        topicId: turn.topicId,
        target: {
          kind: "pr_checks",
          repositoryId: "id of acme/api",
          pullRequestNumber: 412,
        },
      },
    ]);
    expect(await rig().call(CANCEL)).toEqual({ outcome: "none_set" });
  });

  test("what keeps a new one from starting does not keep one from stopping; a turn nobody called stops none", async () => {
    for (const kept of [
      { budget: null },
      { sharing: "external" as const },
      { reaches: false },
    ]) {
      expect(await rig({ ...kept, open: 1 }).call(CANCEL)).toEqual({
        outcome: "cancelled",
      });
    }
    const uncalled = rig({ arming: { sourceTs: null }, open: 1 });
    expect(await uncalled.call(CANCEL)).toEqual(refused("tool_not_allowed"));
    expect(uncalled.seen.cancelled).toEqual([]);
  });
});
