import { describe, expect, test } from "bun:test";
import type {
  AccountAskDue,
  AccountAskStanding,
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
  ...over,
});

const FREE: AccountAskStanding = {
  place: "internal",
  guests: "absent",
  reviewAll: false,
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
  } = {},
) {
  const steps: string[] = [];
  const cards: SurfaceOutboxEntry[] = [];
  const asked = async () => {
    if (given.slackDown) throw new Error("slack is down");
    return "absent" as const;
  };
  const result = await createSlackAccountAskPass({
    store: {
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
      undone: async () => given.undone ?? [],
    },
    guests: { guestsIn: asked },
    sharing: { sharingOf: async () => (await asked(), null) },
    outbox: {
      enqueue: async (entry) => {
        given.enqueue?.(entry);
        steps.push("card");
        cards.push(entry);
        return "enqueued";
      },
    },
    carryOut: async () => {
      steps.push("carryOut");
    },
    connectUrl: "https://app.example/settings/linked-accounts",
    logger: { warn: () => {} },
  })({ limit: 10, deadline: Date.now() + 60_000 });
  return { steps, cards, result };
}

describe("asking a turn's requester about their own account", () => {
  test("the card goes to them alone, before the question opens", async () => {
    const due = need();
    const { steps, cards } = await pass({ due: [due] });
    expect(steps).toEqual(["card", "opened:allow,review,decline"]);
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

  test.each([
    ["a guest is there", { guests: "present" }, "게스트가 있는 채널이라"],
    ["guests are unknown", { guests: "unknown" }, "확인하지 못해서"],
    ["the workspace asks for it", { reviewAll: true }, "워크스페이스 설정"],
  ] as const)("offers no [allow] where %s", async (_name, now, why) => {
    const { steps, cards } = await pass({ now });
    expect(steps).toEqual(["card", "opened:review,decline"]);
    expect(cards[0]?.body.text).toContain(why);
  });

  test("asks to connect the server first when there is no account of it", async () => {
    const { steps, cards } = await pass({ now: { connected: false } });
    expect(steps).toEqual(["card", "opened:decline"]);
    expect(JSON.stringify(cards[0]?.body.blocks)).toContain(
      "https://app.example/settings/linked-accounts",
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
    expect(steps).toEqual(["card", "opened:decline"]);
  });

  test("one who declined in the thread is told so alone, and not asked", async () => {
    const { steps, cards } = await pass({ now: { chosen: "decline" } });
    expect(steps).toEqual(["card", "drop"]);
    expect(cards[0]).toMatchObject({
      kind: "notice",
      surfaceUserId: "U0ASKED",
    });
    expect(cards[0]?.body.blocks).toBeUndefined();
    expect(cards[0]?.body.text).toContain("쓰지 않기로 했어요");
  });

  test.each([
    ["another organization shares the channel", { place: "external" }],
    ["the turn was stopped or the server is off", { askable: false }],
  ] as const)("asks nobody when %s", async (_name, now) => {
    const { steps } = await pass({ now });
    expect(steps).toEqual(["drop"]);
  });

  test("waits for Slack to say who shares the channel, and gives up in time", async () => {
    const now = { place: "unconfirmed" } as const;
    expect((await pass({ now })).steps).toEqual([]);
    const late = [need({ waitedMs: 11 * 60_000 })];
    expect((await pass({ now, due: late })).steps).toEqual(["drop"]);
  });

  test("Slack not answering leaves what is kept to decide by", async () => {
    const { steps } = await pass({
      slackDown: true,
      now: { guests: "unknown" },
    });
    expect(steps).toEqual(["card", "opened:review,decline"]);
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
    expect(steps).toEqual(["card", "opened:allow,review,decline", "carryOut"]);
    expect(result).toEqual({ asked: 1, carriedOut: 1 });
  });
});
