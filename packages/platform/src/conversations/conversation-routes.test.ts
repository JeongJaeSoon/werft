import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  type ConversationTurnId,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";
import type { SessionInputOrigin } from "../sessions/ports/session-unit-of-work.ts";
import type { ChannelReadStanding } from "./channel-read-gate.ts";
import {
  type ConversationRouteStore,
  type ConversationRouteTask,
  type PendingConversationRoute,
  routeConversationTurn,
} from "./conversation-routes.ts";
import { sourceSetOf } from "./source-sets.ts";
import type { TalkTold } from "./talk-told.ts";
import type { AuthorStanding, CarriedAuthors } from "./text-authors.ts";

const TURN = "00000000-0000-4000-8000-000000000001" as ConversationTurnId;
const ROUTE = {
  turnId: TURN,
  workspaceId: "w",
  agentId: "a",
  conversationId: "c",
  topicId: "t",
  sessionId: "s",
  thread: {
    installationId: "i",
    slackAppId: "app",
    teamId: "T",
    channelId: "C",
    threadTs: "2.0",
    messageTs: "2.0",
  },
  wokenBy: null,
  requesterUserId: "u",
  subject: { subject: { kind: "user" } },
  sources: null,
  dm: null,
} as unknown as PendingConversationRoute;

const unasked = async (): Promise<never> => {
  throw new Error("not called");
};
/** A person's own message is their words alone: nothing is asked of them. */
const UNREAD = {
  channelReads: { standing: unasked },
  talk: { told: unasked, readsItsMemory: unasked },
};

const reading = (
  held: TalkTold | null,
  standing: Partial<ChannelReadStanding> = {},
) => ({
  channelReads: {
    standing: async () => ({
      open: true,
      elsewhere: false,
      channels: [],
      found: null,
      ...standing,
    }),
  },
  talk: { told: async () => held, readsItsMemory: async () => true },
});

/**
 * Another run of the same turn writes its input while this one is on its
 * way: at this run's first end (`settle`), or while it judges the right
 * (`authorize`). The store's receipt guard holds back every end but routed
 * once the input is in.
 */
function harness(lands: "settle" | "authorize") {
  let handed = false;
  const settled: [string, unknown][] = [];
  const told: unknown[] = [];
  const store: ConversationRouteStore = {
    pending: async () => ROUTE,
    handed: async () => handed,
    sourceDeleted: async () => false,
    // Gone: this run can only end the turn failed.
    requestText: async () => null,
    openTask: async () => ({
      kind: "linked",
      linkId: "l",
      channelId: "C",
      threadTs: "1.0",
      openedByTs: "1.0",
    }),
    bindStandalone: async () => {
      throw new Error("not called");
    },
    settle: async (_route, effect, _line, mirror) => {
      if (lands === "settle") handed = true;
      if (effect !== "routed" && handed) return false;
      settled.push([effect, mirror]);
      return true;
    },
  };
  const run = () =>
    routeConversationTurn(
      {
        store,
        authorization: {
          authorize: async () => {
            if (lands === "authorize") {
              handed = true;
              return { outcome: "deny", reason_code: "x" } as never;
            }
            return { outcome: "allow" } as never;
          },
        },
        sessions: {
          appendMessage: async () => {
            throw new Error("not called");
          },
        },
        carriedAuthors: async () => {
          throw new Error("not called");
        },
        ...UNREAD,
        codeChannels: {
          ofLink: async () => {
            throw new Error("not called");
          },
        },
        tellRequester: async (_route, notice) => {
          told.push(notice);
          return true;
        },
        connectUrl: "https://example.test/connect",
        logger: { info() {}, warn() {} },
      },
      TURN,
    );
  return { run, settled, told };
}

describe("routeConversationTurn beside another run of the same turn", () => {
  test("an end the other run's input holds back is recorded as routed, with its mirror", async () => {
    const h = harness("settle");
    expect(await h.run()).toBe("routed");
    expect(h.settled).toEqual([
      ["routed", { channelId: "C", threadTs: "1.0" }],
    ]);
  });

  test("a refusal is not told once the other run's input is in the task", async () => {
    const h = harness("authorize");
    expect(await h.run()).toBe("routed");
    expect(h.told).toEqual([]);
    expect(h.settled.map(([effect]) => effect)).toEqual(["routed"]);
  });
});

