import { afterEach, describe, expect, test } from "bun:test";
import {
  createThreadSessionRouter,
  type SessionLinkRecord,
  type StoppedWork,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import { createSlackSessionHandler } from "./slack-session-handler.ts";
import { createMemorySlackNoticeSink } from "./testing/slack-fakes.ts";

const BOT = "U0BOT";

const link: SessionLinkRecord = {
  id: "link-1",
  workspaceId: "ws",
  installationId: "inst",
  surfaceBindingId: "bind",
  surfaceRef: "C1:1.0",
  channelId: "C1",
  threadId: "1.0",
  openedByTs: "1.0",
  agentId: "agent",
  releaseId: "rel",
  sessionId: "sess",
  createdBy: null,
  revokedAt: null,
};

// Paused by the platform for a person's answer: a person's mention is kept
// as the work's turn.
const PARKED: StoppedWork = {
  admission: "paused",
  pauseReason: "awaiting_input",
  revision: 4,
  episode: "ep-1",
  turns: 2,
  emergencyStopHolds: false,
  byPerson: false,
  language: null,
};
// The work the mention meets: parked, unless a test pauses it otherwise.
let parked: StoppedWork = PARKED;
afterEach(() => {
  parked = PARKED;
});

/** What of the thread and of who writes in it a test says otherwise. */
type Thread = {
  audience?: Record<string, unknown>;
  boundReplies?: Record<string, unknown>;
  slack?: Record<string, unknown>;
  allowedBots?: string[];
  /** What each post delivered, in turn, says otherwise. */
  posts?: Record<string, unknown>[];
  /** The thread's work ended in this session: the thread has no link now. */
  endedIn?: string;
};

/** A linked person's mention in the bound thread of parked work. */
async function mention(
  appended: {
    resumed?: true;
    held_by?: "session_limit";
  },
  thread: Thread = {},
) {
  const memory = createMemorySlackNoticeSink();
  const sent: unknown[] = [];
  /** What each session opened goes on from; null for nothing. */
  const opened: (string | null)[] = [];
  const { endedIn } = thread;
  const found = endedIn === undefined ? link : null;
  const handler = createSlackSessionHandler({
    threadSessions: createThreadSessionRouter({
      links: {
        find: async () => found,
        openedSession: async () => null,
        reserve: async ({ openedByTs }: { openedByTs: string }) => ({
          link: { ...link, sessionId: null, openedByTs },
          reserved: true,
        }),
        attachSession: async (_link: string, sessionId: string) => ({
          ...link,
          sessionId,
        }),
        closedSessions: async () => (endedIn === undefined ? [] : [endedIn]),
      } as never,
      sessions: {
        endedInSlack: async (_caller: unknown, sessionId: string) => ({
          sessionId,
          turns: [],
        }),
        createSession: async (
          _caller: unknown,
          { carry }: { carry?: { sessionId: string } },
        ) => {
          opened.push(carry?.sessionId ?? null);
          return { session_id: "next" };
        },
        appendMessage: async (
          _caller: unknown,
          _id: string,
          input: unknown,
        ) => {
          sent.push(input);
          return {
            turn_id: "3",
            receipt_id: "receipt-1",
            receipt_status: "accepted",
            ...appended,
          };
        },
      } as never,
      conversations: {
        findOrCreateConversation: async () => ({ id: "conv-1" }),
        findOrCreateThreadTopic: async () => ({ id: "topic-1" }),
        findOrCreateFloorTopic: async () => "floor-1",
      } as never,
    }),
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "ws",
        agentId: "agent",
        identity: { id: "id", revision: 1 },
        installationId: "inst",
        botUserId: BOT,
        allowedBotUserIds: thread.allowedBots ?? [],
        werftBotUserIds: [],
      }),
    },
    authorization: {
      authorize: async () => ({
        outcome: "allow",
        reason_code: "allowed",
        decision_id: "decision-1",
      }),
    },
    links: {
      resolveLinkedSubject: async () => ({
        status: "linked",
        userId: "user-1",
        workspaceId: "ws",
        linkedAccount: { id: "la-1" },
      }),
    },
    threadConversations: { setConversationMuted: async () => "unchanged" },
    agentDetails: { get: async () => ({ active_settings: { id: "rel" } }) },
    sessionLinks: {
      find: async () => found,
      closedSessions: async () => [],
      slackTurn: async () => null,
      setMuted: async () => false,
    },
    inbox: {
      followers: async () => [],
      renew: async () => ({ installationStatus: "active" }),
    },
    leaseMs: 60_000,
    buffer: {
      place: async () => ({
        rollout: "off",
        agentActive: true,
        channelState: "active",
      }),
      engagedThread: async () => false,
    },
    bindings: {
      findLiveSlackChannel: async () => ({
        status: "ready",
        mode: "on",
        listen: "mention",
        approvedAt: null,
        channelKind: "public_channel",
      }),
      resolveSlackChannel: async () => ({
        id: "bind",
        mode: "on",
        approvedAt: null,
        channelKind: "public_channel",
        ceiling: null,
      }),
      findPendingApproval: async () => null,
    },
    settings: { getSettings: async () => null },
    audience: {
      unheardReason: async () => null,
      channelSharing: async () => null,
      ...thread.audience,
    },
    botToken: async () => "bot-token",
    stops: { stoppedBefore: async () => false, stop: async () => null },
    slack: {
      channelKind: async () => "channel",
      channelPlace: async () => ({ kind: "channel" }),
      userInfo: async () => ({ id: "U1", teamId: "T1" }),
      threadReplies: async () => ({ messages: [], nextCursor: null }),
      permalink: async () => "https://slack.example/p",
      ...thread.slack,
    },
    boundReplies: {
      progressShown: async () => false,
      repliedQuestion: () => Promise.resolve(null),
      stoppedWork: async () => parked,
      waitsForPerson: async () => false,
      hiddenWork: async () => null,
      hiddenByAdmin: async () => null,
      heldSince: async () => null,
      holdFrom: async () => undefined,
      deletedPosts: async () => [],
      heldForWork: async () => false,
      answeredUnasked: async () => false,
      takenByTurn: async () => false,
      engagedBefore: async () => false,
      heldWorkSession: async () => null,
      closedWork: async () => null,
      work: async () => "open",
      ...thread.boundReplies,
    },
    botTalk: {
      facts: async () => ({
        now: new Date(),
        lastSequence: 2,
        talkSince: null,
        turns: [],
      }),
    },
    notices: memory.sink,
    logger: { info: () => {}, warn: () => {} },
    connectUrl: "https://werft.example/connect",
    agentsUrl: "",
  } as never);
  for (const post of thread.posts ?? [{}]) {
    await handler({
      id: "row-1",
      eventId: "Ev1",
      appId: "A1",
      teamId: "T1",
      agentId: "agent",
      workspaceId: "ws",
      slackAppId: "sa",
      attempts: 1,
      payload: {
        event: {
          type: "message",
          channel: "C1",
          channel_type: "channel",
          ts: "2.0",
          thread_ts: "1.0",
          user: "U1",
          text: `<@${BOT}> go on`,
          ...post,
        },
      },
    } as unknown as SurfaceInboundClaim);
  }
  return {
    sent,
    opened,
    kept: memory.notices.filter(
      (notice) => notice.notice.message === "workPausedInputHeld",
    ),
    notices: memory.notices,
  };
}

