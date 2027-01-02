import { beforeEach, describe, expect, test } from "bun:test";
import {
  type McpAskChoice,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  SLACK_CHANNEL_THREAD_TS,
} from "@werft-ai/contracts";
import type {
  LinkedSubject,
  McpAccountAskForPress,
  McpAccountAskStore,
} from "@werft-ai/platform";
import {
  judgeMcpAskPress,
  type McpAskCardKind,
  mcpAskOffered,
  slackMcpAskCard,
} from "./slack-account-ask.ts";

type Element = {
  type: string;
  action_id?: string;
  value?: string;
  url?: string;
  text?: { type: string; text: string; emoji?: boolean };
};
type Block = { type: string; elements?: Element[]; text?: { text: string } };

const elementsOf = (blocks: unknown[]) =>
  (blocks as Block[]).flatMap((block) => block.elements ?? []);

describe("the card a turn's requester alone sees", () => {
  const askId = crypto.randomUUID();
  const base = {
    locale: "ko" as const,
    askId,
    requesterSlackUserId: "U0ASKED",
    serverName: "Linear",
    threadTs: "1700.0001",
    kind: "open" as McpAskCardKind,
    asked: null,
    movedOn: false,
    connectUrl: "https://app.example/settings/linked-accounts",
  };
  const said = (kind: McpAskCardKind, locale: "ko" | "en" | "ja" = "ko") => {
    const card = slackMcpAskCard({ ...base, kind, locale });
    return {
      lines: card.text.split("\n"),
      buttons: elementsOf(card.blocks).map((element) => element.text?.text),
      choices: elementsOf(card.blocks)
        .filter((element) => element.value !== undefined)
        .map((element) => JSON.parse(element.value ?? "")),
    };
  };

  test("tells what was asked in one line, cut where it is long, with nothing in it that Slack reads", () => {
    const lines = (over: Partial<Parameters<typeof slackMcpAskCard>[0]>) =>
      slackMcpAskCard({ ...base, ...over }).text.split("\n");
    expect(lines({ asked: "이번 주\n<!channel> 이슈" })[1]).toBe(
      "부탁한 일: 이번 주 &lt;!channel&gt; 이슈",
    );
    expect(lines({ asked: "가".repeat(200) })[1]).toBe(
      `부탁한 일: ${"가".repeat(79)}…`,
    );
    expect(lines({ movedOn: true })[1]).toBe("앞에 부탁한 일을 이어서 합니다.");
    expect(lines({})).toHaveLength(2);
    // Nothing starts by connecting.
    expect(
      lines({ kind: "connect", asked: "이슈", movedOn: true }),
    ).toHaveLength(2);
  });

  test.each([
    [
      "ko",
      "이 스레드에서 내 Linear 계정을 쓸까요?",
      "답은 올리기 전에 먼저 보여 드립니다.",
      ["쓰기", "하지 않기"],
    ],
    [
      "en",
      "Use your Linear account in this thread?",
      "You see each answer before it is posted.",
      ["Use it", "Don't use it"],
    ],
    [
      "ja",
      "このスレッドで自分のLinearアカウントを使いますか？",
      "回答は投稿する前にお見せします。",
      ["使う", "使わない"],
    ],
  ] as const)(
    "asks to use the account with two buttons, each carrying the question and its choice alone (%s)",
    (locale, head, how, words) => {
      const { lines, buttons, choices } = said("open", locale);
      expect(lines[0]).toBe(head);
      expect(lines[1]).toStartWith(how);
      expect(buttons).toEqual([...words]);
      expect(choices).toEqual([
        { a: askId, c: "review" },
        { a: askId, c: "decline" },
      ]);
    },
  );

  test.each([
    [
      "ko",
      "이 채널에서 내 Linear 계정을 쓸까요?",
      "웹에서 계정을 연결하면, 이 채널에서 쓸지 여쭤볼게요.",
    ],
    [
      "en",
      "Use your Linear account in this channel?",
      "Connect it on the web, and you'll be asked whether to use it in this channel.",
    ],
    [
      "ja",
      "このチャンネルで自分のLinearアカウントを使いますか？",
      "ウェブでアカウントを連携すると、このチャンネルで使うかどうかをお聞きします。",
    ],
  ] as const)(
    "calls a code channel a channel (%s)",
    (locale, head, needsHow) => {
      const there = { ...base, locale, threadTs: SLACK_CHANNEL_THREAD_TS };
      const linesOf = (kind: McpAskCardKind) =>
        slackMcpAskCard({ ...there, kind }).text.split("\n");
      expect(linesOf("open")).toEqual([
        head,
        said("open", locale).lines[1] ?? "",
      ]);
      expect(linesOf("connect")).toEqual([
        said("connect", locale).lines[0] ?? "",
        needsHow,
      ]);
    },
  );

  test("with no account to use, opens the page to connect one and can be declined", () => {
    const card = slackMcpAskCard({ ...base, kind: "connect" });
    expect(card.text).toStartWith(
      "이 일에는 <@U0ASKED> 님의 Linear 계정이 필요해요.",
    );
    const [connect, decline, ...rest] = elementsOf(card.blocks);
    expect(rest).toEqual([]);
    expect(connect).toMatchObject({
      action_id: "mcp_ask.connect",
      url: base.connectUrl,
      text: { text: "Linear 연결하기" },
    });
    expect(connect?.value).toBeUndefined();
    expect(decline?.text?.text).toBe("하지 않기");
  });

  test("has no link where there is no safe one", () => {
    for (const connectUrl of [undefined, "", "javascript:alert(1)"]) {
      const { blocks } = slackMcpAskCard({
        ...base,
        kind: "connect",
        connectUrl,
      } as Parameters<typeof slackMcpAskCard>[0]);
      expect(elementsOf(blocks).map(({ action_id }) => action_id)).toEqual([
        "mcp_ask.decline",
      ]);
    }
  });

  test("a server name Slack would read as a control is shown as text", () => {
    const card = slackMcpAskCard({ ...base, serverName: "<!channel> & co" });
    expect(card.text).toContain("&lt;!channel&gt; &amp; co");
    expect(card.text).not.toContain("<!channel>");
    expect(JSON.stringify(card.blocks)).not.toContain("<!channel>");
  });
});

