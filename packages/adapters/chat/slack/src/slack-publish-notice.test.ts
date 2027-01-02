import { describe, expect, test } from "bun:test";
import type { SlackUserKind } from "@werft-ai/contracts";
import {
  type PublishDmTarget,
  type PublishNoticeHold,
  type PublishNoticeStore,
  type PublishNoticeTarget,
  publishNoticeKey,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import {
  type ChannelGuests,
  createSlackChannelGuests,
  type SlackGuestQuestion,
} from "./slack-channel-guests.ts";
import { SlackApiError } from "./slack-config-api.ts";
import {
  createSlackPublishDm,
  createSlackPublishNotice,
  publishDmEntry,
  publishNoticeBody,
  publishNoticeEntry,
} from "./slack-publish-notice.ts";

const target = (
  agent: string,
  more: Partial<PublishNoticeTarget> = {},
): PublishNoticeTarget => ({
  workspaceId: "ws-1",
  agentId: agent,
  agentName: `Agent ${agent}`,
  agentSummary: "Triages issues",
  emoji: false,
  publisherName: "Ada",
  teamId: "team-1",
  teamName: "Platform",
  channelId: "C0TEAM000",
  appId: `app-${agent}`,
  installationId: `install-${agent}`,
  slackTeamId: "T1",
  locale: "en",
  ...more,
});

type Channel = "public" | "private";

// The Slack side of one channel: who may see it, and whether the bot is in it.
function harness(
  options: {
    owed?: PublishNoticeTarget[];
    channel?: Channel;
    inChannel?: boolean;
    guests?: ChannelGuests;
    /** The error Slack answers a join with. */
    joinError?: string;
    /** Leave the wait of an agent that waited to the notice's own default. */
    defaultWait?: boolean;
    /** A channel introduction took the notice before the send. */
    carried?: boolean;
    /** The judgment itself, in place of a fixed answer. */
    guestsFn?: (question: SlackGuestQuestion) => Promise<ChannelGuests>;
    token?: string | null;
    slackDown?: boolean;
  } = {},
) {
  const owed = options.owed ?? [target("agent-1")];
  const state = {
    channel: options.channel ?? "public",
    inChannel: options.inChannel ?? false,
    /** A person removed the app from the channel, and no invite came since. */
    removed: false,
    guests: options.guests ?? "absent",
    token: options.token === undefined ? "xoxb-test" : options.token,
    slackDown: options.slackDown ?? false,
    now: 1_000_000,
  };
  const calls: string[] = [];
  const warns: string[] = [];
  const holds: [string, string, PublishNoticeHold | null][] = [];
  const rows: SurfaceOutboxEntry[] = [];
  const dues: [number, string | null][] = [];
  const store: PublishNoticeStore = {
    async due(limit, after) {
      dues.push([limit, after]);
      return owed
        .filter(
          (each) =>
            !rows.some((row) => row.agentId === each.agentId.toLowerCase()) &&
            (after === null || each.agentId > after),
        )
        .slice(0, limit);
    },
    async hold(appId, channelId, hold) {
      holds.push([appId, channelId, hold]);
    },
    async enqueueAtomic(entry) {
      calls.push("enqueue");
      if (options.carried === true) return "carried";
      const taken = rows.some((row) => row.dedupeKey === entry.dedupeKey);
      if (!taken) rows.push(entry);
      return taken ? "duplicate" : "enqueued";
    },
  };
  const retryAt = new Map<string, number>();
  const notice = createSlackPublishNotice({
    store,
    slack: {
      async channelMembership(_token, channelId) {
        calls.push(`info ${channelId}`);
        if (state.slackDown) {
          throw new SlackApiError("conversations.info", "timeout", false);
        }
        // Slack does not show a private channel the bot is not in.
        if (state.channel === "private" && !state.inChannel) {
          throw new SlackApiError(
            "conversations.info",
            "channel_not_found",
            true,
          );
        }
        return {
          kind:
            state.channel === "private" ? "private_channel" : "public_channel",
          isMember: state.inChannel,
          isArchived: false,
        };
      },
      async joinChannel(_token, channelId) {
        calls.push(`join ${channelId}`);
        if (options.joinError !== undefined) {
          throw new SlackApiError(
            "conversations.join",
            options.joinError,
            true,
          );
        }
        state.inChannel = true;
      },
    },
    bindings: {
      async botRemovedFrom(installationId, channelId) {
        return (
          state.removed &&
          installationId === owed[0]?.installationId &&
          channelId === owed[0]?.channelId
        );
      },
    },
    async botToken() {
      return state.token;
    },
    async guests(question) {
      calls.push("guests");
      return options.guestsFn ? options.guestsFn(question) : state.guests;
    },
    logger: {
      info() {},
      warn(message) {
        warns.push(message);
      },
    },
    retryAt,
    now: () => state.now,
    ...(options.defaultWait ? {} : { retryAfterMs: 60_000 }),
  });
  return { state, calls, warns, holds, rows, dues, retryAt, notice };
}

const sweep = (h: ReturnType<typeof harness>, after: string | null = null) =>
  h.notice.sweep({ limit: 10, after });

describe("the publish notice goes to the team's channel", () => {
  test("a public channel the app is not in is joined first, then told once, at the top of the channel under the agent's key", async () => {
    const h = harness();
    expect(await sweep(h)).toMatchObject({ sent: 1, waiting: 0 });
    expect(h.calls).toEqual([
      "info C0TEAM000",
      "join C0TEAM000",
      "guests",
      "enqueue",
    ]);
    const [row] = h.rows;
    expect(row).toMatchObject({
      workspaceId: "ws-1",
      agentId: "agent-1",
      appId: "app-agent-1",
      installationId: "install-agent-1",
      kind: "publish_notice",
      channelId: "C0TEAM000",
      threadTs: "",
      sessionId: null,
      sessionLinkId: null,
      surfaceUserId: null,
      dedupeKey: "publish-notice:agent-1",
    });
    // A second pass finds nothing owed and sends nothing more.
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 0 });
    expect(h.rows).toHaveLength(1);
  });

  test("a notice a channel introduction took first is not counted as sent", async () => {
    const h = harness({ inChannel: true, carried: true });
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
    expect(h.rows).toEqual([]);
  });

  test("an app already in a public channel does not join it", async () => {
    const h = harness({ inChannel: true });
    await sweep(h);
    expect(h.calls).toEqual(["info C0TEAM000", "guests", "enqueue"]);
  });

  test("a channel with a guest or someone of another organization in it, or one that cannot be told yet, hears nothing", async () => {
    for (const guests of ["present", "unknown"] as const) {
      const h = harness({ inChannel: true, guests });
      expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
      expect(h.rows).toEqual([]);
      expect(h.calls).not.toContain("enqueue");
    }
  });

  test.each([
    [
      "a shared (Slack Connect) channel, with someone of another organization",
      "external",
      false,
    ],
    ["a channel with a guest", "guest", false],
    ["a channel of the team's own members", "member", true],
  ] as const)(
    "%s, by the real judgment of who is in it: the card goes only to the last",
    async (_name, other, told) => {
      const kinds = new Map<string, SlackUserKind>([
        ["U0MEMBER", "member"],
        ["U0OTHER", other],
      ]);
      const guests = createSlackChannelGuests({
        members: {
          async cached() {
            return {
              memberIds: ["U0MEMBER", "U0OTHER"],
              checkedAt: new Date(1_000_000),
              fetchedAt: new Date(1_000_000),
              voidedAt: null,
            };
          },
        },
        fillMembers: () => Promise.resolve(),
        people: {
          async kindsOf() {
            return {
              readAt: new Date(1_000_000),
              checkedAt: new Date(1_000_000),
              kinds,
            };
          },
          async rememberRead() {
            return "kept";
          },
          async applyChange() {},
        },
        slack: {} as never,
        async botToken() {
          return "token";
        },
        logger: { warn() {} },
        now: () => 1_000_000,
      });
      const h = harness({
        inChannel: true,
        guestsFn: (question) => guests.guests(question),
      });
      expect(await sweep(h)).toMatchObject(
        told ? { sent: 1, waiting: 0 } : { sent: 0, waiting: 1 },
      );
      expect(h.rows).toHaveLength(told ? 1 : 0);
    },
  );

  test("a channel the guests left is told at the next ask, not before", async () => {
    const h = harness({ inChannel: true, guests: "present" });
    await sweep(h);
    h.state.guests = "absent";
    // Within the wait nothing is asked, so nothing is sent.
    h.state.now += 30_000;
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 0 });
    expect(h.rows).toEqual([]);
    h.state.now += 31_000;
    expect(await sweep(h)).toMatchObject({ sent: 1 });
    expect(h.rows).toHaveLength(1);
    // Told for good: no wait is kept for it.
    expect(h.retryAt.has("agent-1")).toBe(false);
  });

  test("a private channel the app is not in is not told: the invite is marked as needed, and once invited it is told once and the mark goes", async () => {
    const h = harness({ channel: "private" });
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
    expect(h.calls).toEqual(["info C0TEAM000"]);
    expect(h.holds).toEqual([["app-agent-1", "C0TEAM000", "invite_needed"]]);
    expect(h.rows).toEqual([]);

    // Someone runs /invite; the next ask finds the app in the channel.
    h.state.inChannel = true;
    h.state.now += 61_000;
    expect(await sweep(h)).toMatchObject({ sent: 1, waiting: 0 });
    expect(h.rows).toHaveLength(1);
    expect(h.holds.at(-1)).toEqual(["app-agent-1", "C0TEAM000", null]);
    // Asked again, nothing more goes out.
    h.state.now += 61_000;
    await sweep(h);
    expect(h.rows).toHaveLength(1);
  });

  test("a private channel with a guest: once the app is invited the mark goes, though the notice still waits for the guest", async () => {
    const h = harness({ channel: "private", guests: "present" });
    await sweep(h);
    expect(h.holds).toEqual([["app-agent-1", "C0TEAM000", "invite_needed"]]);
    h.state.inChannel = true;
    h.state.now += 61_000;
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
    expect(h.holds.at(-1)).toEqual(["app-agent-1", "C0TEAM000", null]);
    expect(h.rows).toEqual([]);
  });

  test("a public channel a person removed the app from is not joined again: it waits for an invite, marked, and an invite brings it back", async () => {
    const h = harness({ guests: "present" });
    await sweep(h);
    expect(h.calls.filter((call) => call.startsWith("join"))).toHaveLength(1);
    // Someone removes the app; the guest keeps the notice waiting.
    h.state.inChannel = false;
    h.state.removed = true;
    for (let pass = 0; pass < 3; pass += 1) {
      h.state.now += 61_000;
      expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
    }
    expect(h.calls.filter((call) => call.startsWith("join"))).toHaveLength(1);
    expect(h.state.inChannel).toBe(false);
    expect(h.holds.at(-1)).toEqual([
      "app-agent-1",
      "C0TEAM000",
      "invite_needed",
    ]);
    // A person invites it back and the guest leaves: it is told.
    h.state.inChannel = true;
    h.state.removed = false;
    h.state.guests = "absent";
    h.state.now += 61_000;
    expect(await sweep(h)).toMatchObject({ sent: 1 });
    expect(h.calls.filter((call) => call.startsWith("join"))).toHaveLength(1);
    expect(h.holds.at(-1)).toEqual(["app-agent-1", "C0TEAM000", null]);
  });

  test("an agent that waited is not asked of Slack again until the wait is over", async () => {
    const h = harness({ channel: "private" });
    await sweep(h);
    const asked = h.calls.length;
    h.state.now += 59_000;
    await sweep(h);
    expect(h.calls).toHaveLength(asked);
    // Exactly the wait: the agent is asked again at that moment.
    h.state.now += 1_000;
    await sweep(h);
    expect(h.calls.length).toBeGreaterThan(asked);
  });

  test("Slack not answering, or no bot token, tells nothing and marks nothing", async () => {
    const down = harness({ slackDown: true });
    expect(await sweep(down)).toMatchObject({ sent: 0, waiting: 1 });
    expect(down.holds).toEqual([]);
    expect(down.rows).toEqual([]);
    // An unanswered Slack is waited out, not a failure of the agent's pass.
    expect(down.warns).toEqual([]);

    const noToken = harness({ token: null });
    expect(await sweep(noToken)).toMatchObject({ sent: 0, waiting: 1 });
    expect(noToken.calls).toEqual([]);
  });

  test("a join Slack refuses is logged, marks nothing and tells nothing", async () => {
    const h = harness({ joinError: "not_in_channel" });
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 1 });
    expect(h.warns).toEqual(["Publish notice channel not joined"]);
    expect(h.holds).toEqual([]);
    expect(h.rows).toEqual([]);
  });

  test("by default an agent that waited is asked again after a minute, not before", async () => {
    const h = harness({
      inChannel: true,
      guests: "present",
      defaultWait: true,
    });
    await sweep(h);
    h.state.guests = "absent";
    h.state.now += 59_000;
    expect(await sweep(h)).toMatchObject({ sent: 0, waiting: 0 });
    h.state.now += 2_000;
    expect(await sweep(h)).toMatchObject({ sent: 1 });
  });

  test("an agent that fails does not hold back the next one", async () => {
    const h = harness({
      owed: [target("agent-1"), target("agent-2", { channelId: "C0TEAM000" })],
      inChannel: true,
    });
    let first = true;
    const original = h.state;
    const failing = createSlackPublishNotice({
      store: {
        async due() {
          return [target("agent-1"), target("agent-2")];
        },
        async hold() {},
        async enqueueAtomic(entry) {
          h.rows.push(entry);
          return "enqueued";
        },
      },
      slack: {
        async channelMembership() {
          return { kind: "public_channel", isMember: true, isArchived: false };
        },
        async joinChannel() {},
      },
      bindings: {
        async botRemovedFrom() {
          return false;
        },
      },
      async botToken(_workspaceId, agentId) {
        if (first && agentId === "agent-1") {
          first = false;
          throw new Error("store down");
        }
        return "xoxb-test";
      },
      async guests() {
        return original.guests;
      },
      logger: { info() {}, warn() {} },
      retryAt: new Map(),
    });
    expect(await failing.sweep({ limit: 10, after: null })).toMatchObject({
      sent: 1,
      waiting: 1,
    });
    expect(h.rows.map((row) => row.agentId)).toEqual(["agent-2"]);
  });

  test("a sweep names where the next one starts: after its last agent when the page is full, none when it is not", async () => {
    const h = harness({
      owed: [target("agent-1"), target("agent-2"), target("agent-3")],
      inChannel: true,
      guests: "present",
    });
    const full = await h.notice.sweep({ limit: 2, after: null });
    expect(full.next).toBe("agent-2");
    const rest = await h.notice.sweep({ limit: 2, after: full.next });
    expect(rest.next).toBeNull();
    expect(h.dues).toEqual([
      [2, null],
      [2, "agent-2"],
    ]);
  });
});

