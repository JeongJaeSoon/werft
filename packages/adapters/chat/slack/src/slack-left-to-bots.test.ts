import { describe, expect, test } from "bun:test";
import {
  createThreadSessionRouter,
  type SessionLinkRecord,
  type SurfaceInboundClaim,
  type TaskReplyRoute,
} from "@werft-ai/platform";
import type { SlackThreadMessage } from "./slack-config-api.ts";
import { heldSlackText } from "./slack-entities.ts";
import { SlackInboundDeferred } from "./slack-inbox.ts";
import { slackQuestionBefore } from "./slack-post-facts.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";
import { createMemorySlackNoticeSink } from "./testing/slack-fakes.ts";

/** The agent; U0NEXT is another agent, U0APP an app's bot, U0GONE a deleted one's. */
const BOT = "U0BOT";
const OTHERS = "<@U0NEXT> and on Friday?";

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

type Scene = {
  /** The replies behind this one in its thread, by U2, U3 and so on. */
  behind?: string[];
  /** Where the store sends each reply, by its ts; the work, unless said. */
  routes?: Record<string, TaskReplyRoute>;
  /** Who may not ask; the rest may. */
  mayNotAsk?: string[];
  /** Whose Slack account is deactivated. */
  deactivated?: string[];
  rollout?: "off" | "shadow" | "on";
  dm?: true;
  /** The thread's session is still being opened by another message. */
  opening?: true;
  /** The thread's work was bound to it by this very reply. */
  bound?: true;
  thread?: SlackThreadMessage[] | "refused";
};