describe("a press of the card, judged against the stored question", () => {
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const otherUserId = crypto.randomUUID();
  let askId: string;
  let ask: McpAccountAskForPress;
  let chosen: { id: string; choice: McpAskChoice }[];
  let takes: boolean;
  let linkedTo: Record<string, LinkedSubject>;

  beforeEach(() => {
    askId = crypto.randomUUID();
    ask = {
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      serverName: "Linear",
      requesterUserId: parseUserId(userId),
      slack: {
        requesterSlackUserId: "U0ASKED",
        teamId: "T0TEAM",
        channelId: "C0ROOM",
        threadTs: "1700.0001",
      },
      // As a card of an earlier release offered: the widest there is.
      offered: ["allow", "review", "decline"],
      turnRequesterUserId: parseUserId(userId),
      standing: "open",
    };
    chosen = [];
    takes = true;
    const linked = (id: string): LinkedSubject => ({
      status: "linked",
      linkedAccount: { id: crypto.randomUUID(), revision: 1 },
      userId: id,
      workspaceId,
      role: "member",
    });
    linkedTo = { U0ASKED: linked(userId), U0OTHER: linked(otherUserId) };
  });

  const store = (): Pick<McpAccountAskStore, "forPress" | "choose"> => ({
    forPress: async (id) => (id === askId ? ask : null),
    choose: async (input) => {
      chosen.push(input);
      if (takes) ask = { ...ask, standing: "chosen" };
      return takes;
    },
  });
  const links = {
    resolveLinkedSubject: async (ref: { externalUserId: string }) =>
      linkedTo[ref.externalUserId] ?? ({ status: "unlinked" } as const),
  };
  const judge = (
    more: Partial<Parameters<typeof judgeMcpAskPress>[1]> = {},
    asks: Pick<McpAccountAskStore, "forPress" | "choose"> | undefined = store(),
  ) =>
    judgeMcpAskPress(
      { asks, links },
      {
        agentId,
        workspaceId,
        teamId: "T0TEAM",
        slackUserId: "U0ASKED",
        channelId: "C0ROOM",
        value: JSON.stringify({ a: askId, c: "allow" }),
        ...more,
      },
    );
  const result = async (...args: Parameters<typeof judge>) =>
    (await judge(...args)).result;

  test.each(["allow", "review", "decline"] as const)(
    "the requester's press of %s is taken once",
    async (choice) => {
      const value = JSON.stringify({ a: askId, c: choice });
      expect(await judge({ value })).toEqual({
        result: "chosen",
        askId,
        choice,
        serverName: "Linear",
        channelId: "C0ROOM",
      });
      expect(await result({ value })).toBe("already");
      expect(chosen).toEqual([{ id: askId, choice }]);
    },
  );

  test("another person pressing the same value is refused, and nothing is chosen", async () => {
    for (const c of ["allow", "review", "decline"]) {
      expect(
        await result({
          slackUserId: "U0OTHER",
          value: JSON.stringify({ a: askId, c }),
        }),
      ).toBe("not_requester");
    }
    expect(chosen).toEqual([]);
  });

  test("the requester's Slack account now linked to someone else, unlinked, or in another workspace is refused", async () => {
    linkedTo.U0ASKED = { ...(linkedTo.U0OTHER as LinkedSubject) };
    expect(await result()).toBe("not_requester");
    linkedTo.U0ASKED = { status: "unlinked" };
    expect(await result()).toBe("not_requester");
    linkedTo.U0ASKED = {
      status: "linked",
      linkedAccount: { id: crypto.randomUUID(), revision: 1 },
      userId,
      workspaceId: crypto.randomUUID(),
      role: "member",
    };
    expect(await result()).toBe("not_requester");
    expect(chosen).toEqual([]);
  });

  test("a question whose turn another asked, or no person asked, takes no press", async () => {
    ask = { ...ask, turnRequesterUserId: parseUserId(otherUserId) };
    expect(await result()).toBe("not_requester");
    ask = { ...ask, turnRequesterUserId: null };
    expect(await result()).toBe("not_requester");
    expect(chosen).toEqual([]);
  });

  test("an [allow] the card did not offer is refused", async () => {
    ask = { ...ask, offered: mcpAskOffered("open") };
    expect(await result()).toBe("changed");
    expect(chosen).toEqual([]);
  });

  test.each([
    ["a question that does not exist", { a: crypto.randomUUID() }],
    ["a field beside the two", { extra: "1" }],
    ["a choice no card has", { c: "workspace" }],
  ])("a value changed to %s is refused", async (_name, change) => {
    const value = JSON.stringify({ a: askId, c: "allow", ...change });
    expect(await result({ value })).toBe("changed");
    expect(chosen).toEqual([]);
  });

  test("a value that is no JSON, or none, is refused", async () => {
    expect(await result({ value: "{" })).toBe("changed");
    expect(await result({ value: undefined })).toBe("changed");
  });

  test("a press from another channel, team, agent or workspace is refused", async () => {
    expect(await result({ channelId: "C0ELSE" })).toBe("changed");
    expect(await result({ teamId: "T0ELSE" })).toBe("changed");
    expect(await result({ agentId: crypto.randomUUID() })).toBe("changed");
    expect(await result({ workspaceId: crypto.randomUUID() })).toBe("changed");
    expect(chosen).toEqual([]);
  });

  test("a question that came up on the web takes no press from Slack", async () => {
    ask = { ...ask, slack: null };
    expect(await result()).not.toBe("chosen");
    expect(chosen).toEqual([]);
  });

  test("a question past its time takes no press", async () => {
    ask = { ...ask, standing: "expired" };
    expect(await result()).toBe("expired");
    expect(chosen).toEqual([]);
  });

  test("a press that loses its question to time or to another press says which", async () => {
    takes = false;
    expect(await result()).toBe("already");
    const late = store();
    late.forPress = async () => {
      const now = ask;
      ask = { ...ask, standing: "expired" };
      return now;
    };
    ask = { ...ask, standing: "open" };
    expect(await result({}, late)).toBe("expired");
  });

  test("with no question store, a press is not taken", async () => {
    const press = await judgeMcpAskPress(
      { asks: undefined, links },
      {
        agentId,
        workspaceId,
        teamId: "T0TEAM",
        slackUserId: "U0ASKED",
        channelId: "C0ROOM",
        value: JSON.stringify({ a: askId, c: "allow" }),
      },
    );
    expect(press.result).toBe("unavailable");
  });
});
