import { beforeEach, describe, expect, test } from "bun:test";
import {
  type McpAskChoice,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import type {
  LinkedSubject,
  McpAccountAskForPress,
  McpAccountAskStore,
} from "@werft-ai/platform";
import {
  judgeMcpAskPress,
  mcpAskRemembered,
  postSlackMcpAsk,
  slackMcpAskCard,
} from "./slack-account-ask.ts";

type Block = { type: string; elements?: Element[]; text?: { text: string } };
type Element = {
  type: string;
  action_id?: string;
  value?: string;
  url?: string;
  text?: { type: string; text: string; emoji?: boolean };
};

const elementsOf = (blocks: unknown[]) =>
  (blocks as Block[]).flatMap((block) => block.elements ?? []);
const actionIds = (blocks: unknown[]) =>
  elementsOf(blocks).map((element) => element.action_id);

describe("the card a turn's requester alone sees", () => {
  const askId = crypto.randomUUID();
  const base = {
    locale: "ko" as const,
    askId,
    channelId: "C0ROOM",
    publicChannel: true,
    requesterSlackUserId: "U0ASKED",
    serverName: "Linear",
    reason: "failed" as const,
    connectUrl: "https://app.example/linked-accounts",
  };

  test("every account it can use is a button carrying the question and the choice alone; no console link then", () => {
    const card = slackMcpAskCard({
      ...base,
      offered: ["agent", "personal", "decline"],
    });
    expect(actionIds(card.blocks)).toEqual([
      undefined,
      "mcp_ask.agent",
      "mcp_ask.personal",
      "mcp_ask.decline",
      "mcp_ask.remember",
    ]);
    expect(
      elementsOf(card.blocks)
        .filter((element) => element.type === "button")
        .map((element) => [
          element.text?.text,
          JSON.parse(element.value ?? ""),
        ]),
    ).toEqual([
      ["에이전트 계정으로", { a: askId, c: "agent" }],
      ["내 개인 계정으로", { a: askId, c: "personal" }],
      ["하지 않기", { a: askId, c: "decline" }],
    ]);
    expect(card.text).toBe(
      "이 채널에서 쓰는 계정으로는 Linear에서 하지 못했어요. 다른 계정으로 다시 해 볼까요? 답은 <@U0ASKED>님에게만 보내요.\nWerft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다.",
    );
  });

  test.each([
    ["ko", "Werft 웹에서도 이 에이전트를 쓸 수 있는 사람이 봅니다."],
    ["en", "People who can use this agent can also see it on the Werft web."],
    ["ja", "Werft のウェブでも、このエージェントを使える人が見られます。"],
  ] as const)(
    "either question says in %s who else sees it on the web, in a public channel alone",
    (locale, sentence) => {
      for (const reason of ["failed", "write"] as const) {
        const asked = {
          ...base,
          locale,
          reason,
          offered: ["personal", "decline"],
        } as const;
        const card = slackMcpAskCard(asked);
        expect(card.text).toEndWith(`\n${sentence}`);
        expect((card.blocks as Block[])[1]?.text?.text).toBe(card.text);
        expect(
          slackMcpAskCard({ ...asked, publicChannel: false }).text,
        ).not.toContain(sentence);
      }
    },
  );

  test("their own account in a channel is three buttons, allow, review and decline, with the screen's caveat and no console link", () => {
    const card = slackMcpAskCard({
      ...base,
      offered: ["allow", "review", "decline"],
    });
    expect(actionIds(card.blocks)).toEqual([
      undefined,
      "mcp_ask.allow",
      "mcp_ask.review",
      "mcp_ask.decline",
      undefined,
      "mcp_ask.remember",
    ]);
    expect(
      elementsOf(card.blocks)
        .filter((element) => element.type === "button")
        .map((element) => [
          element.text?.text,
          JSON.parse(element.value ?? ""),
        ]),
    ).toEqual([
      ["허락", { a: askId, c: "allow" }],
      ["검토 뒤 올리기", { a: askId, c: "review" }],
      ["하지 않기", { a: askId, c: "decline" }],
    ]);
    expect(card.blocks[3]).toEqual({
      type: "context",
      elements: [
        {
          type: "plain_text",
          text: "민감한지 보는 검사는 거름망이지 보장이 아닙니다. 모두 먼저 보려면 [검토 뒤 올리기]를 고릅니다.",
          emoji: false,
        },
      ],
    });
  });

  test("without [allow] beside [review] the caveat is not shown", () => {
    for (const offered of [
      ["review", "decline"],
      ["allow", "decline"],
    ] as McpAskChoice[][]) {
      const card = slackMcpAskCard({ ...base, offered });
      expect(JSON.stringify(card.blocks)).not.toContain("거름망");
      expect(actionIds(card.blocks)).not.toContain("mcp_ask.connect");
    }
  });

  test("an account it cannot use has no button; without their own account the console link stands in", () => {
    const card = slackMcpAskCard({ ...base, offered: ["decline"] });
    expect(actionIds(card.blocks)).toEqual([
      undefined,
      "mcp_ask.decline",
      "mcp_ask.connect",
      "mcp_ask.remember",
    ]);
    const link = elementsOf(card.blocks).find(
      (element) => element.action_id === "mcp_ask.connect",
    );
    expect(link).toEqual({
      type: "button",
      action_id: "mcp_ask.connect",
      text: {
        type: "plain_text",
        text: "콘솔에서 Linear 연결하기",
        emoji: false,
      },
      url: "https://app.example/linked-accounts",
    });
    expect(link?.value).toBeUndefined();
  });

  test("a write's card offers the requester's own account in its own words, and no link that is not safe", () => {
    const card = slackMcpAskCard({
      ...base,
      locale: "en",
      reason: "write",
      offered: ["personal", "decline"],
    });
    expect(
      elementsOf(card.blocks)
        .filter((element) => element.type === "button")
        .map((element) => element.text?.text),
    ).toEqual(["Do it with my account", "Don't"]);
    const unsafe = slackMcpAskCard({
      ...base,
      offered: ["decline"],
      connectUrl: "javascript:alert(1)",
    });
    expect(actionIds(unsafe.blocks)).not.toContain("mcp_ask.connect");
  });

  test("a server name Slack would read as a control is shown as text", () => {
    const card = slackMcpAskCard({
      ...base,
      serverName: "<!channel> & co",
      offered: ["decline"],
    });
    expect(card.text).toContain("&lt;!channel&gt; &amp; co");
    expect(card.text).not.toContain("<!channel>");
  });

  test("the card goes to the requester alone, never as a post the channel sees", async () => {
    const sent: { method: string; args: unknown[] }[] = [];
    const slack = {
      postEphemeral: async (...args: unknown[]) => {
        sent.push({ method: "postEphemeral", args });
        return { httpStatus: 200, body: { ok: true } };
      },
      postMessage: async (...args: unknown[]) => {
        sent.push({ method: "postMessage", args });
        return { httpStatus: 200, body: { ok: true } };
      },
    };
    const card = slackMcpAskCard({ ...base, offered: ["decline"] });
    const botToken = `xoxb-${crypto.randomUUID()}`;
    expect(
      await postSlackMcpAsk(slack as never, botToken, {
        channelId: "C0ROOM",
        threadTs: "1700.0001",
        requesterSlackUserId: "U0ASKED",
        agentName: "Payments Agent",
        card,
      }),
    ).toBe(true);
    expect(sent).toEqual([
      {
        method: "postEphemeral",
        args: [
          botToken,
          {
            channelId: "C0ROOM",
            userId: "U0ASKED",
            threadTs: "1700.0001",
            text: card.text,
            blocks: card.blocks,
            username: "Payments Agent",
          },
        ],
      },
    ]);
  });

  test("the checkbox counts only when ticked", () => {
    const ticked = {
      values: {
        b1: {
          "mcp_ask.remember": {
            type: "checkboxes",
            selected_options: [{ value: "remember" }],
          },
        },
      },
    };
    expect(mcpAskRemembered(ticked)).toBe(true);
    expect(
      mcpAskRemembered({
        values: {
          b1: {
            "mcp_ask.remember": { type: "checkboxes", selected_options: [] },
          },
        },
      }),
    ).toBe(false);
    expect(mcpAskRemembered(undefined)).toBe(false);
    expect(mcpAskRemembered({ values: { b1: null } })).toBe(false);
  });
});

describe("a press of the card, judged against the stored question", () => {
  const workspaceId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const otherUserId = crypto.randomUUID();
  let askId: string;
  let ask: McpAccountAskForPress;
  let chosen: { id: string; choice: McpAskChoice; remember: boolean }[];
  let takes: boolean;
  let linkedTo: Record<string, LinkedSubject>;

  beforeEach(() => {
    askId = crypto.randomUUID();
    ask = {
      workspaceId: parseWorkspaceId(workspaceId),
      agentId: parseAgentId(agentId),
      requesterUserId: parseUserId(userId),
      requesterSlackUserId: "U0ASKED",
      slack: { teamId: "T0TEAM", channelId: "C0ROOM", threadTs: "1700.0001" },
      offered: ["agent", "decline"],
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
        value: JSON.stringify({ a: askId, c: "agent" }),
        remember: true,
        ...more,
      },
    );

  test("the requester's press of a choice offered is taken once, with the checkbox", async () => {
    expect(await judge()).toBe("chosen");
    expect(chosen).toEqual([{ id: askId, choice: "agent", remember: true }]);
    expect(await judge()).toBe("already");
    expect(chosen).toHaveLength(1);
  });

  test.each(["allow", "review", "decline"] as const)(
    "the requester's press of %s on the channel card is taken",
    async (choice) => {
      ask = { ...ask, offered: ["allow", "review", "decline"] };
      expect(
        await judge({ value: JSON.stringify({ a: askId, c: choice }) }),
      ).toBe("chosen");
      expect(chosen).toEqual([{ id: askId, choice, remember: true }]);
    },
  );

  test("another person pressing the same value is refused, and nothing is chosen", async () => {
    expect(await judge({ slackUserId: "U0OTHER" })).toBe("not_requester");
    ask = { ...ask, offered: ["allow", "review", "decline"] };
    for (const c of ["allow", "review"]) {
      expect(
        await judge({
          slackUserId: "U0OTHER",
          value: JSON.stringify({ a: askId, c }),
        }),
      ).toBe("not_requester");
    }
    expect(chosen).toEqual([]);
  });

  test("the requester's Slack account now linked to someone else, unlinked, or in another workspace is refused", async () => {
    linkedTo.U0ASKED = { ...(linkedTo.U0OTHER as LinkedSubject) };
    expect(await judge()).toBe("not_requester");
    linkedTo.U0ASKED = { status: "unlinked" };
    expect(await judge()).toBe("not_requester");
    linkedTo.U0ASKED = {
      status: "linked",
      linkedAccount: { id: crypto.randomUUID(), revision: 1 },
      userId,
      workspaceId: crypto.randomUUID(),
      role: "member",
    };
    expect(await judge()).toBe("not_requester");
    expect(chosen).toEqual([]);
  });

  test("a question whose turn another asked, or no person asked, takes no press", async () => {
    ask = { ...ask, turnRequesterUserId: parseUserId(otherUserId) };
    expect(await judge()).toBe("not_requester");
    ask = { ...ask, turnRequesterUserId: null };
    expect(await judge()).toBe("not_requester");
    expect(chosen).toEqual([]);
  });

  test.each([
    ["a choice the card did not offer", { c: "personal" }],
    ["an [allow] the card did not offer", { c: "allow" }],
    ["a question that does not exist", { a: "unknown" }],
    ["a field beside the two", { extra: "1" }],
    ["a choice no card has", { c: "workspace" }],
  ])("a value changed to %s is refused", async (_name, change) => {
    const raw = { a: askId, c: "agent", ...change };
    const value = JSON.stringify(
      raw.a === "unknown" ? { ...raw, a: crypto.randomUUID() } : raw,
    );
    expect(await judge({ value })).toBe("changed");
    expect(chosen).toEqual([]);
  });

  test("a value that is no JSON, or none, is refused", async () => {
    expect(await judge({ value: "{" })).toBe("changed");
    expect(await judge({ value: undefined })).toBe("changed");
  });

  test("a press from another channel, team, agent or workspace is refused", async () => {
    expect(await judge({ channelId: "C0ELSE" })).toBe("changed");
    expect(await judge({ teamId: "T0ELSE" })).toBe("changed");
    expect(await judge({ agentId: crypto.randomUUID() })).toBe("changed");
    expect(await judge({ workspaceId: crypto.randomUUID() })).toBe("changed");
    expect(chosen).toEqual([]);
  });

  test("a question chosen before, or past its time, takes no press", async () => {
    ask = { ...ask, standing: "chosen" };
    expect(await judge()).toBe("already");
    ask = { ...ask, standing: "expired" };
    expect(await judge()).toBe("expired");
    expect(chosen).toEqual([]);
  });

  test("a press that loses its question to time or to another press says which", async () => {
    takes = false;
    expect(await judge()).toBe("already");
    const late = store();
    late.forPress = async () => {
      const now = ask;
      ask = { ...ask, standing: "expired" };
      return now;
    };
    ask = { ...ask, standing: "open" };
    expect(await judge({}, late)).toBe("expired");
  });

  test("with no question store, a press is not taken and nothing is read", async () => {
    expect(
      await judgeMcpAskPress(
        { asks: undefined, links },
        {
          agentId,
          workspaceId,
          teamId: "T0TEAM",
          slackUserId: "U0ASKED",
          channelId: "C0ROOM",
          value: JSON.stringify({ a: askId, c: "agent" }),
          remember: false,
        },
      ),
    ).toBe("unavailable");
    expect(chosen).toEqual([]);
  });
});