/** What the work's session is sent for a person's unmentioned reply (ts 2.0). */
async function reply(text: string, scene: Scene = {}) {
  const sent: string[] = [];
  const held: Record<string, unknown>[] = [];
  const memory = createMemorySlackNoticeSink();
  const found = {
    ...link,
    ...(scene.opening && { sessionId: null }),
    ...(scene.bound && { openedByTs: "2.0" }),
  };
  const router = createThreadSessionRouter({
    links: {
      find: async () => found,
      openedSession: async () => null,
    } as never,
    sessions: {
      appendMessage: async (
        _caller: unknown,
        _id: string,
        input: { body: { message: string } },
      ) => {
        sent.push(input.body.message);
        return {
          turn_id: "3",
          receipt_id: "receipt-1",
          receipt_status: "accepted",
        };
      },
    } as never,
    conversations: {
      findOrCreateConversation: async () => ({ id: "conv-1" }),
      findOrCreateThreadTopic: async () => ({ id: "topic-1" }),
      findOrCreateFloorTopic: async () => "floor-1",
    } as never,
  });
  const event = {
    type: "message",
    channel: "C1",
    channel_type: scene.dm === true ? "im" : "channel",
    ts: "2.0",
    thread_ts: "1.0",
    user: "U1",
    text,
  };
  const binding = {
    id: "bind",
    status: "ready",
    mode: "on",
    listen: "free",
    approvedAt: null,
    channelKind: "public_channel",
    ceiling: null,
  };
  const handler = createSlackSessionHandler({
    threadSessions:
      scene.opening === true
        ? { ...router, openingHold: async () => "held" }
        : router,
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "ws",
        agentId: "agent",
        identity: { id: "id", revision: 1 },
        installationId: "inst",
        botUserId: BOT,
        allowedBotUserIds: [],
        werftBotUserIds: [BOT, "U0NEXT"],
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
      resolveLinkedSubject: async ({
        externalUserId,
      }: {
        externalUserId: string;
      }) =>
        scene.mayNotAsk?.includes(externalUserId)
          ? { status: "unlinked" }
          : {
              status: "linked",
              userId: `user-${externalUserId}`,
              workspaceId: "ws",
              linkedAccount: { id: "la-1" },
            },
    },
    sessionLinks: {
      find: async () => found,
      closedSessions: async () => [],
      slackTurn: async () => null,
      setMuted: async () => false,
      closeUnlessPrivate: async () => false,
    },
    inbox: {
      followers: async () =>
        (scene.behind ?? []).map((behind, at) => ({
          id: `row-${at + 3}`,
          eventId: `Ev-${at + 3}`,
          conversationKey: "C1:1.0",
          deleted: false,
          payload: {
            event: {
              ...event,
              ts: `${at + 3}.0`,
              user: `U${at + 2}`,
              text: behind,
            },
          },
        })),
      renew: async () => ({ installationStatus: "active" }),
    },
    leaseMs: 60_000,
    buffer: {
      place: async () => ({
        rollout: scene.rollout ?? "on",
        agentActive: true,
        channelState: "active",
      }),
      engagedThread: async () => false,
    },
    bindings: {
      ensureDmBinding: async () => ({ ...binding, channelKind: "dm" }),
      findLiveSlackChannel: async () => binding,
      resolveSlackChannel: async () => binding,
      findPendingApproval: async () => null,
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
      userInfo: async (_token: string, id: string) => {
        return {
          id,
          team_id: "T1",
          is_bot: ["U0NEXT", "U0APP", "U0GONE"].includes(id),
          deleted: id === "U0GONE" || scene.deactivated?.includes(id) === true,
        };
      },
      threadReplies: async () => {
        if (scene.thread === "refused") throw new Error("refused");
        // The agent's posts go out under its name, so Slack gives them no user.
        const messages = (scene.thread ?? []).map(({ user, ...post }) =>
          user === BOT ? { ...post, botId: "B0BOT" } : { ...post, user },
        );
        return { messages, nextCursor: null };
      },
      permalink: async () => "https://slack.example/p",
    },
    boundReplies: {
      repliedQuestion: () => Promise.resolve(null),
      stoppedWork: async () => null,
      waitsForPerson: async () => false,
      hiddenWork: async () => null,
      hiddenByAdmin: async () => null,
      heldSince: async () => null,
      holdFrom: async () => undefined,
      deletedPosts: async () => [],
      ownPosts: async (_place: unknown, tss: string[]) =>
        scene.thread === "refused"
          ? []
          : (scene.thread ?? [])
              .filter(({ ts, user }) => user === BOT && tss.includes(ts))
              .map(({ ts }) => ts),
      heldForWork: async () => true,
      answeredUnasked: async () => false,
      takenByTurn: async () => false,
      engagedBefore: async () => false,
      heldWorkSession: async () => ({
        sessionId: "sess",
        spokeUnanswered: false,
      }),
      taskReply: async (post: { ts: string; body: string }) => {
        held.push(post);
        return scene.routes?.[post.ts] ?? "session";
      },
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
    receivedAt: new Date(),
    payload: { event },
  } as unknown as SurfaceInboundClaim);
  return { sent, held };
}

