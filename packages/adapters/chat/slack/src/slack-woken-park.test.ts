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
  language: null,
};
// The work the mention meets: parked, unless a test pauses it otherwise.
let parked: StoppedWork = PARKED;
afterEach(() => {
  parked = PARKED;
});

/** A linked person's mention in the bound thread of parked work. */
async function mention(appended: {
  resumed?: true;
  held_by?: "session_limit";
}) {
  const memory = createMemorySlackNoticeSink();
  const sent: unknown[] = [];
  const handler = createSlackSessionHandler({
    threadSessions: createThreadSessionRouter({
      links: {
        find: async () => link,
        openedSession: async () => null,
      } as never,
      sessions: {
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
        allowedBotUserIds: [],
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
    botTurns: {
      reset: async () => {},
      claim: async () => ({ outcome: "counted" as const }),
      release: async () => {},
    },
    sessionLinks: {
      find: async () => link,
      closedSessions: async () => [],
      slackTurn: async () => null,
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
      requireApproval: async () => false,
    },
    settings: { getSettings: async () => null },
    audience: {
      unheardReason: async () => null,
      channelSharing: async () => null,
    },
    botToken: async () => "bot-token",
    stops: { stoppedBefore: async () => false, stop: async () => null },
    slack: {
      channelKind: async () => "channel",
      channelPlace: async () => ({ kind: "channel" }),
      userInfo: async () => ({ id: "U1", teamId: "T1" }),
      threadReplies: async () => ({ messages: [], nextCursor: null }),
      permalink: async () => "https://slack.example/p",
    },
    boundReplies: {
      stoppedWork: async () => parked,
      hiddenWork: async () => null,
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
    },
    notices: memory.sink,
    logger: { info: () => {}, warn: () => {} },
    connectUrl: "https://werft.example/connect",
    agentsUrl: "",
  } as never);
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
      },
    },
  } as unknown as SurfaceInboundClaim);
  return {
    sent,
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
