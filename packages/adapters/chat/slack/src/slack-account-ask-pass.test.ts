import { describe, expect, test } from "bun:test";
import { SLACK_CHANNEL_THREAD_TS, slackAccountSaid } from "@werft-ai/contracts";
import type {
  AccountAskDue,
  AccountAskStanding,
  AnswerMembership,
  AttachedTurnUnposted,
  SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { createSlackAccountAskPass } from "./slack-account-ask-pass.ts";

const need = (over: Partial<AccountAskDue> = {}): AccountAskDue => ({
  id: crypto.randomUUID(),
  workspaceId: "workspace-1",
  agentId: "agent-1",
  serverId: "server-1",
  serverName: "Linear",
  requesterUserId: "user-1",
  requesterSlackUserId: "U0ASKED",
  slackAppId: "app-1",
  installationId: "installation-1",
  teamId: "T0TEAM",
  channelId: "C0ROOM",
  threadTs: "1700.0001",
  sessionId: "session-1",
  sessionLinkId: "link-1",
  turn: 3,
  sources: null,
  conversationScope: null,
  locale: "ko",
  waitedMs: 1_000,
  connectedSince: false,
  asked: "이번 주 이슈를 정리해 줘",
  movedOn: false,
  ...over,
});

const unpostedTurn = (
  over: Partial<AttachedTurnUnposted> = {},
): AttachedTurnUnposted => ({
  sessionId: crypto.randomUUID(),
  stand: "silent",
  serverName: null,
  dedupeKey: `thread_post_none:${crypto.randomUUID()}:2`,
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0ROOM",
  threadTs: "1700.0001",
  requesterSlackUserId: "U0ASKED",
  locale: "en",
  ...over,
});

const FREE: AccountAskStanding = {
  place: "internal",
  askable: true,
  connected: true,
  chosen: null,
};

async function pass(
  given: {
    due?: AccountAskDue[];
    now?: Partial<AccountAskStanding>;
    undone?: string[];
    slackDown?: boolean;
    enqueue?: (entry: SurfaceOutboxEntry) => void;
    asBefore?: boolean;
    unposted?: AttachedTurnUnposted[];
    /** Questions open already, to look at again. */
    open?: AccountAskDue[];
    membership?: AnswerMembership;
    consoleOrigin?: null;
  } = {},
) {
  const steps: string[] = [];
  const cards: SurfaceOutboxEntry[] = [];
  const copies: SurfaceOutboxEntry[] = [];
  const result = await createSlackAccountAskPass({
    store: {
      unposted: async () => given.unposted ?? [],
      due: async () => given.due ?? [need()],
      standing: async () => ({ ...FREE, ...given.now }),
      opened: async (_id, offered) => {
        steps.push(`opened:${offered.join(",")}`);
        return true;
      },
      asBefore: async (_id, choice) => {
        steps.push(`asBefore:${choice}`);
        return given.asBefore ?? true;
      },
      drop: async () => {
        steps.push("drop");
      },
      open: async () => given.open ?? [],
      close: async () => {
        steps.push("close");
      },
      undone: async () => given.undone ?? [],
    },
    sharing: {
      sharingOf: async () => {
        if (given.slackDown) throw new Error("slack is down");
        return null;
      },
    },
    membership: async () => given.membership ?? "member",
    outbox: {
      enqueue: async (entry) => {
        given.enqueue?.(entry);
        // Its copy for later, in their direct messages.
        const copy = "body" in entry && entry.body?.by_dm;
        steps.push(copy ? "dm" : "card");
        (copy ? copies : cards).push(entry);
        return "enqueued";
      },
    },
    carryOut: async () => {
      steps.push("carryOut");
    },
    connectUrl: "https://app.example/settings/linked-accounts",
    consoleOrigin:
      given.consoleOrigin === undefined
        ? "https://app.example"
        : given.consoleOrigin,
    logger: { warn: () => {} },
  })({ limit: 10, deadline: Date.now() + 60_000 });
  return { steps, cards, copies, result };
}

describe("asking a turn's requester about their own account", () => {
  test("the card goes to them alone, before the question opens", async () => {
    const due = need();
    const { steps, cards } = await pass({ due: [due] });
    expect(steps).toEqual(["card", "dm", "opened:review,decline"]);
    expect(cards[0]).toMatchObject({
      kind: "notice",
      surfaceUserId: "U0ASKED",
      threadTs: "1700.0001",
      dedupeKey: `mcp_ask:${due.id}`,
      sourcesTurn: 3,
    });
    // One Slack will not show them is not posted to the thread instead.
    expect(cards[0]?.body).not.toHaveProperty("thread_if_refused");
  });

  test("asks to connect the server first when there is no account of it", async () => {
    const { steps, cards, copies } = await pass({ now: { connected: false } });
    expect(steps).toEqual(["card", "dm", "opened:decline"]);
    // What its post says once a day went by: nothing of a question to come.
    expect(copies[0]?.body?.over).toBe(
      slackAccountSaid("ko", "account.connectLapsed", {}).text,
    );
    expect(JSON.stringify(cards[0]?.body.blocks)).toContain(
      "https://app.example/settings/linked-accounts?server=Linear",
    );
  });

  test("the card says what using the account starts", async () => {
    const { cards } = await pass({
      due: [need({ connectedSince: true, movedOn: true })],
    });
    expect(cards[0]?.body.text).toContain(
      "앞에 부탁한 일을 이어서 합니다.\n부탁한 일: 이번 주 이슈를 정리해 줘\n",
    );
  });

  test.each(["allow", "review"] as const)(
    "goes on with no card for one who chose %s in the thread before",
    async (chosen) => {
      const { steps, cards } = await pass({ now: { chosen } });
      expect(steps).toEqual([`asBefore:${chosen}`, "carryOut"]);
      expect(cards).toEqual([]);
    },
  );

  test("does not do it twice when another pass took the same need", async () => {
    const { steps } = await pass({ now: { chosen: "allow" }, asBefore: false });
    expect(steps).toEqual(["asBefore:allow"]);
  });

  test("one who allowed a server and no longer has its account is asked to connect it", async () => {
    const { steps } = await pass({
      now: { chosen: "allow", connected: false },
    });
    expect(steps).toEqual(["card", "dm", "opened:decline"]);
  });

  test("one who connected it since is asked whether to use it, and nothing starts by that", async () => {
    const due = need({ connectedSince: true, waitedMs: 11 * 60_000 });
    // Not even for one who allowed it here before.
    const { steps, cards } = await pass({
      due: [due],
      now: { chosen: "allow" },
    });
    expect(steps).toEqual(["card", "dm", "opened:review,decline"]);
    expect(cards[0]).toMatchObject({
      kind: "notice",
      surfaceUserId: "U0ASKED",
      dedupeKey: `mcp_ask_connected:${due.id}`,
    });
  });

  test("one who connected it since is left with their question while Slack does not say who shares the channel", async () => {
    const due = [need({ connectedSince: true, waitedMs: 11 * 60_000 })];
    expect((await pass({ due, now: { place: "unconfirmed" } })).steps).toEqual(
      [],
    );
    expect((await pass({ due, now: { place: "external" } })).steps).toEqual([
      "card",
      "drop",
    ]);
  });

  test("one who declined in the thread is told so alone, and not asked", async () => {
    const { steps, cards } = await pass({ now: { chosen: "decline" } });
    expect(steps).toEqual(["card", "drop"]);
    expect(cards[0]).toMatchObject({
      kind: "notice",
      surfaceUserId: "U0ASKED",
    });
    expect(JSON.stringify(cards[0]?.body.blocks)).toContain(
      "이 스레드에서는 내 Linear 계정을 사용하지 않습니다.",
    );
  });

  test("in a code channel they are told another channel is where to ask again", async () => {
    const { cards } = await pass({
      due: [need({ threadTs: SLACK_CHANNEL_THREAD_TS })],
      now: { chosen: "decline" },
    });
    expect(cards[0]?.body.text).toContain(
      "사용하려면 다른 채널에 새 글로 요청해 주세요.",
    );
  });

  test("in a code channel the card asks about the channel, in the original thread about the thread", async () => {
    const { cards } = await pass({
      due: [need({ threadTs: SLACK_CHANNEL_THREAD_TS }), need()],
    });
    expect(cards.map(({ body }) => body.text?.split("\n")[0])).toEqual([
      "이 채널에서 내 Linear 계정을 쓸까요?",
      "이 스레드에서 내 Linear 계정을 쓸까요?",
    ]);
  });

  test.each(["ko", "en", "ja"] as const)(
    "in a code channel one with nothing posted is told of the channel (%s)",
    async (locale) => {
      const turn = unpostedTurn({
        stand: "post_failed",
        threadTs: SLACK_CHANNEL_THREAD_TS,
        locale,
      });
      const { cards } = await pass({ due: [], unposted: [turn] });
      const url = `https://app.example/sessions/${turn.sessionId}`;
      const said = (inChannel: boolean) =>
        slackAccountSaid(locale, "account.postFailedToMe", { url, inChannel })
          .text;
      expect(cards.map(({ body }) => body.text)).toEqual([said(true)]);
      expect(said(true)).not.toBe(said(false));
    },
  );

  test("one whose own session posted nothing is told so alone, with the way to the web", async () => {
    const turn = unpostedTurn();
    const { cards, result } = await pass({ due: [], unposted: [turn] });
    expect(result.toldUnposted).toBe(1);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      kind: "notice",
      surfaceUserId: "U0ASKED",
      threadTs: "1700.0001",
      sessionId: turn.sessionId,
      sessionLinkId: null,
      dedupeKey: turn.dedupeKey,
    });
    expect(JSON.stringify(cards[0]?.body.blocks)).toContain(
      `<https://app.example/sessions/${turn.sessionId}|See what was done on the web>`,
    );
    const nowhere = await pass({
      due: [],
      unposted: [turn],
      consoleOrigin: null,
    });
    expect(nowhere.cards[0]?.body.text).toEndWith(
      "The agent didn't leave a reply.",
    );
  });

  test.each([
    ["post_failed", "due to a Slack error"],
    ["unshown", "because it couldn't be shown to you first"],
    ["outsiders", "because people outside your organization can see it"],
    ["unconfirmed", "Couldn't confirm whether the result was posted."],
    ["failed", "See why on the web"],
    ["halted", "Task stopped."],
  ] as const)(
    "one whose work ended %s is told so alone, once",
    async (stand, says) => {
      const turn = unpostedTurn({ stand });
      const { cards } = await pass({ due: [], unposted: [turn] });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        kind: "notice",
        surfaceUserId: "U0ASKED",
        dedupeKey: turn.dedupeKey,
      });
      expect(cards[0]?.body.text).toContain(says);
    },
  );

  test("one whose account was disconnected is led to where it is connected, by its name", async () => {
    const turn = unpostedTurn({
      stand: "disconnected",
      serverName: "Linear <!here>",
    });
    const told = async (consoleOrigin?: null) => {
      const { cards } = await pass({
        due: [],
        unposted: [turn],
        ...(consoleOrigin === null && { consoleOrigin }),
      });
      return cards[0]?.body.text;
    };
    expect(await told()).toBe(
      "Couldn't finish the task because Linear &lt;!here&gt; was disconnected.\n<https://app.example/settings/linked-accounts?server=Linear%20%3C!here%3E|Reconnect your account>, then ask again.",
    );
  });

  test.each([
    ["nobody may ask it now", { now: { askable: false } }, ["close"]],
    ["outsiders read there", { now: { place: "external" } }, ["card", "close"]],
    ["they left the channel", { membership: "not_member" }, ["close"]],
    [
      "they left where outsiders read",
      { now: { place: "external" }, membership: "not_member" },
      ["close"],
    ],
    ["Slack does not say", { now: { place: "unconfirmed" } }, []],
    ["Slack does not say where they are", { membership: "unconfirmed" }, []],
    ["nothing changed", {}, []],
  ] as const)(
    "an open question is looked at again: %s",
    async (_name, given, expected) => {
      const open = need();
      const { steps, cards } = await pass({ ...given, due: [], open: [open] });
      expect(steps).toEqual([...expected]);
      if (cards.length === 0) return;
      expect(cards[0]).toMatchObject({
        surfaceUserId: "U0ASKED",
        dedupeKey: `mcp_ask_not_here:${open.id}`,
        body: { tells: "account.notHere" },
      });
    },
  );

  test.each([
    ["checking", "Slack is being asked"],
    ["not_in_channel", "you aren't in that private"],
    ["not_checked", "it couldn't be confirmed"],
  ] as const)(
    "one whose place in a private channel holds a post (%s) is told by direct message, and nothing goes to the channel",
    async (stand, says) => {
      const turn = unpostedTurn({ stand });
      const { cards, copies } = await pass({ due: [], unposted: [turn] });
      expect(cards).toEqual([]);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({
        kind: "notice",
        surfaceUserId: "U0ASKED",
        dedupeKey: turn.dedupeKey,
      });
      expect(copies[0]?.body.text).toContain(says);
    },
  );

  test.each([
    // Told alone that it cannot be done here.
    [
      "another organization shares the channel",
      { place: "external" },
      ["card", "drop"],
    ],
    ["the turn was stopped or the server is off", { askable: false }, ["drop"]],
  ] as const)("asks nobody when %s", async (_name, now, expected) => {
    const { steps, cards } = await pass({ now });
    expect(steps).toEqual([...expected]);
    expect(cards.map(({ body }) => body.tells)).toEqual(
      expected.length === 2 ? ["account.notHere"] : [],
    );
  });

  test("waits for Slack to say who shares the channel, and gives up in time", async () => {
    const now = { place: "unconfirmed" } as const;
    expect((await pass({ now })).steps).toEqual([]);
    const late = [need({ waitedMs: 11 * 60_000 })];
    expect((await pass({ now, due: late })).steps).toEqual(["card", "drop"]);
  });

  test("Slack not answering leaves what is kept to decide by", async () => {
    const { steps } = await pass({ slackDown: true });
    expect(steps).toEqual(["card", "dm", "opened:review,decline"]);
  });

  test("a card that is not queued opens no question, and the rest go on", async () => {
    const broken = need();
    const { steps, result } = await pass({
      due: [broken, need()],
      undone: ["ask-left"],
      enqueue: (entry) => {
        if (entry.dedupeKey.endsWith(broken.id)) throw new Error("no row");
      },
    });
    expect(steps).toEqual(["card", "dm", "opened:review,decline", "carryOut"]);
    expect(result).toEqual({ asked: 1, carriedOut: 1, toldUnposted: 0 });
  });
});
