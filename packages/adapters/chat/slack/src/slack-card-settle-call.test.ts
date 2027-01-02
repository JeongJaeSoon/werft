import { expect, test } from "bun:test";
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
  body: {
    text: "waiting",
    locale: "ko",
    called: true,
    person_notice: {
      to: crypto.randomUUID(),
      said: {
        kind: "approval_waiting",
        facts: {
          state: "waiting",
          agent: { agent: "a1", name: "배포 지기" },
          session: { session: "s1", title: "결제 오류", opens: true },
          channel: null,
          at: "2026-12-25T00:00:00.000Z",
        },
      },
    },
  },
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
  row: Partial<SurfaceCardClaim> = {},
) {
  const calls: unknown[][] = [];
  const claim = { ...claimOf(channelId), ...row };
  // Only the message that calls a person to a request says so.
  const { called: _, ...rest } = claim.body;
  const base = more.tells ? rest : claim.body;
  const batches = [[{ ...claim, body: { ...base, ...more } }], []];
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
    consoleOrigin: "https://console.example",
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

test("the notice of an ended session still links it when it is drawn again", async () => {
  const session = crypto.randomUUID();
  const calls = await settleWith(
    "U0ADMIN",
    false,
    {
      tells: "ending.closed",
      person_notice: {
        to: crypto.randomUUID(),
        said: {
          kind: "session_ended",
          facts: {
            as: "requester",
            agent: { agent: "a1", name: "배포 지기" },
            session: { session, title: null, opens: true },
            cause: "closed",
            work: ["push"],
            urls: [],
            at: "2026-12-25T00:00:00.000Z",
          },
        },
      },
    },
    {
      dedupeKey: `session_ending:${session}`,
      rendered: "said:ending.closed",
      inherited: true,
    },
  );
  const edit = calls.find(([method]) => method === "updateMessage");
  expect(JSON.stringify(edit)).toContain(
    `https://console.example/sessions/${session}`,
  );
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
  });
  const said = JSON.stringify(edit);
  expect(said).toContain("이제 답하지 않아도 됩니다");
  expect(said).toContain("배포 지기");
  // Nothing to press or open, and nothing of the work any more.
  expect(said).not.toMatch(/button|"url"|결제 오류/);
  expect(finish).toEqual(["finish", undefined]);
});