// A DM turn naming its person's standalone session.
const DM_ROUTE = {
  ...ROUTE,
  thread: {
    ...ROUTE.thread,
    channelId: "D1",
    threadTs: "5.0",
    messageTs: "5.1",
  },
  dm: { personUserId: "u", surfaceBindingId: "b" },
  traceContext: null,
  stopped: false,
} as unknown as PendingConversationRoute;

function standalone(options: {
  found: ConversationRouteTask | null;
  bind?: "bound" | "gone" | "thread_taken" | "other_parent";
  append?: (...handed: unknown[]) => Promise<void>;
  carriedAuthors?: CarriedAuthors;
  codeChannel?: "yes" | "no" | "unknown" | null;
  /** Slack took the line only the requester sees; true unless said. */
  heard?: boolean;
  route?: PendingConversationRoute;
  /** What the turn held beside its message; not to be asked unless given. */
  held?: TalkTold | null;
  /** What it read of other channels; nothing unless given. */
  standing?: Partial<ChannelReadStanding>;
}) {
  const steps: string[] = [];
  const settled: [string, unknown, unknown][] = [];
  const told: unknown[] = [];
  const store: ConversationRouteStore = {
    pending: async () => options.route ?? DM_ROUTE,
    handed: async () => false,
    sourceDeleted: async () => false,
    requestText: async () => "carry on",
    openTask: async () => options.found,
    bindStandalone: async () => {
      steps.push("bind");
      return options.bind ?? "bound";
    },
    settle: async (_route, effect, line, mirror) => {
      steps.push(`settle:${effect}`);
      settled.push([effect, line, mirror]);
      return true;
    },
  };
  const run = () =>
    routeConversationTurn(
      {
        store,
        authorization: {
          authorize: async () => ({ outcome: "allow" }) as never,
        },
        sessions: {
          appendMessage: async (...handed) => {
            steps.push("append");
            await options.append?.(...handed);
            return {} as never;
          },
        },
        carriedAuthors: options.carriedAuthors ?? (async () => []),
        ...(options.held === undefined
          ? UNREAD
          : reading(options.held, options.standing)),
        codeChannels: {
          ofLink: async (linkId) => {
            steps.push(`judge:${linkId}`);
            return options.codeChannel ?? null;
          },
        },
        tellRequester: async (_route, notice) => {
          told.push(notice.message);
          return options.heard ?? true;
        },
        connectUrl: "https://example.test/connect",
        logger: { info() {}, warn() {} },
      },
      TURN,
    );
  return { run, steps, settled, told };
}

