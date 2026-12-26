import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type AuthorizationRequest,
  codeChannelId,
  SLACK_CHANNEL_THREAD_TS,
  type SlackBlockActionsPayload,
  type SlackEphemeralBlockActionsPayload,
} from "@werft-ai/contracts";
import type {
  CodeChannelStore,
  SessionStop,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import {
  alonePressInCodeChannel,
  createSlackCodeChannelEvents,
  createSlackCodeChannelInput,
  placeInCodeChannel,
  pressInCodeChannel,
} from "./slack-code-channel-events.ts";
import type { CodeChannelJudged } from "./slack-code-channel-gate.ts";
import { SlackInboundDeferred } from "./slack-inbox.ts";
import type { SlackNoticeRecord } from "./slack-notice-sink.ts";

const APP = { appId: "A0APP", teamId: "T0TEAM" };
const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const OPENED_AT = new Date("2026-12-26T01:00:00Z");
const opened = OPENED_AT.getTime() / 1000;

const agents = {
  resolveSlackEvent: async () =>
    ({
      status: "resolved",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: "install-1",
      botUserId: "U0BOT",
    }) as never,
};
const logger = { info() {}, warn() {} };

let told: SlackNoticeRecord[];
let passed: unknown[];
const notices = {
  record: async (notice: SlackNoticeRecord) => {
    told.push(notice);
  },
};
const next = async (claim: SurfaceInboundClaim) => {
  passed.push((claim.payload as { event: unknown }).event);
};

beforeEach(() => {
  told = [];
  passed = [];
});

const claimOf = (event: Record<string, unknown>) =>
  ({
    ...APP,
    id: randomUUID(),
    attempts: 1,
    workspaceId: WORKSPACE,
    agentId: AGENT,
    slackAppId: "app-row",
    eventId: "Ev0",
    payload: { event },
  }) as unknown as SurfaceInboundClaim;

const said = (over: Record<string, unknown> = {}) => ({
  type: "message",
  channel: "C0CODE",
  user: "U0ADA",
  ts: String(opened + 10),
  text: "and the tests?",
  ...over,
});

describe("what is said in a code channel", () => {
  const store = {
    isOpen: async (app: typeof APP, channel: string) =>
      app.appId === APP.appId && channel === "C0CODE",
  };
  const placed = (event: { type: string } & Record<string, unknown>) =>
    placeInCodeChannel(store, APP, event);

  test("is in the channel's one thread, whether Slack put it in a thread or not", async () => {
    for (const event of [
      said(),
      said({ thread_ts: "950.1" }),
      said({ type: "app_mention" }),
      { type: "agent_session_stopped", channel: "C0CODE", user: "U0ADA" },
    ]) {
      expect(await placed(event)).toEqual({
        ...event,
        thread_ts: SLACK_CHANNEL_THREAD_TS,
      });
    }
  });

  test("anything else is as Slack sent it", async () => {
    for (const event of [
      said({ channel: "C0OTHER" }),
      said({ channel: "D0DIRECT" }),
      { type: "member_joined_channel", channel: "C0CODE", user: "U0ADA" },
      { type: "app_home_opened", user: "U0ADA" },
    ]) {
      expect(await placed(event)).toBe(event);
    }
  });

  test("a press on a post there is one in that thread; elsewhere, or with no code channels, as it was", async () => {
    const payload = (id: string) =>
      ({
        team: { id: APP.teamId },
        channel: { id },
        message: { ts: "960.1" },
      }) as unknown as SlackBlockActionsPayload;
    const deps = { codeChannels: store };
    const there = await pressInCodeChannel(deps, APP, payload("C0CODE"));
    expect(there.message.thread_ts).toBe(SLACK_CHANNEL_THREAD_TS);
    const elsewhere = payload("C0OTHER");
    expect(await pressInCodeChannel(deps, APP, elsewhere)).toBe(elsewhere);
    const off = payload("C0CODE");
    expect(await pressInCodeChannel({}, APP, off)).toBe(off);
  });

  test("so is a press on what one person alone sees there", async () => {
    const payload = (id: string) =>
      ({
        team: { id: APP.teamId },
        channel: { id },
        container: { message_ts: "960.1" },
      }) as unknown as SlackEphemeralBlockActionsPayload;
    const deps = { codeChannels: store };
    const there = await alonePressInCodeChannel(deps, APP, payload("C0CODE"));
    expect(there.container).toMatchObject({
      message_ts: "960.1",
      thread_ts: SLACK_CHANNEL_THREAD_TS,
    });
    const elsewhere = payload("C0OTHER");
    expect(await alonePressInCodeChannel(deps, APP, elsewhere)).toBe(elsewhere);
  });
});

describe("the thread work left", () => {
  let may: CodeChannelJudged;
  const handle = createSlackCodeChannelInput({
    codeChannels: {
      isOpen: async (_app, channel) => channel === "C0CODE",
      movedLink: async (_app, channel, threadTs) =>
        channel === "C0ORIGIN" && threadTs === "900.1" ? "link-2" : null,
    },
    gate: { ofLink: async () => may },
    agents,
    notices,
    logger,
    next,
  });
  const inThread = (over: Record<string, unknown> = {}) =>
    said({
      type: "app_mention",
      channel: "C0ORIGIN",
      thread_ts: "900.1",
      text: "<@U0BOT> how far?",
      ...over,
    });

  test("still reaches the work while everyone in the code channel is in both", async () => {
    may = "yes";
    const event = inThread();
    await handle(claimOf(event));
    expect(passed).toEqual([event]);
    expect(told).toEqual([]);
  });

  test("[보안] gives the work nothing otherwise, and tells whoever called it why", async () => {
    for (may of ["no", "unknown"] as const) {
      told = [];
      await handle(claimOf(inThread()));
      expect(told).toMatchObject([
        {
          slackUserId: "U0ADA",
          channelId: "C0ORIGIN",
          threadTs: "900.1",
          notice: { message: "codeChannelInputHeld" },
        },
      ]);
    }
    expect(passed).toEqual([]);
  });

  test("people talking to each other there are told nothing", async () => {
    may = "no";
    await handle(claimOf(inThread({ type: "message", text: "thanks!" })));
    await handle(claimOf(inThread({ bot_id: "B1" })));
    expect([passed, told]).toEqual([[], []]);
  });

  test("any other thread is not asked about", async () => {
    may = "no";
    const other = inThread({ thread_ts: "901.1" });
    const top = inThread({ thread_ts: undefined });
    const unsaid = { type: "reaction_added", user: "U0ADA" };
    for (const event of [other, top, unsaid]) await handle(claimOf(event));
    expect(passed).toEqual([other, top, unsaid]);
  });
});

describe("ahead of the other handlers", () => {
  let at: Awaited<ReturnType<CodeChannelStore["channelOf"]>>;
  let back: boolean;
  let allowed: Set<string>;
  let asking = "";
  let surfaces: AuthorizationRequest["subject"]["surface"][];
  let stops: { by: string; session: string }[];
  let archives: Record<string, unknown>[];
  let unread: boolean;
  let heard: (Date | undefined)[];
  let stopped: Awaited<ReturnType<SessionStop["stop"]>>;

  beforeEach(() => {
    at = { openedAt: OPENED_AT, open: true, hidden: false };
    back = true;
    allowed = new Set(["U0ADA", "U0ASKER"]);
    stops = [];
    surfaces = [];
    archives = [];
    unread = false;
    heard = [];
    stopped = {
      outcome: "stopped",
      interrupted: true,
      cancelled: 0,
      closed: false,
    };
  });

  const handle = createSlackCodeChannelEvents({
    codeChannels: {
      channelOf: async () => at,
      returnToThread: async (_app, channel, heardAt) => {
        heard.push(heardAt);
        return back && channel === "C0CODE"
          ? {
              id: codeChannelId(randomUUID()),
              sessionId: "session-1",
            }
          : null;
      },
    },
    agents,
    links: {
      resolveLinkedSubject: async ({ externalUserId }) => {
        asking = externalUserId;
        return {
          status: "linked",
          userId: externalUserId,
          workspaceId: WORKSPACE,
          linkedAccount: { id: "link-1", revision: 1 },
        } as never;
      },
    },
    bindings: {
      resolveSlackChannel: async (_installation: string, channel: string) =>
        ({
          id: "binding-1",
          agentId: AGENT,
          mode: "on",
          channelKind: "public_channel",
          channelId: channel,
          ceiling: { actions: ["session.submit"], disclosure: "summary" },
        }) as never,
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    authorization: {
      authorize: async ({ subject }: AuthorizationRequest) => {
        surfaces.push(subject.surface);
        return allowed.has(asking)
          ? { outcome: "allow", reason_code: "allowed" }
          : { outcome: "deny", reason_code: "surface_ceiling" };
      },
    } as never,
    stops: {
      stop: async (caller, session) => {
        stops.push({ by: String(caller.actor?.userId), session });
        return stopped;
      },
      stopArchived: async (workspace, session, input) => {
        archives.push({ workspace, session, ...input });
        return "stopped";
      },
    },
    notices,
    slack: {
      userInfo: async (_token, id) => {
        if (unread) throw new Error("user_not_found");
        return { id, isBot: false, teamId: APP.teamId } as never;
      },
    },
    botToken: async () => "token",
    connectUrl: "https://werft.example/connect",
    logger,
    next,
  });

  test("nothing Slack does as it opens the channel is heard, nor anything said of it", async () => {
    // The agent brought in, and the thread's own words copied over.
    await handle(
      claimOf({
        type: "member_joined_channel",
        channel: "C0CODE",
        user: "U0BOT",
      }),
    );
    await handle(
      claimOf(
        said({
          type: "app_mention",
          ts: String(opened - 1),
          text: "Context from #dev: <@U0BOT> fix it",
        }),
      ),
    );
    expect([passed, told]).toEqual([[], []]);
  });

  test("an event that comes before the store has the channel waits for it", async () => {
    at = "opening";
    expect(handle(claimOf(said()))).rejects.toBeInstanceOf(
      SlackInboundDeferred,
    );
    expect([passed, told]).toEqual([[], []]);
  });

  test("what people say there, and who joins, goes on", async () => {
    const joined = {
      type: "member_joined_channel",
      channel: "C0CODE",
      user: "U0NEW",
    };
    const event = said();
    await handle(claimOf(event));
    await handle(claimOf(joined));
    expect(passed).toEqual([event, joined]);
  });

  test("a new name for the channel stops nothing and says nothing", async () => {
    const renamed = {
      type: "channel_rename",
      channel: { id: "C0CODE", name: "billing-retry" },
    };
    await handle(claimOf(renamed));
    expect([passed, stops, told]).toEqual([[renamed], [], []]);
  });

  test("a code channel a person made is no concern of these", async () => {
    at = null;
    const event = said({ channel: "C0THEIRS" });
    await handle(claimOf(event));
    expect(passed).toEqual([event]);
  });

  test("once the work is over, so is whoever asks for more by an emoji there", async () => {
    const emoji = (reaction: string, user = "U0ADA") => ({
      type: "reaction_added",
      user,
      reaction,
      item: { type: "message", channel: "C0CODE", ts: "960.1" },
    });
    const ask = emoji("robot_face");
    await handle(claimOf(ask));
    expect(passed).toEqual([ask]);
    at = { openedAt: OPENED_AT, open: false, hidden: false };
    // One that asks for no work goes on as before.
    await handle(claimOf(emoji("bell")));
    expect(passed).toHaveLength(2);
    await handle(claimOf(ask));
    await handle(claimOf(emoji("mag", "U0BOT")));
    expect(passed).toHaveLength(2);
    expect(told).toHaveLength(1);
    expect(told).toMatchObject([
      {
        slackUserId: "U0ADA",
        channelId: "C0CODE",
        notice: { message: "codeChannelOver" },
      },
    ]);
  });

  test("of work an admin hid, over or not, whoever asks there is heard by what says so", async () => {
    const asks = [
      said({ text: "<@U0BOT> one more" }),
      {
        type: "reaction_added",
        user: "U0ADA",
        reaction: "robot_face",
        item: { type: "message", channel: "C0CODE", ts: "960.1" },
      },
    ];
    at = { openedAt: OPENED_AT, open: false, hidden: true };
    for (const event of asks) await handle(claimOf(event));
    expect([passed, told]).toEqual([asks, []]);
  });

  test("once the work is over, a writer is told so and nothing is started", async () => {
    at = { openedAt: OPENED_AT, open: false, hidden: false };
    await handle(claimOf(said({ text: "<@U0BOT> one more" })));
    await handle(claimOf(said({ user: "U0OTHERBOT", bot_id: "B1" })));
    await handle(claimOf(said({ user: "U0BOT" })));
    expect(passed).toEqual([]);
    expect(told).toHaveLength(1);
    expect(told).toMatchObject([
      { slackUserId: "U0ADA", notice: { message: "codeChannelOver" } },
    ]);
  });

  test.each([
    "channel_archive",
    "group_archive",
    "channel_deleted",
    "group_deleted",
  ])("%s stops the work, as whoever did it", async (type) => {
    await handle(claimOf({ type, channel: "C0CODE", user: "U0ADA" }));
    expect(stops).toEqual([{ by: "U0ADA", session: "session-1" }]);
    expect(archives).toEqual([]);
    expect(passed).toHaveLength(1);
    // Judged as an event of the channel Slack named.
    expect(surfaces).toMatchObject([{ kind: "slack", channel_id: "C0CODE" }]);
  });

  const archive = (user?: string) => ({
    type: "channel_archive",
    channel: "C0CODE",
    ...(user === undefined ? {} : { user }),
  });
  const archivedBy = (user: string | null) => ({
    workspace: WORKSPACE,
    session: "session-1",
    idempotencyKey: "slack-stop:archive:Ev0:unasked",
    archivedBySlackUserId: user,
  });

  test("by someone who may not stop it, it is stopped for the archive and as no one", async () => {
    allowed = new Set(["U0ASKER"]);
    await handle(claimOf(archive("U0ADA")));
    expect([stops, archives]).toEqual([[], [archivedBy("U0ADA")]]);
    expect(told).toEqual([]);
  });

  test("so it is when Slack names no one, or does not say who they are", async () => {
    await handle(claimOf(archive()));
    unread = true;
    await handle(claimOf(archive("U0ADA")));
    expect([stops, archives]).toEqual([
      [],
      [archivedBy(null), archivedBy("U0ADA")],
    ]);
  });

  test.each(["not_permitted", "restricted"] as const)(
    "so it is when their own stop is %s",
    async (outcome) => {
      stopped = { outcome };
      await handle(claimOf(archive("U0ADA")));
      expect(stops).toHaveLength(1);
      expect(archives).toEqual([archivedBy("U0ADA")]);
    },
  );

  test("work that had nothing running, or was over, is not stopped again", async () => {
    for (const outcome of ["nothing_running", "closed"] as const) {
      stopped = { outcome };
      await handle(claimOf(archive("U0ADA")));
    }
    expect(archives).toEqual([]);
  });

  test("a retry says when Werft was told, so work taken back before is stopped yet", async () => {
    const receivedAt = new Date("2026-12-26T02:00:00Z");
    await handle({ ...claimOf(archive("U0ADA")), receivedAt });
    expect(heard).toEqual([receivedAt]);
  });

  test("Werft's own archive, of work that is over, stops nothing", async () => {
    back = false;
    await handle(
      claimOf({ type: "channel_archive", channel: "C0CODE", user: "U0BOT" }),
    );
    expect(stops).toEqual([]);
    expect(passed).toHaveLength(1);
  });
});