describe("replies taken together as one turn, one of them calling another agent alone", () => {
  test("a plain reply alone is the work's", async () => {
    expect((await reply("go on")).sent).toEqual(["go on"]);
  });

  test.each([
    ["first", OTHERS, ["please go on", "today"], "U1", ["U2", "U3"]],
    ["in the middle", "please go on", [OTHERS, "today"], "U2", ["U1", "U3"]],
    ["last", "please go on", ["today", OTHERS], "U3", ["U1", "U2"]],
  ] as const)(
    "%s: it is context, and the others' requests are kept",
    async (_at, first, behind, theirs, requests) => {
      const { sent } = await reply(first, { behind: [...behind] });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(`Context from <@${theirs}>`);
      expect(sent[0]).not.toContain(`Request from <@${theirs}>`);
      for (const user of requests) {
        expect(sent[0]).toContain(`Request from <@${user}>`);
      }
    },
  );

  test.each([
    ["alone", OTHERS, []],
    ["with another like it", OTHERS, ["<@U0APP> deploy"]],
    ["with one kept quiet", OTHERS, ["lunch?"]],
    ["behind one kept quiet", "lunch?", [OTHERS]],
  ] as const)("%s, no request left: no turn", async (_with, first, behind) => {
    const texts = [first, ...behind];
    const routes = Object.fromEntries(
      texts.flatMap((text, at) =>
        text === "lunch?" ? [[`${at + 2}.0`, "quiet" as const]] : [],
      ),
    );
    const { sent } = await reply(first, { behind: [...behind], routes });
    expect(sent).toEqual([]);
  });

  test("beside a reply by someone who may not ask: no turn", async () => {
    const { sent } = await reply(OTHERS, {
      behind: ["please go on"],
      mayNotAsk: ["U2"],
    });
    expect(sent).toEqual([]);
  });

  test.each([
    ["first", "U1", "U2"],
    ["behind", "U2", "U1"],
  ])(
    "one by a deactivated Slack account, %s, is no request and leads no turn",
    async (_at, gone, other) => {
      const both = await reply("please go on", {
        behind: ["and today"],
        deactivated: [gone],
      });
      expect(both.sent).toHaveLength(1);
      expect(both.sent[0]).toContain(`Request from <@${other}>`);
      expect(both.sent[0]).not.toContain(`Request from <@${gone}>`);
      const none = await reply("please go on", {
        behind: ["and today"],
        deactivated: ["U1", "U2"],
      });
      expect(none.sent).toEqual([]);
    },
  );

  test("one edited while it was judged goes by its text since", async () => {
    const edited = (text: string) => ({ "3.0": { edited: text } });
    const calls = await reply("please go on", {
      behind: ["and today"],
      routes: edited(OTHERS),
    });
    expect(calls.sent[0]).toContain("Context from <@U2>");
    const asks = await reply("please go on", {
      behind: [OTHERS],
      routes: edited("and today"),
    });
    expect(asks.sent[0]).toContain("Request from <@U2>");
  });
});

describe("whom a reply calls is read the same wherever it is read", () => {
  /** A reply's text as it came, and as an edit left it. */
  const both = async (text: string) => [
    (await reply(text)).sent.length,
    (
      await reply("before", {
        routes: { "2.0": { edited: heldSlackText(text) } },
      })
    ).sent.length,
    // Behind another in one turn: a request, or none.
    /Request from <@U2>/.test(
      (await reply("go on", { behind: [text] })).sent[0] ?? "",
    )
      ? 1
      : 0,
  ];

  test.each([
    ["another agent", OTHERS, 0],
    ["another agent, typed and not mentioned", "why `&lt;@U0NEXT&gt;`?", 1],
    [
      "another agent, beside this one typed and not mentioned",
      `<@U0NEXT> is &lt;@${BOT}&gt; you?`,
      0,
    ],
    ["another agent in a quote", "&gt; <@U0NEXT> is down\ncan you look?", 1],
    ["another agent, beside a quote", "&gt; it is down\n<@U0NEXT> look", 0],
    ["a deleted bot", "<@U0GONE> look", 1],
    ["a deleted bot and another agent", "<@U0GONE> <@U0NEXT> look", 0],
  ] as const)("%s", async (_name, text, taken) => {
    expect(await both(text)).toEqual([taken, taken, taken]);
  });

  test("what was typed goes to the work as typed, an edit's too", async () => {
    const typed = "why `&lt;@U0NEXT&gt;`?";
    const read = "why `<@U0NEXT>`?";
    expect((await reply(typed)).sent).toEqual([read]);
    const edited = { edited: heldSlackText(typed) };
    expect((await reply("before", { routes: { "2.0": edited } })).sent).toEqual(
      [read],
    );
    const { sent } = await reply("go on", {
      behind: ["before"],
      routes: { "3.0": edited },
    });
    expect(sent[0]).toContain(read);
  });

  test("a typed mention is held for the judgment as no mention", async () => {
    const { held } = await reply("&lt;@U0NEXT&gt;?", {
      behind: ["&lt;@U0NEXT|next&gt; &lt;!here&gt;"],
    });
    expect(held.map((post) => post.body)).toEqual([
      "<\u2060@U0NEXT>?",
      "<\u2060@U0NEXT|next> <\u2060!here>",
    ]);
  });

  test("edited to call another agent no longer, it is the work's", async () => {
    const { sent } = await reply(OTHERS, {
      routes: { "2.0": { edited: "please go on" } },
    });
    expect(sent).toEqual(["please go on"]);
  });

  test("in a DM all is said to the agent, another agent's name in it", async () => {
    const { sent } = await reply(OTHERS, { rollout: "off", dm: true });
    expect(sent).toEqual([OTHERS]);
  });
});