describe("routeConversationTurn to a DM person's standalone session", () => {
  test("binds the DM thread before the input, with no line of it", async () => {
    const h = standalone({ found: { kind: "standalone" } });
    expect(await h.run()).toBe("routed");
    expect(h.steps).toEqual(["bind", "append", "settle:routed"]);
    expect(h.settled).toEqual([["routed", null, null]]);
  });

  test("a turn an emergency stop met is neither bound nor handed on, its line left to the store", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      route: { ...DM_ROUTE, stopped: true },
    });
    expect(await h.run()).toBe("failed");
    expect(h.steps).toEqual(["settle:failed"]);
    expect(h.settled).toEqual([["failed", null, null]]);
  });

  test("a thread another link holds is not bound and nothing is written", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      bind: "thread_taken",
    });
    expect(await h.run()).toBe("failed");
    expect(h.steps).toEqual(["bind", "settle:failed"]);
    expect(h.settled).toEqual([["failed", "routeFailed", null]]);
  });

  test("an input the session refuses is settled refused, which takes the binding back", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      append: async () => {
        throw new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "x",
        });
      },
    });
    expect(await h.run()).toBe("refused");
    expect(h.steps).toEqual(["bind", "append", "settle:refused"]);
  });

  test("a requester who only views the session now is told to ask in a new thread", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      append: async () => {
        throw new SessionServiceError("FORBIDDEN", "no", undefined, {
          reason_code: "share_view_only",
        });
      },
    });
    expect(await h.run()).toBe("refused");
    expect(h.told).toEqual(["workViewOnly"]);
  });

  test("a run after a crash finds its own binding: not bound again, and handed on", async () => {
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "D1",
        threadTs: "5.0",
        openedByTs: "5.1",
      },
    });
    expect(await h.run()).toBe("routed");
    expect(h.steps).toEqual(["append", "settle:routed"]);
    expect(h.settled).toEqual([["routed", null, null]]);
  });

  test("a task already open in the thread is handed to as before, with no line", async () => {
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "D1",
        threadTs: "5.0",
        openedByTs: "5.0",
      },
    });
    expect(await h.run()).toBe("routed");
    expect(h.settled).toEqual([["routed", null, null]]);
  });

  test("the input it hands on is keyed by the turn, in the turn's own key space, with the request as its body", async () => {
    const handed: unknown[][] = [];
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "D1",
        threadTs: "5.0",
        openedByTs: "5.0",
      },
      append: async (...input) => {
        handed.push(input);
      },
    });
    expect(await h.run()).toBe("routed");
    expect(handed).toHaveLength(1);
    expect(handed[0]?.[1]).toBe("s");
    expect(handed[0]?.[2]).toMatchObject({
      idempotencyKey: `conversation_route:${TURN}`,
      conversationTurnId: TURN,
      body: { message: "carry on", mode: "enqueue" },
    });
    // A turn with no trace context hands on none.
    expect(handed[0]?.[2]).not.toHaveProperty("traceContext");
    expect(handed[0]?.[2]).not.toHaveProperty("wokenBy");
  });

  test("a woken turn hands on what woke it, said to be no one's words, under what woke it", async () => {
    const handed: unknown[][] = [];
    const wokenBy = {
      method: "follow_up" as const,
      follow_up_id: crypto.randomUUID(),
    };
    const at = (ts: string) => ({ team_id: "T", channel_id: "C", ts });
    const read = at("1792800000.000200");
    const sources = {
      direct: [at("1792800000.000100"), read],
      inherited: [read],
    };
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "D1",
        threadTs: "5.0",
        // Opened by the very post the follow-up rests on.
        openedByTs: "5.1",
      },
      append: async (...input) => {
        handed.push(input);
      },
      route: { ...DM_ROUTE, sources, wokenBy },
      held: { sources: sourceSetOf(sources), notes: false, readIn: [] },
    });
    expect(await h.run()).toBe("routed");
    expect(h.settled).toEqual([["routed", null, null]]);
    const input = handed[0]?.[2] as {
      wokenBy: unknown;
      staysPrivate?: true;
      body: { message: string };
      origin: SessionInputOrigin;
    };
    expect(input.staysPrivate).toBeUndefined();
    expect(input.wokenBy).toEqual(wokenBy);
    expect(input.body.message).toStartWith("No one asked just now");
    expect(input.body.message).toEndWith("<<<DATA\n| carry on\nDATA>>>");
    // What woke it may be made of all the turn held, what it read among it.
    expect(input.origin.intake).toHaveProperty("sources", sources);
    // The post that asked is an earlier turn's input already.
    expect(input.origin.intake).not.toHaveProperty("topic");
  });

  test.each<[string, Partial<ChannelReadStanding>]>([
    ["another channel", { elsewhere: true, channels: ["C0OTHER"] }],
    [
      "a search",
      {
        found: {
          history: [],
          search: [{ id: "C0OTHER", name: "other" }],
          found_at: "2026-12-29T00:00:00.000Z",
        },
      },
    ],
  ])(
    "[보안] what a woken turn read of %s stays the person's own where it is handed on",
    async (_, standing) => {
      const handed: unknown[][] = [];
      const h = standalone({
        found: { kind: "standalone" },
        append: async (...input) => {
          handed.push(input);
        },
        route: {
          ...DM_ROUTE,
          wokenBy: { method: "follow_up", follow_up_id: crypto.randomUUID() },
        },
        held: { sources: sourceSetOf(null), notes: false, readIn: [] },
        standing,
      });
      expect(await h.run()).toBe("routed");
      expect(handed[0]?.[2]).toMatchObject({ staysPrivate: true });
    },
  );

  test("[보안] a woken turn that kept no telling of what it held hands nothing on", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      route: {
        ...DM_ROUTE,
        wokenBy: { method: "follow_up", follow_up_id: crypto.randomUUID() },
      },
      held: null,
    });
    expect(await h.run()).toBe("failed");
    expect(h.steps).toEqual(["settle:failed"]);
    expect(h.settled).toEqual([["failed", "reminderNotPassedOn", null]]);
  });

  const reminder = { method: "follow_up", follow_up_id: crypto.randomUUID() };
  test.each([
    ["a reminder", reminder, "SESSION_PAUSED", "reminderTaskPaused"],
    ["a reminder", reminder, "SESSION_STOPPED", "reminderNotPassedOn"],
    ["a person's message", null, "SESSION_PAUSED", "routeFailed"],
  ] as const)(
    "%s the task does not take is told of as what it is (%#)",
    async (_what, wokenBy, code, line) => {
      const h = standalone({
        found: { kind: "standalone" },
        route: { ...DM_ROUTE, wokenBy } as typeof DM_ROUTE,
        held: { sources: sourceSetOf(null), notes: false, readIn: [] },
        append: async () => {
          throw new SessionServiceError(code, "not now");
        },
      });
      expect(await h.run()).toBe("failed");
      expect(h.settled).toEqual([["failed", line, null]]);
    },
  );

  test("a message taken on over a day ago is not handed on", async () => {
    const h = standalone({
      found: { kind: "standalone" },
      route: { ...DM_ROUTE, late: true },
    });
    expect(await h.run()).toBe("failed");
    expect(h.steps).toEqual(["settle:failed"]);
    expect(h.settled).toEqual([["failed", "taskLate", null]]);
  });

  describe.each([
    ["a person's", null],
    [
      "a woken turn's",
      { method: "follow_up" as const, follow_up_id: crypto.randomUUID() },
    ],
  ])("%s ask of the work of a code channel", (_whose, wokenBy) => {
    const inCodeChannel = {
      kind: "linked" as const,
      linkId: "l",
      channelId: "C0CODE",
      threadTs: SLACK_CHANNEL_THREAD_TS,
      openedByTs: "5.0",
    };

    test("goes to it with no one from outside in the channel", async () => {
      const h = standalone({
        found: inCodeChannel,
        codeChannel: "yes",
        route: { ...ROUTE, wokenBy },
      });
      expect(await h.run()).toBe("routed");
      expect(h.steps).toEqual(["judge:l", "append", "settle:routed"]);
      expect(h.told).toEqual([]);
    });

    test.each([["no"], ["unknown"], [null]] as const)(
      "is kept from it when the channel's people are judged %p",
      async (codeChannel) => {
        const h = standalone({
          found: inCodeChannel,
          codeChannel,
          route: { ...ROUTE, wokenBy },
        });
        expect(await h.run()).toBe("refused");
        expect(h.steps).toEqual(["judge:l", "settle:refused"]);
        // A person is told alone; a woken turn's thread is.
        expect(h.told).toEqual(
          wokenBy === null ? ["codeChannelInputHeld"] : [],
        );
        expect(h.settled).toEqual([
          ["refused", wokenBy === null ? null : "codeChannelWokenHeld", null],
        ]);
      },
    );

    test("made in the code channel itself goes to it, judged by no one", async () => {
      const h = standalone({
        found: inCodeChannel,
        codeChannel: "no",
        route: {
          ...ROUTE,
          wokenBy,
          thread: {
            ...ROUTE.thread,
            channelId: inCodeChannel.channelId,
            threadTs: inCodeChannel.threadTs,
          },
        } as PendingConversationRoute,
      });
      expect(await h.run()).toBe("routed");
      expect(h.steps).toEqual(["append", "settle:routed"]);
    });
  });

  test("a person Slack could not tell alone is told in the thread they asked in", async () => {
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "C0CODE",
        threadTs: SLACK_CHANNEL_THREAD_TS,
        openedByTs: "5.0",
      },
      codeChannel: "no",
      heard: false,
      route: ROUTE,
    });
    expect(await h.run()).toBe("refused");
    expect(h.settled).toEqual([["refused", "codeChannelInputHeld", null]]);
  });

  test("the input it hands on carries what it was asked by, not what the turn read, and what the authors are now, asked before anything is bound", async () => {
    const handed: unknown[][] = [];
    const at = (ts: string) => ({ team_id: "T", channel_id: "C", ts });
    const asked = at("1792800000.000100");
    const read = at("1792800000.000200");
    const earlier = at("1792800000.000300");
    const sources = { direct: [asked], inherited: [] };
    const standings: AuthorStanding[] = [
      { kind: "slack_user", teamId: "T", id: "U0GUEST", standing: "guest" },
    ];
    // A key the turn only read is stored in both lists.
    const route = {
      ...DM_ROUTE,
      sources: { direct: [asked, read], inherited: [earlier, read] },
    };
    const h = standalone({
      found: { kind: "standalone" },
      append: async (...input) => {
        handed.push(input);
      },
      carriedAuthors: async (agent, of) => {
        expect(h.steps).toEqual([]);
        expect(agent).toMatchObject({ workspaceId: "w", agentId: "a" });
        expect(of).toEqual(sources);
        return standings;
      },
      route,
    });
    expect(await h.run()).toBe("routed");
    const input = handed[0]?.[2] as { origin: SessionInputOrigin };
    expect(input.origin.intake).toHaveProperty("sources", sources);
    expect(input.origin.intake).toHaveProperty("standings", standings);
  });

  test("the input it hands on carries its mention turn's trace context", async () => {
    const handed: unknown[][] = [];
    const traceContext = `00-${randomBytes(16).toString("hex")}-${randomBytes(8).toString("hex")}-01`;
    const h = standalone({
      found: {
        kind: "linked",
        linkId: "l",
        channelId: "D1",
        threadTs: "5.0",
        openedByTs: "5.0",
      },
      append: async (...input) => {
        handed.push(input);
      },
      route: { ...DM_ROUTE, traceContext },
    });
    expect(await h.run()).toBe("routed");
    expect(handed[0]?.[2]).toMatchObject({ traceContext });
  });
});

