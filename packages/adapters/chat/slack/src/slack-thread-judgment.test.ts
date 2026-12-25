import { describe, expect, test } from "bun:test";
import {
  type ConversationRollout,
  MESSAGE_MAX_BYTES,
  type SlackChannelSharing,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createThreadSessionRouter,
  type DecisionLog,
  type MentionTurnRequest,
  type StoppedWork,
  type SurfaceInboundClaim,
  type SurfaceInboundFollower,
  type TaskReplyRoute,
} from "@werft-ai/platform";
import { createSlackAudience } from "./slack-audience.ts";
import { SlackInboundDeferred } from "./slack-inbox.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";
import { createMemorySlackNoticeSink } from "./testing/slack-fakes.ts";

// The handler over the test's fake stores, its router made from them.
const createRoutedHandler = (deps: Record<string, unknown>) =>
  createSlackSessionHandler({
    ...deps,
    threadSessions: createThreadSessionRouter({
      links: deps.sessionLinks as never,
      sessions: {} as never,
      conversations: (deps.conversations ?? {}) as never,
    }),
  } as never);

const BOT = "U0BOT";
const WENT_ON = "went on to a session turn";
/** The last receive()'s task replies, for one whose handler threw. */
let lastTaskReplies: Record<string, unknown>[] = [];

/**
 * What the handler hands the inbox for a reply it does not turn into a new
 * turn here: a retried turn's input, or a post held in the buffer.
 */
async function receive(options: {
  rollout: ConversationRollout;
  linked: boolean;
  engaged?: boolean;
  unheard?: string | null;
  listen?: "free" | "mention" | "off";
  text?: string;
  /** The bound session's work, read once the rollout is on. */
  work?: "open" | "closed";
  /** Where the store sends a reply of work going on. */
  taskRoute?: TaskReplyRoute;
  /** False: no turn took the post yet, so this is its first reading. */
  taken?: boolean;
  /** The post was held for its work's judgment before. */
  held?: boolean;
  /** The work began closing after the route read it open. */
  closing?: boolean;
  /** The bound session is stopped or paused. */
  stopped?: StoppedWork;
  /** The thread's conversation has others doing work for the poster. */
  handedOn?: boolean;
  /** null: an event that does not say its channel's kind. */
  channelType?: string | null;
  /** The kind Slack says the channel is, asked. */
  slackKind?: string;
}) {
  const engagedAsked: unknown[] = [];
  const workAsked: string[] = [];
  const taskReplies: Record<string, unknown>[] = [];
  lastTaskReplies = taskReplies;
  const handler = createRoutedHandler({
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
    sessionLinks: {
      find: async () =>
        options.linked
          ? {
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
            }
          : null,
      // A turn already taken: the retry path hands its input back.
      closedSessions: async () => [],
      slackTurn: async () =>
        (options.taken ?? true) ? { sequence: 3, requesterId: "user-1" } : null,
    },
    inbox: { followers: async () => [] },
    buffer: {
      place: async () => ({
        rollout: options.rollout,
        agentActive: true,
        channelState: "active",
      }),
      engagedThread: async (key: unknown) => {
        engagedAsked.push(key);
        return options.engaged ?? false;
      },
    },
    bindings: {
      findLiveSlackChannel: async () => ({
        status: "ready",
        mode: "on",
        listen: options.listen ?? "mention",
        approvedAt: null,
        channelKind: "public_channel",
      }),
      resolveSlackChannel: async () => null,
    },
    settings: { getSettings: async () => null },
    audience: { unheardReason: async () => options.unheard ?? null },
    botToken: async () => "bot-token",
    conversations: {
      findOrCreateConversation: async () => ({ id: "conv-1" }),
      findOrCreateThreadTopic: async () => ({ id: "topic-1" }),
    },
    stops: { stoppedBefore: async () => false },
    slack: {
      channelKind: async () => options.slackKind,
      userInfo: async () => {
        throw new Error(WENT_ON);
      },
    },
    boundReplies: {
      stoppedWork: async () => options.stopped ?? null,
      hiddenWork: async () => null,
      heldSince: async () => null,
      holdFrom: async () => undefined,
      deletedPosts: async () => [],
      heldForWork: async () => options.held ?? false,
      answeredUnasked: async () => false,
      takenByTurn: async () => false,
      engagedBefore: async () => false,
      heldWorkSession: async () =>
        options.held === true
          ? { sessionId: "sess", spokeUnanswered: false }
          : null,
      closedWork: async () =>
        options.closing === true
          ? { state: "settling" as const, endReceiptId: null }
          : (options.work ?? "closed") === "open"
            ? null
            : { state: "done" as const, endReceiptId: null },
      work: async (sessionId: string) => {
        workAsked.push(sessionId);
        return options.work ?? "closed";
      },
      taskReply: async (reply: Record<string, unknown>) => {
        taskReplies.push(reply);
        return options.taskRoute ?? "session";
      },
    },
    threadConversations: {
      stopHandedOn: async () => options.handedOn ?? false,
    },
    notices: createMemorySlackNoticeSink().sink,
    logger: { info: () => {}, warn: () => {} },
  } as never);
  const claim = {
    id: "row-1",
    eventId: "Ev1",
    appId: "A1",
    teamId: "T1",
    agentId: "agent",
    workspaceId: "ws",
    slackAppId: "sa",
    payload: {
      event: {
        type: "message",
        channel: "C1",
        ts: "2.0",
        thread_ts: "1.0",
        user: "U1",
        text: options.text ?? "sounds good",
        ...(options.channelType === null
          ? {}
          : { channel_type: options.channelType ?? "channel" }),
      },
    },
  } as unknown as SurfaceInboundClaim;
  return {
    receipt: (await handler(claim)) as Record<string, unknown> | undefined,
    engagedAsked,
    workAsked,
    taskReplies,
  };
}