test("the post that bound work to its thread, received again, starts and sends nothing", async () => {
  for (const dm of [{ dm: true }, {}] as const) {
    expect((await reply("go on", { rollout: "off", ...dm })).sent).toEqual([
      "go on",
    ]);
    const again = await reply("go on", { rollout: "off", bound: true, ...dm });
    expect(again.sent).toEqual([]);
  }
});

test("while the thread's session is opened, a reply waits, one that calls another agent alone does not", async () => {
  for (const rollout of ["off", "on"] as const) {
    const scene = { opening: true, rollout } as const;
    await expect(reply("go on", scene)).rejects.toBeInstanceOf(
      SlackInboundDeferred,
    );
    expect((await reply(OTHERS, scene)).sent).toEqual([]);
  }
});

describe("another agent alone, right after the agent's own question", () => {
  const says = (ts: string, user: string, text: string) => ({ ts, user, text });
  const root = says("1.0", "U1", "deploy it");

  test.each([
    ["its question", [root, says("1.5", BOT, "Which bot?")], 1],
    [
      "its question, whatever came after the reply",
      [root, says("1.5", BOT, "Which bot?"), says("2.5", "U3", "hm")],
      1,
    ],
    [
      "its question with the link of a task's answer",
      [says("1.5", BOT, "Which bot?\n\n<https://w.example/s/1|Open>")],
      1,
    ],
    ["its statement", [root, says("1.5", BOT, "Done.")], 0],
    [
      "its question, someone else's post in between",
      [root, says("1.5", BOT, "Which bot?"), says("1.6", "U3", "hm")],
      0,
    ],
    ["another's question", [root, says("1.5", "U3", "Which bot?")], 0],
    ["nothing", [], 0],
    ["what Slack does not tell", "refused", 0],
  ] as const)("after %s", async (_name, thread, taken) => {
    const { sent } = await reply("<@U0NEXT>", {
      rollout: "off",
      thread: thread === "refused" ? thread : [...thread],
    });
    expect(sent).toHaveLength(taken);
  });

  test("the message right before is read up to the reply, and not told past one page or its age", async () => {
    const asks: Record<string, unknown>[] = [];
    const before = (
      messages: SlackThreadMessage[],
      nextCursor: string | null = null,
      threadTs = "1.0",
    ) =>
      slackQuestionBefore(
        {
          threadReplies: async (_token, input) => {
            asks.push(input);
            return { messages, nextCursor };
          },
        },
        "bot-token",
        { channelId: "C1", threadTs, ts: "2000000.000200" },
        { botUserId: BOT, sent: async () => [] },
      );
    const question = [says("1999999.000100", BOT, "a &lt; b?")];
    expect(await before(question)).toBe("a < b?");
    expect(asks[0]).toMatchObject({
      channelId: "C1",
      threadTs: "1.0",
      oldest: "1395200.000200",
      latest: "2000000.000200",
    });
    expect(await before(question, "more")).toBeNull();
    // The thread's first message, older than what was asked for.
    expect(await before([says("1.0", BOT, "Which?")])).toBeNull();
    // A post of the channel itself has none before it in a thread.
    expect(await before(question, null, "2000000.000200")).toBeNull();
    expect(asks).toHaveLength(3);
  });
});