describe("the card", () => {
  const body = (more: Partial<PublishNoticeTarget> = {}) =>
    publishNoticeBody(target("agent-1", more));
  const words = (card: ReturnType<typeof body>) => JSON.stringify(card);

  test("names who published it, the team, how to call it, the home tab and an introduction to copy, in each language", () => {
    const ko = words(body({ locale: "ko", agentName: "Ops" }));
    expect(ko).toContain("새 에이전트가 게시됐습니다: Ops");
    expect(ko).toContain("게시한 사람");
    expect(ko).toContain("Ada");
    expect(ko).toContain("담당 팀");
    expect(ko).toContain("Platform");
    expect(ko).toContain("멘션");
    expect(ko).toContain("개인 대화");
    expect(ko).toContain("처음 앱을 열면 홈 탭에 안내가 보입니다");
    expect(ko).toContain("처음 하루 동안 대화를 듣기만 하고");
    const en = words(body({ locale: "en", agentName: "Ops" }));
    expect(en).toContain("A new agent is published: Ops");
    expect(en).toContain("Published by");
    expect(en).toContain("Home tab");
    expect(en).toContain("only listens for the first day");
    const ja = words(body({ locale: "ja", agentName: "Ops" }));
    expect(ja).toContain("新しいエージェントを公開しました: Ops");
    expect(ja).toContain("公開した人");
    expect(ja).toContain("ホームタブ");
    expect(ja).toContain("最初の1日は会話を聞くだけ");
  });

  test("says a 🤖 calls it too, only where its app hears emoji", () => {
    for (const locale of ["ko", "ja", "en"] as const) {
      expect(words(body({ locale, emoji: true }))).toContain("🤖");
      expect(words(body({ locale }))).not.toContain("🤖");
    }
  });

  test("a name of the limit's length stays whole, and one past it is cut to end in an ellipsis", () => {
    const whole = words(body({ agentName: "a".repeat(100) }));
    expect(whole).toContain("a".repeat(100));
    expect(whole).not.toContain("…");
    const cut = words(body({ agentName: "a".repeat(101) }));
    expect(cut).toContain(`${"a".repeat(99)}…`);
    expect(cut).not.toContain("a".repeat(100));
  });

  test("a description of the limit's length stays whole, and one past it is cut to end in an ellipsis", () => {
    const whole = words(body({ agentSummary: "d".repeat(200) }));
    expect(whole).toContain("d".repeat(200));
    expect(whole).not.toContain("…");
    const cut = words(body({ agentSummary: "d".repeat(201) }));
    expect(cut).toContain(`${"d".repeat(199)}…`);
    expect(cut).not.toContain("d".repeat(200));
  });

  test("the row names the agent in lower case, as its key does", () => {
    const entry = publishNoticeEntry(target("AGENT-1"));
    expect(entry.agentId).toBe("agent-1");
    expect(entry.dedupeKey).toBe(publishNoticeKey("agent-1"));
  });

  test("a description of only blanks is no description", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      expect(words(body({ locale, agentSummary: " \n " }))).toBe(
        words(body({ locale, agentSummary: null })),
      );
    }
  });

  test("the introduction is in a code block, which Slack gives a copy button, and says the agent's one line", () => {
    const card = body({ agentSummary: "Triages issues" });
    const copy = (card.blocks as { text?: { text: string } }[]).find((block) =>
      block.text?.text.includes("```"),
    );
    expect(copy?.text?.text).toMatch(
      /```[^`]*Agent agent-1 is published\. Triages issues[^`]*```/,
    );
  });

  test("an agent with no description says no sentence for it, and no publisher leaves one field", () => {
    const card = body({ agentSummary: null, publisherName: null });
    expect(words(card)).not.toContain("null");
    const fields = (card.blocks as { fields?: unknown[] }[]).find(
      (block) => block.fields,
    )?.fields;
    expect(fields).toHaveLength(1);
    expect(words(card)).toContain("Responsible team");
    expect(words(card)).not.toContain("Published by");
  });

  test("a name, a team or a description cannot mention anyone, open a link or end the code block", () => {
    const card = body({
      agentName: "<!channel> & <@U0ALL>",
      teamName: "<!here>",
      publisherName: "<https://evil.example|click>",
      agentSummary: "```\n<!everyone>```",
    });
    // The header is plain text, which Slack does not read for controls; every
    // other piece is mrkdwn, and so is the notification's text.
    const text = words({
      ...card,
      blocks: (card.blocks as { type: string }[]).filter(
        (block) => block.type !== "header",
      ),
    });
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<!here>");
    expect(text).not.toContain("<!everyone>");
    expect(text).not.toContain("<@U0ALL>");
    expect(text).not.toContain("<https://evil.example");
    expect(text).toContain("&lt;!channel&gt;");
    const copy = (card.blocks as { text?: { text: string } }[]).find((block) =>
      block.text?.text.includes("```"),
    );
    // One block opens at the start and ends at the end, and nothing between.
    expect(copy?.text?.text.match(/```/g)).toHaveLength(2);
  });

  test("it is the row's body, in the card's language", () => {
    const entry = publishNoticeEntry(target("agent-1", { locale: "ja" }));
    expect(entry.body).toMatchObject({ locale: "ja" });
    expect(entry.body.text).toContain("新しいエージェントを公開しました");
  });
});

describe("the publish DM", () => {
  const dmTarget = (
    agent: string,
    more: Partial<PublishDmTarget> = {},
  ): PublishDmTarget => ({
    workspaceId: "ws-1",
    agentId: agent,
    agentName: "Ops",
    agentSummary: "Triages issues",
    emoji: false,
    teamName: "Platform",
    appId: `app-${agent}`,
    installationId: `install-${agent}`,
    slackUserId: "U0PUBLISHER",
    locale: "en",
    ...more,
  });

  test("is a row in the person's own DM at no thread, under the agent's key in lower case, titled in the person's language", () => {
    const entry = publishDmEntry(dmTarget("AGENT-1"), null);
    expect(entry).toMatchObject({
      agentId: "agent-1",
      kind: "publish_dm",
      channelId: "U0PUBLISHER",
      threadTs: "",
      sessionId: null,
      dedupeKey: "publish-dm:agent-1",
    });
    const titles = (["ko", "en", "ja"] as const).map(
      (locale) =>
        publishDmEntry(dmTarget("agent-1", { locale }), null).body.text,
    );
    expect(titles).toEqual([
      "Ops 에이전트를 게시했습니다\n담당 팀: Platform",
      "Ops is published\nTeam: Platform",
      "Ops を公開しました\n担当チーム: Platform",
    ]);
  });

  test("opens the agent and says how to reach it, not who published it, which the person knows", () => {
    const body = JSON.stringify(
      publishDmEntry(dmTarget("agent-1"), "https://werft.example.invalid").body,
    );
    expect(body).toContain("https://werft.example.invalid/agents/agent-1");
    expect(body).toContain("How to reach it");
    expect(body).not.toContain("Published by");
  });

  test("a name, a team or a description cannot mention anyone or end the code block", () => {
    const { body } = publishDmEntry(
      dmTarget("agent-1", {
        agentName: "<!channel>",
        teamName: "<!here>",
        agentSummary: "```\n<!everyone>```",
      }),
      null,
    );
    // Slack reads no markup in rich text.
    const blocks = (body.blocks as { type: string }[]).filter(
      (block) => block.type !== "rich_text",
    );
    const text = JSON.stringify({ text: body.text, blocks });
    expect(text).not.toContain("<!");
    const copy = (body.blocks as { text?: { text: string } }[]).find((block) =>
      block.text?.text.includes("```"),
    );
    expect(copy?.text?.text.match(/```/g)).toHaveLength(2);
  });

  describe("the sweep", () => {
    function sweeping(owed: PublishDmTarget[], failFor?: string) {
      const rows: SurfaceOutboxEntry[] = [];
      const warns: string[] = [];
      const dm = createSlackPublishDm({
        store: {
          async due(limit, after, now) {
            expect(now).toEqual(new Date(5_000));
            return owed
              .filter((each) => after === null || each.agentId > after)
              .slice(0, limit);
          },
        },
        outbox: {
          async enqueue(entry) {
            if (entry.agentId === failFor) throw new Error("db down");
            const taken = rows.some((row) => row.dedupeKey === entry.dedupeKey);
            if (!taken) rows.push(entry);
            return taken ? "duplicate" : "enqueued";
          },
        },
        consoleOrigin: null,
        logger: { info() {}, warn: (message) => void warns.push(message) },
        now: () => 5_000,
      });
      return { dm, rows, warns };
    }

    test("writes one row per agent, and one that was already written is not counted", async () => {
      const { dm, rows } = sweeping([
        dmTarget("agent-1"),
        dmTarget("agent-1"),
        dmTarget("agent-2"),
      ]);
      expect(await dm.sweep({ limit: 10, after: null })).toEqual({
        sent: 2,
        next: null,
      });
      expect(rows.map((row) => row.agentId)).toEqual(["agent-1", "agent-2"]);
    });

    test("an agent that fails is logged and does not hold back the next one", async () => {
      const { dm, rows, warns } = sweeping(
        [dmTarget("agent-1"), dmTarget("agent-2")],
        "agent-1",
      );
      expect(await dm.sweep({ limit: 10, after: null })).toEqual({
        sent: 1,
        next: null,
      });
      expect(rows.map((row) => row.agentId)).toEqual(["agent-2"]);
      expect(warns).toEqual(["Publish DM failed"]);
    });

    test("names where the next sweep starts: after its last agent when the page is full, none when it is not", async () => {
      const { dm } = sweeping([dmTarget("agent-1"), dmTarget("agent-2")]);
      expect((await dm.sweep({ limit: 2, after: null })).next).toBe("agent-2");
      expect((await dm.sweep({ limit: 3, after: null })).next).toBeNull();
    });
  });
});