describe("a bound thread's unmentioned reply asks for M1's judgment", () => {
  test("in shadow, with the rule's call beside it", async () => {
    const { receipt } = await receive({ rollout: "shadow", linked: true });
    expect(receipt).toMatchObject({
      engagement: "bound",
      judgment: { rule: { decision: "reply", reason: "default_reply" } },
    });
  });

  test("a skip rule is carried as it is", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: true,
      text: "<@U2> take a look",
    });
    expect(receipt?.judgment).toEqual({
      rule: { decision: "skip", reason: "addressed_to_other_user" },
    });
  });

  test("an escaped mention of another user is not addressed to them", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: true,
      text: "&lt;@U2&gt; take a look",
    });
    expect(receipt?.judgment).toEqual({
      rule: { decision: "reply", reason: "default_reply" },
    });
  });

  test("not with the switch off", async () => {
    const { receipt } = await receive({ rollout: "off", linked: true });
    expect(receipt).toMatchObject({ engagement: "bound" });
    expect(receipt).not.toHaveProperty("judgment");
  });

  test("not for a poster who may not be heard (a guest)", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: true,
      unheard: "guest",
    });
    expect(receipt).not.toHaveProperty("judgment");
  });
});

describe("an unbound thread the agent took part in lately", () => {
  test("holds the reply for an m1_engaged judgment", async () => {
    const { receipt, engagedAsked } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: true,
    });
    expect(engagedAsked).toEqual([
      {
        kind: "channel",
        workspaceId: "ws",
        agentId: "agent",
        teamId: "T1",
        channelId: "C1",
        threadTs: "1.0",
      },
    ]);
    expect(receipt).toMatchObject({
      topicId: "topic-1",
      ts: "2.0",
      buffered: { body: "sounds good", slackUserId: "U1" },
      judgment: "m1_engaged",
    });
  });

  test("the held body is read from Slack's escapes, the mention check is not", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: true,
      text: `&lt;@${BOT}&gt; A &amp;&amp; B &amp;lt;`,
    });
    expect(receipt).toMatchObject({
      buffered: { body: `<@${BOT}> A && B &lt;` },
    });
  });

  test("a body only its read form fits in is held, as the size is checked on what is held", async () => {
    // "&lt;" is four bytes of text and one once read.
    const count = MESSAGE_MAX_BYTES / 4 + 1;
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: true,
      text: "&lt;".repeat(count),
    });
    expect(receipt).toMatchObject({ buffered: { body: "<".repeat(count) } });
  });

  test("a thread not engaged under mention-only is not held", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: false,
    });
    expect(receipt).toBeUndefined();
  });

  test("a thread not engaged under free listening is a plain buffer hold", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: false,
      listen: "free",
    });
    expect(receipt).toMatchObject({ buffered: { body: "sounds good" } });
    expect(receipt).not.toHaveProperty("judgment");
  });

  test("a channel that listens to nothing holds nothing, engaged or not", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: true,
      listen: "off",
    });
    expect(receipt).toBeUndefined();
  });

  test("with the switch off nothing is asked", async () => {
    const { receipt, engagedAsked } = await receive({
      rollout: "off",
      linked: false,
      engaged: true,
    });
    expect(receipt).toBeUndefined();
    expect(engagedAsked).toEqual([]);
  });

  test("an unheard poster is not held", async () => {
    const { receipt } = await receive({
      rollout: "shadow",
      linked: false,
      engaged: true,
      unheard: "guest",
    });
    expect(receipt).toBeUndefined();
  });
});

