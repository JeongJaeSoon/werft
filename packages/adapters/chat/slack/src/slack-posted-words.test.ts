import { expect, test } from "bun:test";
import type {
  SurfaceOutboxClaim,
  SurfaceOutboxKind,
  SurfacePostedWords,
} from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

const row = (kind: SurfaceOutboxKind, text: string): SurfaceOutboxClaim => ({
  id: "row-1",
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind,
  channelId: "D0ADA",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: { text },
  dedupeKey: `${kind}:1`,
  conversationTurnId: null,
});

function delivery(keepWords: SurfacePostedWords["keepWords"]) {
  const steps: string[] = [];
  const answered = async (_token: string, input: { text: string }) => {
    steps.push(`posted ${JSON.stringify(input)}`);
    return {
      httpStatus: 200,
      retryAfterHeader: null,
      body: { ok: true, ts: "1700000000.000200" },
    };
  };
  const { direct } = createRowDelivery({
    slack: {
      postMessage: answered,
      postEphemeral: answered,
      userImage: async () => null,
    },
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
    words: {
      async keepWords(of, post) {
        steps.push(`kept ${JSON.stringify(post)}`);
        await keepWords(of, post);
      },
    },
  });
  return {
    steps,
    deliver: (of: SurfaceOutboxClaim, attempts = 1) =>
      direct({
        row: of,
        attempts,
        begin: async () => ({ agentName: "Notes", taskTitle: null }),
      }),
  };
}

test.each(["reply", "progress", "thread_post", "routine_notice"] as const)(
  "[보안] what a %s shows is kept as it goes out, and before it",
  async (kind) => {
    const { steps, deliver } = delivery(async () => {});
    const sent = await deliver(row(kind, "# see https:**/**/a.example/x"));
    expect(sent.kind).toBe("sent");
    expect(steps.map((step) => step.split(" ")[0])).toEqual(["kept", "posted"]);
    if (kind === "reply") expect(steps[0]).toContain("https://a.example/x");
  },
);

test("[보안] and what a post shows once Slack refuses its first blocks", async () => {
  let kept: readonly unknown[] = [];
  const posted: unknown[][] = [];
  const { direct } = createRowDelivery({
    slack: {
      postMessage: async (
        _token: string,
        { blocks }: { blocks?: unknown[] },
      ) => {
        posted.push(blocks ?? []);
        return {
          httpStatus: 200,
          retryAfterHeader: null,
          body:
            posted.length === 1
              ? { ok: false, error: "invalid_blocks" }
              : { ok: true, ts: "1700000000.000200" },
        };
      },
    } as never,
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
    words: {
      async keepWords(_, post) {
        kept = post.blocks;
      },
    },
  });
  const now = "reading a.example/x";
  const note = { plan: null, now, changed: null, learned: null };
  await direct({
    row: {
      ...row("progress", now),
      body: {
        text: now,
        progress: { stage: "running", note: { ...note, blockedOn: null } },
      } as SurfaceOutboxClaim["body"],
    },
    attempts: 1,
    begin: async () => ({ agentName: "Notes", taskTitle: null }),
  });
  expect(posted).toHaveLength(2);
  expect(posted[1]).not.toEqual(posted[0]);
  for (const block of posted.flat()) expect(kept).toContainEqual(block);
});

test("[보안] a post whose words are not kept is not sent, and is tried again", async () => {
  const { steps, deliver } = delivery(async () => {
    throw new Error("the database is away");
  });
  const reply = row("reply", "see https://a.example/x");
  expect(await deliver(reply)).toMatchObject({
    kind: "retry",
    code: "words_not_kept",
  });
  expect(await deliver(reply, SLACK_SEND_MAX_ATTEMPTS)).toEqual({
    kind: "failed",
    code: "words_not_kept",
  });
  expect(steps.filter((step) => step.startsWith("posted"))).toEqual([]);
});

test.each(["instruction", "input_mirror"] as const)(
  "a person's own words, in a %s, are not the assistant's",
  async (kind) => {
    const { steps, deliver } = delivery(async () => {});
    expect((await deliver(row(kind, "https://a.example/x"))).kind).toBe("sent");
    expect(steps.map((step) => step.split(" ")[0])).toEqual(["posted"]);
  },
);
