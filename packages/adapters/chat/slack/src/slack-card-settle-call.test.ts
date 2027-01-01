import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
} from "@werft-ai/platform";
import { settleSlackCards } from "./slack-card-settle.ts";

// A sent call to a request, once the settle pass takes it up.

const TS = "1700000000.000300";

const claimOf = (channelId: string): SurfaceCardClaim => ({
  id: crypto.randomUUID(),
  claimToken: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  appId: "slack-app-1",
  sessionId: crypto.randomUUID(),
  channelId,
  messageTs: TS,
  dedupeKey: `approval_wait:7:first:${crypto.randomUUID()}`,
  body: { text: "waiting", locale: "ko", called: true },
  kind: channelId.startsWith("U") ? "approval_dm" : "failure_notice",
  surfaceUserId: null,
  rendered: null,
  uncertainRev: 0,
  uncertain: false,
  inherited: false,
  attempts: 0,
  aiLabel: { requestedBy: null },
});

/** What one pass over the call does to its message, and how it leaves it. */
async function settleWith(
  channelId: string,
  waits: boolean,
  more: Partial<SurfaceCardClaim["body"]> = {},
) {
  const calls: unknown[][] = [];
  const claim = claimOf(channelId);
  const batches = [[{ ...claim, body: { ...claim.body, ...more } }], []];
  const did = async (name: string, input?: unknown) => {
    calls.push([name, input]);
    return true;
  };
  await settleSlackCards({
    store: {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => batches.shift() ?? [],
      turnWaits: async () => waits,
      standing: async () => ({ standing: "over" }),
      beginSend: async () => new Date(0),
      finish: () => did("finish"),
      skip: () => did("skip"),
      defer: () => did("defer"),
    } as unknown as SurfaceCardSettleStore,
    slack: {
      updateMessage: async (_token: string, input: unknown) => {
        await did("updateMessage", input);
      },
      removeMessage: async (_token: string, input: unknown) => {
        await did("removeMessage", input);
      },
      openDirectMessage: async (_token: string, user: string) =>
        `D${user.slice(1)}`,
    } as never,
    botToken: async () => "test-credential",
    logger: { info: () => {}, warn: () => {} },
    batchSize: 10,
    deadline: 1_000,
    now: () => 0,
  });
  return calls;
}

test("a call is left as it is while its request waits", async () => {
  for (const channelId of ["C0ROOM1", "U0ADMIN"]) {
    expect(await settleWith(channelId, true)).toEqual([["skip", undefined]]);
  }
});

test("a DM on a private channel's work is left to a pass that can ask who is in it", async () => {
  const member_of = {
    user_id: crypto.randomUUID(),
    channels: [{ agent_id: crypto.randomUUID(), channel_id: "C0ROOM1" }],
  };
  expect(await settleWith("U0ADMIN", false, { member_of })).toEqual([
    ["defer", undefined],
  ]);
});

test("once the request waits no more the thread's call is taken down, and a DM says no answer is needed, with no button", async () => {
  expect(await settleWith("C0ROOM1", false)).toEqual([
    ["removeMessage", { channelId: "C0ROOM1", ts: TS }],
    ["finish", undefined],
  ]);
  const [[method, edit] = [], finish] = await settleWith("U0ADMIN", false);
  expect(method).toBe("updateMessage");
  expect(edit).toMatchObject({
    channelId: "D0ADMIN",
    ts: TS,
    text: SLACK_NOTICE_MESSAGES.ko.approvalCallOver,
  });
  expect(JSON.stringify(edit)).not.toContain("button");
  expect(finish).toEqual(["finish", undefined]);
});