describe("once the rollout is on, a bound thread's unmentioned reply is routed by its work", () => {
  test("work done: held for M1 (m1), no session turn", async () => {
    const { receipt, workAsked } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
    });
    expect(workAsked).toEqual(["sess"]);
    expect(receipt).toEqual({
      topicId: "topic-1",
      channelId: "C1",
      ts: "2.0",
      buffered: { body: "sounds good", slackUserId: "U1" },
      judgment: {
        grade: "m1",
        rule: { decision: "reply", reason: "default_reply" },
      },
    });
  });

  test("work done, an escaped mention of another user is not addressed to them", async () => {
    const { receipt } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      text: "&lt;@U2&gt; take a look",
    });
    expect(receipt?.judgment).toEqual({
      grade: "m1",
      rule: { decision: "reply", reason: "default_reply" },
    });
  });

  test("work done, a channel that listens to nothing: dropped, nothing held", async () => {
    const { receipt, taskReplies } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      listen: "off",
    });
    expect(receipt).toBeUndefined();
    expect(taskReplies).toEqual([]);
  });

  test("work going on, not judged yet: the event waits, its thread aside", async () => {
    const waiting = receive({
      rollout: "on",
      linked: true,
      taken: false,
      work: "open",
      taskRoute: "waiting",
    });
    await expect(waiting).rejects.toBeInstanceOf(SlackInboundDeferred);
  });

  test("work going on, kept quiet: no session turn", async () => {
    const { receipt, taskReplies } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      work: "open",
      taskRoute: "quiet",
    });
    expect(receipt).toBeUndefined();
    expect(taskReplies).toEqual([
      expect.objectContaining({
        topicId: "topic-1",
        channelId: "C1",
        ts: "2.0",
        body: "sounds good",
        slackUserId: "U1",
        waitMs: 30_000,
      }),
    ]);
  });

  test("work going on, spoken or not judged: the work takes it", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        work: "open",
        taskRoute: "session",
      }),
    ).rejects.toThrow(WENT_ON);
    expect(lastTaskReplies).toHaveLength(1);
  });

  test("sent to the work unheld (the gate closed), its work closing since: the event waits", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        work: "open",
        taskRoute: "session",
        closing: true,
      }),
    ).rejects.toBeInstanceOf(SlackInboundDeferred);
    expect(lastTaskReplies).toHaveLength(1);
  });

  test("a turn retried after its work took the post carries no judgment", async () => {
    const { receipt, workAsked } = await receive({
      rollout: "on",
      linked: true,
    });
    expect(receipt).toMatchObject({ engagement: "bound" });
    expect(receipt).not.toHaveProperty("judgment");
    expect(workAsked).toEqual([]);
  });

  test("work going on, a stop word: no judgment is waited for", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        work: "open",
        taskRoute: "waiting",
        text: "stop",
      }),
    ).rejects.toThrow(WENT_ON);
    expect(lastTaskReplies).toEqual([]);
  });

  for (const admission of ["stopped", "paused"] as const) {
    test(`work ${admission}: M1 is asked of no reply, which goes the current path (94S-2520)`, async () => {
      await expect(
        receive({
          rollout: "on",
          linked: true,
          taken: false,
          work: "open",
          taskRoute: "waiting",
          stopped: {
            admission,
            pauseReason: null,
            revision: 3,
            episode: "0",
            turns: 1,
            emergencyStopHolds: false,
            language: null,
          },
        }),
      ).rejects.toThrow(WENT_ON);
      expect(lastTaskReplies).toEqual([]);
    });
  }

  test("a reply held before answers by its hold, though Slack cannot say its audience now", async () => {
    const { receipt, taskReplies } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      held: true,
      unheard: "audience_unconfirmed",
      taskRoute: "quiet",
    });
    expect(receipt).toBeUndefined();
    expect(taskReplies).toHaveLength(1);
  });

  test("an event that does not say its channel turned private is not judged before the channel's kind is", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        channelType: null,
        slackKind: "private_channel",
      }),
    ).rejects.toThrow(WENT_ON);
    expect(lastTaskReplies).toEqual([]);
  });

  test("a held reply's text is decoded as the buffer holds a post", async () => {
    const { receipt } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      text: "A &amp;&amp; B",
    });
    expect(receipt).toMatchObject({ buffered: { body: "A && B" } });
    const { taskReplies } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      work: "open",
      taskRoute: "quiet",
      text: "A &amp;&amp; B",
    });
    expect(taskReplies).toEqual([expect.objectContaining({ body: "A && B" })]);
  });

  test("a reply within the limit once decoded is held, though its Slack text is past it", async () => {
    const { receipt } = await receive({
      rollout: "on",
      linked: true,
      taken: false,
      text: `${"a".repeat(MESSAGE_MAX_BYTES - 4)}&amp;`,
    });
    expect(receipt).toMatchObject({ judgment: { grade: "m1" } });
  });

  test("a mention of the agent is not routed: its session takes it", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        text: `<@${BOT}> sounds good`,
      }),
    ).rejects.toThrow(WENT_ON);
    expect(lastTaskReplies).toEqual([]);
  });
});

