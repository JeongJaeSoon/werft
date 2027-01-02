import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  codeChannelId,
  SLACK_CHANNEL_THREAD_TS,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import {
  CODE_CHANNEL_AUDIENCE_CODE,
  type CodeChannelRowAudience,
  codeChannelKeys,
  type SurfaceOutboxClaim,
  type SurfaceOutboxEntry,
  type SurfaceOutboxSettle,
  type SurfaceOutboxStore,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import {
  type CodeChannelJudged,
  createCodeChannelGate,
} from "./slack-code-channel-gate.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

const ID = codeChannelId(randomUUID());
const AUDIENCE: CodeChannelRowAudience = {
  id: ID,
  workspaceId: "ws-1",
  agentId: "agent-1",
  installationId: "install-1",
  channelId: "C0CODE",
  originChannelId: "C0ORIGIN",
  toOrigin: false,
  lastWent: null,
};
const NOW = Date.UTC(2026, 11, 26);

describe("[보안] whether everyone in the code channel is in the origin", () => {
  /** The list held of each channel, and how old it is. */
  let held: Record<string, { ids: string[] | null; ageMs: number }>;
  let says: Record<string, string[] | null>;
  let together: boolean;
  let reads: string[];
  let forgot: string[];
  let refused: string | null;
  let kinds: string;

  beforeEach(() => {
    refused = null;
    kinds = "absent";
    held = {
      C0CODE: { ids: ["U1"], ageMs: 0 },
      C0ORIGIN: { ids: ["U1"], ageMs: 0 },
    };
    says = { C0CODE: ["U1"], C0ORIGIN: ["U1"] };
    together = true;
    reads = [];
    forgot = [];
  });

  const gate = createCodeChannelGate({
    store: {
      audienceOfRow: async (id) => (id === "held-row" ? AUDIENCE : null),
      audienceOfLink: async (id) => (id === "link-2" ? AUDIENCE : null),
      allInOrigin: async () => together,
    },
    lists: {
      cached: async (_installation, channelId) => {
        const list = held[channelId];
        return {
          memberIds: list?.ids ?? null,
          fetchedAt: list === undefined ? null : new Date(NOW - list.ageMs),
          checkedAt: new Date(NOW),
          invalidatedAt: null,
        } as never;
      },
      forget: async (_installation, channelId) => {
        forgot.push(channelId);
        delete held[channelId];
      },
    },
    fill: async ({ channelId }) => {
      reads.push(channelId);
      const ids = says[channelId];
      if (ids === undefined) throw new Error("Slack did not answer");
      held[channelId] = { ids, ageMs: 0 };
    },
    refused: ({ channelId }) => channelId === refused,
    readKinds: async () => kinds,
    logger: { warn() {} },
  });

  test("is judged by who is there now", async () => {
    expect(await gate.ofLink("link-2")).toBe("yes");
    together = false;
    expect(await gate.ofLink("link-2")).toBe("no");
    expect(await gate.ofRow("held-row")).toEqual({
      audience: AUDIENCE,
      may: "no",
    });
    expect(reads).toEqual([]);
  });

  test("a list from a while ago is read again first: the event of a join may be late", async () => {
    held.C0CODE = { ids: ["U1"], ageMs: 10_000 };
    expect(await gate.ofLink("link-2")).toBe("yes");
    expect([forgot, reads]).toEqual([["C0CODE"], ["C0CODE"]]);
  });

  test("is not known when Slack does not say", async () => {
    held = {};
    says = { C0CODE: null, C0ORIGIN: ["U1"] };
    expect(await gate.ofLink("link-2")).toBe("unknown");
    held = {};
    says = {};
    expect(await gate.ofLink("link-2")).toBe("unknown");
  });

  test.each(["C0CODE", "C0ORIGIN"])(
    "is refused when Slack will not say of %s until a person puts the app right",
    async (channelId) => {
      held = {};
      says = { C0CODE: ["U1"], C0ORIGIN: ["U1"], [channelId]: null };
      refused = channelId;
      expect(await gate.ofLink("link-2")).toBe("refused");
    },
  );

  test("someone not in the origin whose kind Slack did not say is not known", async () => {
    together = false;
    kinds = "unknown";
    expect(await gate.ofLink("link-2")).toBe("unknown");
    together = true;
    expect(await gate.ofLink("link-2")).toBe("yes");
  });

  test("no other row or link is asked about", async () => {
    together = false;
    expect(await gate.ofRow("any-row")).toBeNull();
    expect(await gate.ofLink("link-1")).toBeNull();
  });
});

describe("[보안] words of work moved to a code channel, as they are about to go", () => {
  async function drain(
    may: CodeChannelJudged | null,
    over: Partial<SurfaceOutboxClaim> = {},
    toOrigin = false,
  ) {
    const settlements: SurfaceOutboxSettle[] = [];
    const posted: string[] = [];
    const enqueued: SurfaceOutboxEntry[] = [];
    const claimed = {
      id: "row-1",
      claimToken: randomUUID(),
      attempts: 1,
      workspaceId: "ws-1",
      agentId: "agent-1",
      appId: "app-1",
      installationId: "install-1",
      kind: "reply",
      channelId: toOrigin ? "C0ORIGIN" : "C0CODE",
      threadTs: toOrigin ? "900.1" : SLACK_CHANNEL_THREAD_TS,
      surfaceUserId: null,
      sessionId: randomUUID(),
      sessionLinkId: "link-2",
      body: { text: "the private plan", locale: "en" },
      dedupeKey: "reply:link-2:1",
      ...over,
    } as SurfaceOutboxClaim;
    const batches = [[claimed], []];
    const send = async (input: Parameters<RowDelivery["direct"]>[0]) => {
      posted.push(input.row.body.text);
      return { kind: "sent" as const, ref: "901.1" };
    };
    const none = async () => [];
    const outbox = {
      enqueue: async (entry: SurfaceOutboxEntry) => {
        enqueued.push(entry);
        return "enqueued";
      },
      readerLocale: async () => null,
      advanceAnswered: async () => 0,
      closeFinishedLinks: async () => 0,
      closeOverdueHeld: async () => 0,
      unpostedInstructions: none,
      unmirroredInputs: none,
      unansweredTurns: none,
      afterTurnReplies: none,
      unpromptedRequests: none,
      expireSending: none,
      closeUnaddressed: none,
      untoldUncertain: none,
      claim: async () => batches.shift() ?? [],
      beginSend: async () => true,
      settle: async (_fence: unknown, outcome: SurfaceOutboxSettle) => {
        settlements.push(outcome);
        return true;
      },
    } as unknown as SurfaceOutboxStore;
    await drainSlackOutbox({
      outbox,
      slack: {} as Parameters<typeof drainSlackOutbox>[0]["slack"],
      botToken: async () => "bot",
      delivery: {
        direct: send,
        notifiable: { notify: send },
        approvable: { requestDecision: send },
      } as unknown as RowDelivery,
      sharingOf: async () => "internal",
      codeChannels: {
        ofRow: async () =>
          may === null ? null : { audience: { ...AUDIENCE, toOrigin }, may },
        ofLink: async () => may,
      },
      logger: { info() {}, warn() {} },
      consoleOrigin: "https://werft.example",
      batchSize: 10,
      leaseMs: 30_000,
      deadline: 1_000,
      now: () => 0,
    });
    return { settlements, posted, enqueued, claimed };
  }

  test("go while everyone there is in both, and where no code channel is", async () => {
    for (const may of ["yes", null] as const) {
      const sent = await drain(may);
      expect(sent.posted).toEqual(["the private plan"]);
      expect(sent.enqueued).toEqual([]);
    }
  });

  test("are not posted otherwise: the place is told why, with the web's link and not one word", async () => {
    for (const toOrigin of [false, true]) {
      const sent = await drain("no", {}, toOrigin);
      expect(sent.posted).toEqual([]);
      expect(sent.settlements).toEqual([
        { status: "failed", errorCode: CODE_CHANNEL_AUDIENCE_CODE },
      ]);
      expect(sent.enqueued).toEqual([
        expect.objectContaining({
          kind: "failure_notice",
          channelId: sent.claimed.channelId,
          threadTs: sent.claimed.threadTs,
          sessionId: null,
          body: {
            ...slackNoticeSaid("en", {
              message: toOrigin ? "codeChannelHeldInThread" : "codeChannelHeld",
            }),
            locale: "en",
            link_url: `https://werft.example/sessions/${sent.claimed.sessionId}`,
          },
          dedupeKey: codeChannelKeys.held(
            { ...AUDIENCE, toOrigin },
            "reply:link-2:1",
          ),
        }),
      ]);
      expect(JSON.stringify(sent.enqueued)).not.toContain("private plan");
    }
  });

  test("an approval's card is held the same", async () => {
    const sent = await drain("no", {
      kind: "input_notice",
      dedupeKey: "prompt:link-2:req-1",
    });
    expect(sent.posted).toEqual([]);
    expect(sent.enqueued).toHaveLength(1);
  });

  test("what a person's own session posts is said nothing of there: they are told alone", async () => {
    const sent = await drain("no", {
      kind: "thread_post",
      sessionLinkId: null,
      dedupeKey: "thread_post:x",
    });
    expect([sent.posted, sent.enqueued]).toEqual([[], []]);
    expect(sent.settlements).toEqual([
      { status: "failed", errorCode: CODE_CHANNEL_AUDIENCE_CODE },
    ]);
  });

  test("a progress message not shown is said nothing of", async () => {
    const sent = await drain("no", {
      kind: "progress",
      dedupeKey: "progress:link-2:0:running:1",
      body: { text: "now", progress: { stage: "running", note: null } },
    });
    expect([sent.posted, sent.enqueued]).toEqual([[], []]);
  });

  test("while Slack does not say who is there they wait, then are given up", async () => {
    const first = await drain("unknown");
    expect(first.posted).toEqual([]);
    expect(first.settlements).toMatchObject([
      { status: "pending", errorCode: CODE_CHANNEL_AUDIENCE_CODE },
    ]);
    const last = await drain("unknown", { attempts: SLACK_SEND_MAX_ATTEMPTS });
    expect(last.posted).toEqual([]);
    expect(last.settlements).toMatchObject([{ status: "failed" }]);
    expect(last.enqueued).toHaveLength(1);
  });
});