describe("a person's mention in the thread of work parked for an answer", () => {
  test("kept while the work stays paused: they alone are told it was kept", async () => {
    const { sent, kept } = await mention({});
    expect(sent).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      slackUserId: "U1",
      reason: "work_stopped",
    });
  });

  test("that wakes a park whose requests all expired: nothing says it waits, as the work goes on", async () => {
    const { sent, kept } = await mention({ resumed: true });
    expect(sent).toHaveLength(1);
    expect(kept).toEqual([]);
  });
});

describe("a person's mention in the thread of work whose request is still up", () => {
  const asked = (waits: boolean, thread: Thread = {}) =>
    mention(
      {},
      {
        ...thread,
        boundReplies: {
          stoppedWork: () => Promise.resolve(null),
          waitsForPerson: () => Promise.resolve(waits),
        },
      },
    );

  test("is kept as its next turn, and they alone are told at once that it waits", () =>
    asked(true).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toMatchObject([
        { notice: { message: "workWaitsInputHeld" }, slackUserId: "U1" },
      ]);
    }));

  test("is told once for each post, however often the post is delivered", () =>
    asked(true, { posts: [{}, {}, { ts: "3.0" }] }).then(({ notices }) => {
      expect(notices.map(({ onceKey }) => onceKey)).toEqual([
        "inst:C1:1.0:U1:work_waits:2.0",
        "inst:C1:1.0:U1:work_waits:3.0",
      ]);
    }));

  test("written by an allowed bot, is kept and tells it nothing", () =>
    asked(true, {
      allowedBots: ["U1"],
      posts: [{ bot_id: "B1" }],
      slack: {
        userInfo: () =>
          Promise.resolve({ id: "U1", team_id: "T1", is_bot: true }),
      },
    }).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toEqual([]);
    }));

  test("is told nothing where the work waits for nobody", () =>
    asked(false).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toEqual([]);
    }));
});