// The installing team's members, and someone of the organization that
// shares the channel (Slack Connect).
const MEMBER = "U0MEMBER";
const COLLEAGUE = "U0COLLEAGUE";
const PARTNER = "U0PARTNER";
const TEAM = "T1";

/**
 * The handler with the real audience and the real decision over a channel
 * whose sharing Slack reports as `sharing`, the rollout on: what turns it
 * starts, what it decides, and what it logs.
 */
function sharedChannelHandler(options: {
  sharing: SlackChannelSharing;
  /** The thread's work closed, so its mentions behind are let go together. */
  closedWork?: boolean;
  /** Whose work the thread's conversation has others doing. */
  handedOn?: string;
}) {
  const stops: unknown[][] = [];
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const installationId = crypto.randomUUID();
  const bindingId = crypto.randomUUID();
  const releaseId = crypto.randomUUID();
  // Who Slack says is the other organization's; a test may add to it.
  const partners = new Set([PARTNER]);
  // Slack user id → the person their linked account names.
  const people = new Map<string, string>([
    [MEMBER, crypto.randomUUID()],
    [COLLEAGUE, crypto.randomUUID()],
  ]);
  const turns: MentionTurnRequest[] = [];
  const decisions: Parameters<DecisionLog["record"]>[0][] = [];
  const logged: { message: string; fields: Record<string, unknown> }[] = [];
  const logger = {
    info: (message: string, fields: Record<string, unknown> = {}) => {
      logged.push({ message, fields });
    },
    warn: (message: string, fields: Record<string, unknown> = {}) => {
      logged.push({ message, fields });
    },
  };
  const userInfo = async (_token: string, id: string) => ({
    id,
    team_id: partners.has(id) ? "T0PARTNER" : TEAM,
  });
  const live = {
    status: "ready",
    mode: "on",
    listen: "free",
    approvedAt: null,
    channelKind: "public_channel",
  };
  const binding = {
    id: bindingId,
    workspaceId,
    agentId,
    installationId,
    channelId: "C1",
    channelKind: "public_channel",
    mode: "on",
    listen: "free",
    ceiling: {
      actions: [
        "session.read",
        "session.submit",
        "session.control",
        "session.approve",
      ],
      disclosure: "full",
    },
    status: "ready",
    approvedAt: null,
    revision: 1,
  };
  const authorization = createAuthorizationPolicy({
    identity: {
      async reread(subject) {
        const userId = subject.actor_user_id;
        if (userId === undefined || ![...people.values()].includes(userId)) {
          return { status: "unlinked" };
        }
        return {
          status: "ok",
          principal: {
            kind: "user",
            id: userId,
            workspace_id: workspaceId,
            role: "member",
            scopes: [...scopesForRole("member")],
          },
        };
      },
    },
    slackGuests: { enabled: async () => false },
    agents: {
      agentOf: async () => agentId,
      agentOfRelease: async () => agentId,
      isAdmin: async () => false,
      isInside: async () => true,
    },
    decisions: {
      record: async (entry) => {
        decisions.push(entry);
      },
    },
  });
  const deps = {
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId,
        agentId,
        identity: { id: "id", revision: 1 },
        installationId,
        botUserId: BOT,
        allowedBotUserIds: [],
        werftBotUserIds: [],
      }),
    },
    authorization,
    links: {
      resolveLinkedSubject: async (ref: { externalUserId: string }) => {
        const userId = people.get(ref.externalUserId);
        return userId === undefined
          ? { status: "unlinked" }
          : {
              status: "linked",
              userId,
              workspaceId,
              role: "member",
              linkedAccount: {
                id: `account-${ref.externalUserId}`,
                revision: 1,
              },
            };
      },
    },
    sessionLinks: {
      find: async () => null,
      closedSessions: async () =>
        options.closedWork === true ? ["closed-session"] : [],
      slackTurn: async () => null,
      setMuted: async () => false,
    },
    threadConversations: {
      setConversationMuted: async () => "same",
      stopHandedOn: async (...asked: unknown[]) => {
        stops.push(asked);
        return options.handedOn === asked[1];
      },
    },
    leaseMs: 60_000,
    buffer: {
      place: async () => ({
        rollout: "on",
        agentActive: true,
        channelState: "active",
      }),
      engagedThread: async () => false,
    },
    bindings: {
      findLiveSlackChannel: async () => live,
      resolveSlackChannel: async () => binding,
      findPendingApproval: async () => null,
      unconfirmExternalShared: async () => undefined,
    },
    settings: { getSettings: async () => null },
    audience: createSlackAudience({
      slack: { userInfo, channelSharing: async () => options.sharing },
      bindings: { recordExternalShared: async () => null },
      logger,
    }),
    botToken: async () => "bot-token",
    conversations: {
      findOrCreateConversation: async () => ({ id: "conv-1" }),
      findOrCreateThreadTopic: async () => ({ id: "topic-1" }),
    },
    stops: { stoppedBefore: async () => false },
    slack: {
      userInfo,
      channelPlace: async () => ({
        kind: "public_channel",
        sharing: options.sharing,
      }),
      setStatus: async () => undefined,
    },
    boundReplies: {
      hiddenWork: async () => null,
      engagedBefore: async () => false,
      closedWork: async () => null,
    },
    agentDetails: {
      get: async () => ({ active_release: { id: releaseId } }),
    },
    mentionTurns: {
      start: async (request: MentionTurnRequest) => {
        turns.push(request);
        return { outcome: "queued", turnId: `turn-${turns.length}` };
      },
    },
    notices: createMemorySlackNoticeSink().sink,
    logger,
    connectUrl: "https://werft.example/connect",
    agentsUrl: "",
  };
  let row = 0;
  const claimOf = (event: Record<string, unknown>, beside = {}) =>
    ({
      id: `row-${++row}`,
      eventId: `Ev${row}`,
      appId: "A1",
      teamId: TEAM,
      agentId,
      workspaceId,
      slackAppId: "sa",
      attempts: 1,
      claimToken: "claim",
      payload: { event, ...beside },
    }) as unknown as SurfaceInboundClaim;
  return {
    agentId,
    partners,
    stops,
    turns,
    decisions,
    logged,
    receive: async (
      event: Record<string, unknown>,
      followers: Record<string, unknown>[] = [],
      beside = {},
    ) => {
      const claim = claimOf(event, beside);
      const behind: SurfaceInboundFollower[] = followers.map((follower) => ({
        id: `row-behind-${String(follower.ts)}`,
        eventId: `Ev-behind-${String(follower.ts)}`,
        conversationKey: "C1:1.0",
        payload: { event: follower },
        deleted: false,
      }));
      return (await createRoutedHandler({
        ...deps,
        inbox: {
          followers: async () => behind,
          renew: async () => ({ installationStatus: "active" }),
        },
      })(claim)) as Record<string, unknown> | undefined;
    },
  };
}