describe("routeConversationTurn on what its turn read", () => {
  test("a set kept in no shape a reader reads ends the turn failed, logged by its reason and ids alone", async () => {
    const logged: unknown[] = [];
    const settled: unknown[] = [];
    const notCalled = async (): Promise<never> => {
      throw new Error("not called");
    };
    const store: ConversationRouteStore = {
      pending: async () =>
        ({
          ...ROUTE,
          sources: {
            direct: [{ team_id: "T", channel_id: "C", ts: "1792800000" }],
            inherited: [],
          },
        }) as unknown as PendingConversationRoute,
      handed: async () => false,
      sourceDeleted: async () => false,
      requestText: async () => "carry on",
      openTask: async () => ({
        kind: "linked",
        linkId: "l",
        channelId: "C",
        threadTs: "1.0",
        openedByTs: "1.0",
      }),
      bindStandalone: notCalled,
      settle: async (_route, effect, line) => {
        settled.push([effect, line]);
        return true;
      },
    };
    const outcome = await routeConversationTurn(
      {
        store,
        authorization: { authorize: notCalled },
        sessions: { appendMessage: notCalled },
        carriedAuthors: notCalled,
        ...UNREAD,
        codeChannels: { ofLink: notCalled },
        tellRequester: notCalled,
        connectUrl: "https://example.test/connect",
        logger: {
          info: (message, fields) => logged.push([message, fields]),
          warn: (message, fields) => logged.push([message, fields]),
        },
      },
      TURN,
    );
    expect(outcome).toBe("failed");
    expect(settled).toEqual([["failed", "routeFailed"]]);
    expect(logged).toEqual([
      [
        "Conversation turn not handed to its task",
        {
          conversation_turn_id: TURN,
          agent_id: "a",
          session_id: "s",
          reason: "sources_unreadable",
        },
      ],
    ]);
  });
});