describe("a post in the thread of work that ended", () => {
  const opens = (thread: Thread) =>
    mention({}, { ...thread, endedIn: "ended" }).then(({ opened }) => opened);

  test("is work that goes on from it where a person mentions the agent", async () =>
    expect(await opens({})).toEqual(["ended"]));

  test("is work of its own where a bot does", async () =>
    expect(
      await opens({
        allowedBots: ["U1"],
        posts: [{ bot_id: "B1" }],
        slack: {
          userInfo: async () => ({ id: "U1", teamId: "T1", is_bot: true }),
        },
      }),
    ).toEqual([null]));

  test("is no work where it mentions nobody", async () =>
    expect(await opens({ posts: [{ text: "thanks, all" }] })).toEqual([]));
});

describe("a person's mention that carries the replies a stop left unheard", () => {
  test("says who wrote each post, and what each reply's writer is now", () =>
    mention(
      { resumed: true },
      {
        // An answer from before would leave the replies out.
        audience: {
          unheardReason: ({ fresh }: { fresh?: boolean }) =>
            Promise.resolve(fresh === true ? null : "external_user"),
        },
        boundReplies: {
          heldSince: () =>
            Promise.resolve({ ts: "1.1", hidden: false, bots: false }),
        },
        slack: {
          threadReplies: () =>
            Promise.resolve({
              messages: [
                { ts: "1.2", user: "U2", text: "from a guest" },
                { ts: "1.3", user: "U3", text: "from a member" },
              ],
              nextCursor: null,
            }),
          userInfo: (_token: unknown, id: string) =>
            Promise.resolve({
              id,
              team_id: "T1",
              is_restricted: id === "U2",
            }),
        },
      },
    ).then(({ sent }) => {
      const wrote = (ts: string, id: string) => ({
        place: { teamId: "T1", channelId: "C1", ts },
        writer: { kind: "slack_user", id },
      });
      const is = (id: string, standing: string) => ({
        kind: "slack_user",
        teamId: "T1",
        id,
        standing,
      });
      expect(sent).toMatchObject([
        {
          origin: {
            intake: {
              written: [
                wrote("2.0", "U1"),
                wrote("1.2", "U2"),
                wrote("1.3", "U3"),
              ],
              standings: [is("U2", "guest"), is("U3", "member")],
            },
          },
        },
      ]);
    }));
});

describe("a person's mention in the thread of work paused for heavy token use (T14)", () => {
  const tokenPaused = () => {
    parked = { ...PARKED, pauseReason: "heavy_token_use" };
  };

  test("that wakes it is kept as its turn and told nothing", () => {
    tokenPaused();
    return mention({ resumed: true }).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toEqual([]);
    });
  });

  test("that the session's limits hold is kept, and they alone are told why, under the pause's one key", () => {
    tokenPaused();
    return mention({ held_by: "session_limit" }).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        notice: { message: "workPausedOverBudget" },
        slackUserId: "U1",
        reason: "work_stopped",
        onceKey: "inst:C1:1.0:stopped_work:sess:ep-1:held",
      });
    });
  });

  test("that only waits, as from a server that does not say held_by, is kept and told nothing", () => {
    tokenPaused();
    return mention({}).then(({ sent, notices }) => {
      expect(sent).toHaveLength(1);
      expect(notices).toEqual([]);
    });
  });
});