const mentionBy = (
  user: string,
  ts: string,
  text: string,
  threadTs?: string,
) => ({
  type: "app_mention",
  channel: "C1",
  ts,
  ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
  user,
  text: `<@${BOT}> ${text}`,
});

const postBy = (user: string, ts: string, text: string, threadTs?: string) => ({
  type: "message",
  channel: "C1",
  channel_type: "channel",
  ts,
  ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
  user,
  text,
});

describe("a mention that carries the posts behind it in a thread whose work closed", () => {
  const again = mentionBy(MEMBER, "3.0", "pick this up again", "1.0");
  const behind = postBy(COLLEAGUE, "3.1", "with the logs", "1.0");
  const wrote = (ts: string, id: string) => ({
    place: { teamId: TEAM, channelId: "C1", ts },
    writer: { kind: "slack_user", id },
  });

  test("says who wrote each of them", () => {
    const thread = sharedChannelHandler({
      sharing: "internal",
      closedWork: true,
    });
    return thread.receive(again, [behind]).then(() => {
      expect(thread.turns).toMatchObject([
        {
          carried: { posts: ["3.1"] },
          written: [wrote("3.0", MEMBER), wrote("3.1", COLLEAGUE)],
        },
      ]);
    });
  });

  test("goes by what each writer is as it is carried, not by an answer from before", () => {
    const thread = sharedChannelHandler({
      sharing: "internal",
      closedWork: true,
    });
    return thread
      .receive(postBy(COLLEAGUE, "2.0", "looks slow today", "1.0"))
      .then((heard) => {
        expect(heard).toMatchObject({ buffered: { slackUserId: COLLEAGUE } });
        thread.partners.add(COLLEAGUE);
        return thread.receive(again, [behind]);
      })
      .then(() => {
        expect(thread.turns).toMatchObject([
          { text: "pick this up again", written: [wrote("3.0", MEMBER)] },
        ]);
        expect(thread.turns[0]?.carried).toBeUndefined();
      });
  });
});

