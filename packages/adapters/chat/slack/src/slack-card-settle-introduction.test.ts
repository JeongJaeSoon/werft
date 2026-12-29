import { describe, expect, test } from "bun:test";
import type {
  SurfaceCardClaim,
  SurfaceCardIntroductionItem,
  SurfaceCardRendered,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";

// A channel introduction's post is one card of up to three tasks. The settle
// pass draws each as its proposal stands and leaves a post whose tasks are
// all open as it was posted.

const CONSOLE = "https://console.example";
const IDS = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const SESSION = crypto.randomUUID();

const claim = (over: Partial<SurfaceCardClaim> = {}): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: null,
  channelId: "C0ROOM1",
  messageTs: "1700000000.000300",
  dedupeKey: "channel_introduction:turn-1",
  body: {
    text: "Hi, I watch this team's deploys.",
    proposals: IDS.map((proposal_id, index) => ({
      proposal_id: proposal_id as never,
      title: `Task ${index + 1}`,
      goal: `Goal ${index + 1}`,
    })),
    notice: "The agent reads this channel.",
    locale: "en",
  },
  kind: "channel_introduction",
  surfaceUserId: null,
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: null },
  ...over,
});

const item = (
  index: number,
  over: Partial<SurfaceCardIntroductionItem> = {},
): SurfaceCardIntroductionItem => ({
  proposalId: IDS[index] as string,
  state: "open",
  sessionId: null,
  starterSlackUserId: null,
  ...over,
});

async function settle(
  items: SurfaceCardIntroductionItem[],
  over: Partial<SurfaceCardClaim> = {},
) {
  const calls: unknown[] = [];
  const batches = [[claim(over)], []];
  const store = {
    expireInflight: async () => 0,
    markDue: async () => 0,
    claim: async () => batches.shift() ?? [],
    introduction: async () => items,
    beginSend: async () => new Date(0),
    finish: async (
      _fence: unknown,
      sent: { rendered: SurfaceCardRendered },
    ) => {
      calls.push(["finish", sent.rendered]);
      return true;
    },
    skip: async () => {
      calls.push(["skip"]);
      return true;
    },
    uncertain: async () => {},
    defer: async () => true,
    abandon: async () => true,
  } as unknown as SurfaceCardSettleStore;
  await settleSlackCards({
    store,
    slack: {
      updateMessage: async (_token: string, input: unknown) => {
        calls.push(["updateMessage", input]);
      },
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: CONSOLE,
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return calls;
}

type Block = { type: string; accessory?: { value: string } };
const drawn = (calls: unknown[]) => {
  const [edit, done] = calls as [
    ["updateMessage", { blocks: Block[]; text: string }],
    ["finish", SurfaceCardRendered],
  ];
  return { blocks: edit[1].blocks, text: edit[1].text, rendered: done[1] };
};

describe("a channel introduction's post in the card settle pass", () => {
  test("a post that carries the publish notice keeps it when a task started and when the rest expire", async () => {
    const publish = {
      agent_name: "Deploy",
      agent_summary: null,
      publisher_name: "Ada",
      team_name: "Platform",
    };
    const calls = await settle(
      [
        item(0, { state: "started", sessionId: SESSION }),
        item(1, { state: "expired" }),
        item(2, { state: "expired" }),
      ],
      { body: { ...claim().body, publish } },
    );
    const { blocks, text } = drawn(calls);
    expect(blocks[0]?.type).toBe("header");
    expect(text.startsWith("A new agent is published: Deploy")).toBe(true);
    expect(JSON.stringify(blocks)).toContain("Responsible team");
    expect(JSON.stringify(blocks)).toContain("How to reach it");
  });

  test("a post whose tasks are all open is left as it was posted", async () => {
    expect(await settle([item(0), item(1), item(2)])).toEqual([["skip"]]);
  });

  test("the second task started: it shows who started it and its session, and the other two keep their [Start]", async () => {
    const calls = await settle([
      item(0),
      item(1, {
        state: "started",
        sessionId: SESSION,
        starterSlackUserId: "U0STARTER",
      }),
      item(2),
    ]);
    const { blocks, rendered } = drawn(calls);
    expect(rendered).toBe("items:open,started,open");
    expect(blocks.map((block) => block.type)).toEqual([
      "section",
      "section",
      "section",
      "context",
      "section",
      "context",
      "context",
    ]);
    expect(
      blocks.flatMap((block) =>
        block.accessory === undefined ? [] : [block.accessory.value],
      ),
    ).toEqual([JSON.stringify({ p: IDS[0] }), JSON.stringify({ p: IDS[2] })]);
    expect(JSON.stringify(blocks)).toContain(
      `<${CONSOLE}/sessions/${SESSION}|`,
    );
    expect(JSON.stringify(blocks)).toContain("<@U0STARTER>");
  });

  test("a card drawn when the first task started is drawn again when the second does: its rendered mark differs", async () => {
    const first = drawn(
      await settle([
        item(0, { state: "started", sessionId: SESSION }),
        item(1),
        item(2),
      ]),
    ).rendered;
    const second = drawn(
      await settle(
        [
          item(0, { state: "started", sessionId: SESSION }),
          item(1, { state: "started", sessionId: SESSION }),
          item(2),
        ],
        { rendered: first },
      ),
    ).rendered;
    expect(first).toBe("items:started,open,open");
    expect(second).toBe("items:started,started,open");
  });

  test("a post drawn as it stands is not edited again", async () => {
    const calls = await settle(
      [
        item(0, { state: "expired" }),
        item(1, { state: "expired" }),
        item(2, { state: "expired" }),
      ],
      { rendered: "items:expired,expired,expired" },
    );
    expect(calls).toEqual([["skip"]]);
  });

  test("a day on, the tasks left open are drawn expired, the started one as it was", async () => {
    const calls = await settle([
      item(0, { state: "started", sessionId: SESSION }),
      item(1, { state: "expired" }),
      item(2, { state: "expired" }),
    ]);
    const { blocks, rendered, text } = drawn(calls);
    expect(rendered).toBe("items:started,expired,expired");
    expect(blocks.filter((block) => block.accessory !== undefined)).toEqual([]);
    expect(JSON.stringify(blocks).match(/This proposal expired/g)).toHaveLength(
      2,
    );
    expect(text).toContain("1. Task 1");
  });

  test("a task started whose session did not open yet keeps its [Start] for its starter", async () => {
    const calls = await settle([
      item(0, { state: "started", sessionId: null }),
      item(1),
      item(2),
    ]);
    expect(calls).toEqual([["skip"]]);
  });

  test("the notice the channel was owed stays last, and the introduction's words stay first", async () => {
    const { blocks } = drawn(
      await settle([item(0, { state: "expired" }), item(1), item(2)]),
    );
    expect(JSON.stringify(blocks.at(-2))).toContain(
      "The agent reads this channel.",
    );
    expect(JSON.stringify(blocks[0])).toContain("Hi, I watch this team");
  });
});