describe("a stop word where the thread's conversation has others doing work", () => {
  const inThread = (stop: Record<string, unknown>, handedOn = MEMBER) => {
    const thread = sharedChannelHandler({ sharing: "internal", handedOn });
    return { ...thread, done: thread.receive(stop) };
  };

  test.each([
    ["mentioned", mentionBy(MEMBER, "3.0", "stop", "1.0")],
    ["not mentioned", postBy(MEMBER, "3.0", "stop", "1.0")],
  ])(
    "%s, it stops the writer's and starts no turn, its line written with it",
    async (_name, stop) => {
      const { agentId, done, stops, turns } = inThread(stop);
      expect(await done).toBeUndefined();
      expect(turns).toEqual([]);
      expect(stops).toEqual([
        [
          { agentId, teamId: TEAM, channelId: "C1", threadTs: "1.0" },
          MEMBER,
          expect.objectContaining({
            threadTs: "1.0",
            dedupeKey: expect.stringContaining(":C1:1.0:stop:3.0"),
          }),
        ],
      ]);
    },
  );

  test("of another person's work, the mention goes on as any other", async () => {
    const { done, turns } = inThread(
      mentionBy(MEMBER, "3.0", "stop", "1.0"),
      COLLEAGUE,
    );
    await done;
    expect(turns).toMatchObject([{ text: "stop" }]);
  });

  test("words that are no stop word ask for no stop", async () => {
    const { done, stops, turns } = inThread(
      mentionBy(MEMBER, "3.0", "how is it going", "1.0"),
    );
    await done;
    expect(stops).toEqual([]);
    expect(turns).toHaveLength(1);
  });

  test("a bot's stop word stops nothing", async () => {
    const { done, stops } = inThread({
      ...postBy(MEMBER, "3.0", "stop", "1.0"),
      bot_id: "B0OTHER",
    });
    await done;
    expect(stops).toEqual([]);
  });

  test("the thread's own work is asked to stop as well", async () => {
    await expect(
      receive({
        rollout: "on",
        linked: true,
        taken: false,
        work: "open",
        text: "stop",
        handedOn: true,
      }),
    ).rejects.toThrow(WENT_ON);
  });
});

describe("a channel shared with another organization (Slack Connect): unheard unless the agent is called", () => {
  test("a member's mention is answered by a turn, a partner's is refused as external_user, and an unmentioned post is not heard", async () => {
    const shared = sharedChannelHandler({ sharing: "external" });

    await shared.receive(mentionBy(MEMBER, "5.0", "can you check the deploy"));
    expect(
      shared.turns.map((turn) => ({
        ts: turn.message.ts,
        text: turn.text,
        carried: turn.carried,
      })),
    ).toEqual([
      { ts: "5.0", text: "can you check the deploy", carried: undefined },
    ]);
    expect(shared.decisions.map((entry) => entry.decision)).toEqual([
      expect.objectContaining({ outcome: "allow" }),
    ]);

    await shared.receive(mentionBy(PARTNER, "6.0", "can you check ours"));
    expect(shared.turns).toHaveLength(1);
    expect(shared.decisions.map((entry) => entry.decision)).toEqual([
      expect.objectContaining({ outcome: "allow" }),
      expect.objectContaining({
        outcome: "deny",
        reason_code: "external_user",
      }),
    ]);

    const unmentioned = await shared.receive(
      postBy(MEMBER, "7.0", "the deploy looks slow today"),
    );
    expect(unmentioned).toBeUndefined();
    expect(shared.turns).toHaveLength(1);
    expect(
      shared.logged
        .filter(
          (line) => line.message === "Slack message not held for the judgment",
        )
        .map((line) => line.fields.reason),
    ).toEqual(["external_shared_channel"]);

    // The same post where no other organization shares the channel is heard.
    const internal = sharedChannelHandler({ sharing: "internal" });
    expect(
      await internal.receive(
        postBy(MEMBER, "7.0", "the deploy looks slow today"),
      ),
    ).toMatchObject({
      ts: "7.0",
      buffered: { body: "the deploy looks slow today", slackUserId: MEMBER },
    });
  });

  test("in a thread whose work closed, a member's mention is answered alone: no post behind it is carried, and a mention behind it is its own turn", async () => {
    const shared = sharedChannelHandler({
      sharing: "external",
      closedWork: true,
    });

    await shared.receive(
      mentionBy(MEMBER, "3.0", "pick this up again", "1.0"),
      [
        mentionBy(COLLEAGUE, "3.1", "and the logs too", "1.0"),
        postBy(COLLEAGUE, "3.2", "fine by me", "1.0"),
      ],
    );
    await shared.receive(
      mentionBy(COLLEAGUE, "3.1", "and the logs too", "1.0"),
    );

    expect(
      shared.turns.map((turn) => ({
        ts: turn.message.ts,
        text: turn.text,
        carried: turn.carried,
      })),
    ).toEqual([
      { ts: "3.0", text: "pick this up again", carried: undefined },
      { ts: "3.1", text: "and the logs too", carried: undefined },
    ]);
  });
});

describe("what a mention's turn is started with", () => {
  test("the search pass its event was kept with, and none when it had none", async () => {
    const { receive, turns } = sharedChannelHandler({ sharing: "internal" });
    const searchPass = crypto.randomUUID();
    await receive(mentionBy(MEMBER, "5.0", "who knows of it"), [], {
      search_pass: searchPass,
    });
    await receive(mentionBy(MEMBER, "6.0", "who knows of it"));
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ searchPass });
    expect(turns[1]).not.toHaveProperty("searchPass");
  });

  test.each([
    ["short", "the logs too", ["3.1"]],
    ["past the characters of a turn", "a".repeat(9_000), undefined],
    ["past the bytes of a message", "가".repeat(6_000), undefined],
  ])(
    "the mention behind it, unless the two are together too long: %s",
    async (_name, text, carried) => {
      const { receive, turns } = sharedChannelHandler({
        sharing: "internal",
        closedWork: true,
      });
      await receive(mentionBy(MEMBER, "3.0", text, "1.0"), [
        mentionBy(COLLEAGUE, "3.1", text, "1.0"),
      ]);
      expect(turns.map((turn) => turn.carried?.posts)).toEqual([carried]);
    },
  );
});
