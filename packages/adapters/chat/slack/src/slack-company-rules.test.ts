import { describe, expect, test } from "bun:test";
import type {
  HandoffLine,
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfaceOutboxClaim,
  SurfaceOutboxKind,
} from "@werft-ai/platform";
import { SecretFilterError } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { createRowDelivery } from "./outbox-delivery.ts";
import { settleSlackCards } from "./slack-card-settle.ts";
import { createRoutineProposalViewPress } from "./slack-routine-proposal-window.ts";
import {
  handoffLineByRules,
  type SlackCompanyRules,
  slackRowByRules,
} from "./slack-secret-mask.ts";

const KEY = "사번-1234";
const PERSONAL = "1700000000";
const RULES = companyRules(
  { name: "사번", regex: /사번-\d{4}/g },
  // As wide as a customer's number gets: it matches the times of Slack too.
  { name: "고객 번호", regex: /\d{10}/g, blocksPush: false },
);
const asked: unknown[] = [];
const company: SlackCompanyRules = {
  rulesOf: async (owner) => {
    asked.push(owner);
    return RULES;
  },
};
const broken: SlackCompanyRules = {
  rulesOf: async () => ({
    names: new Set(),
    find: () => Promise.reject(new Error("no search")),
  }),
};

const rowOf = (
  kind: SurfaceOutboxKind,
  body: SurfaceOutboxClaim["body"],
): SurfaceOutboxClaim => ({
  id: "row-1",
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "installation-1",
  kind,
  channelId: "C0ROOM",
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: { locale: "ko", ...body },
  dedupeKey: "row:1",
});

async function posted(row: SurfaceOutboxClaim, by = company) {
  const posts: { threadTs: string }[] = [];
  let begun = false;
  const outcome = await createRowDelivery({
    slack: {
      postMessage: async (_token: string, post: { threadTs: string }) => {
        posts.push(post);
        return {
          httpStatus: 200,
          retryAfterHeader: null,
          body: { ok: true, ts: "1700000000.000200" },
        };
      },
    } as never,
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
    company: by,
  })
    .direct({
      row,
      attempts: 1,
      begin: async () => {
        begun = true;
        return true;
      },
    })
    .catch((error: unknown) => error);
  return { outcome, posts, begun };
}

describe("a post goes out by its workspace's rules", () => {
  test("with what any of them finds hidden, in the thread it was for", async () => {
    asked.length = 0;
    const { posts } = await posted(
      rowOf("reply", { text: `${KEY} 그리고 ${PERSONAL}` }),
    );
    const said = JSON.stringify(posts);
    expect(said).toContain("[가린 값: 사번] 그리고 [가린 값: 고객 번호]");
    expect(said).not.toContain(KEY);
    expect(posts[0]?.threadTs).toBe("1700000000.000100");
    expect(asked).toEqual([{ workspaceId: "ws-1" }]);
  });

  test("a line of handed-on work with what the agents wrote hidden before it is cut", async () => {
    const line = {
      giverName: "가",
      askerName: null,
      works: [
        {
          id: PERSONAL,
          title: KEY,
          messages: [
            { kind: "request", text: `${KEY} ${PERSONAL}` },
            { kind: "answer", text: null },
          ],
        },
      ],
    } as unknown as HandoffLine;
    expect(await handoffLineByRules(company, "ws-1", line)).toEqual({
      ...line,
      works: [
        {
          id: PERSONAL,
          title: "[가린 값: 사번]",
          messages: [
            {
              kind: "request",
              text: "[가린 값: 사번] [가린 값: 고객 번호]",
            },
            { kind: "answer", text: null },
          ],
        },
      ],
    } as never);
    expect(await handoffLineByRules(undefined, "ws-1", line)).toBe(line);
    await expect(handoffLineByRules(broken, "ws-1", line)).rejects.toThrow(
      SecretFilterError,
    );
  });

  test("a person's own words as they wrote them", async () => {
    const own = rowOf("instruction", { text: KEY });
    expect(await slackRowByRules(company, own)).toBe(own);
  });

  test("not at all while they cannot check it", async () => {
    const { outcome, posts, begun } = await posted(
      rowOf("reply", { text: "글" }),
      broken,
    );
    expect(outcome).toBeInstanceOf(SecretFilterError);
    expect({ posts, begun }).toEqual({ posts: [], begun: false });
  });

  test("a request that waits shows what the rules that let a push by find", async () => {
    const { body } = await slackRowByRules(
      company,
      rowOf("input_notice", { text: `${KEY} 그리고 ${PERSONAL}` }),
    );
    expect(body.text).toBe(`[가린 값: 사번] 그리고 ${PERSONAL}`);
  });

  test("every part with words, and none that Werft or Slack reads back", async () => {
    const { body } = await slackRowByRules(
      company,
      rowOf("channel_introduction", {
        text: PERSONAL,
        blocks: [
          {
            type: PERSONAL,
            block_id: PERSONAL,
            text: { type: "mrkdwn", text: PERSONAL },
          },
        ],
        held_from_ts: PERSONAL,
        looked_at: [PERSONAL],
        proposals: [
          { proposal_id: PERSONAL, title: PERSONAL, goal: null, revision: 3 },
        ],
      } as never),
    );
    const hidden = "[가린 값: 고객 번호]";
    expect(body as unknown).toEqual({
      locale: "ko",
      text: hidden,
      blocks: [
        {
          type: PERSONAL,
          block_id: PERSONAL,
          text: { type: "mrkdwn", text: hidden },
        },
      ],
      held_from_ts: PERSONAL,
      looked_at: [PERSONAL],
      proposals: [
        { proposal_id: PERSONAL, title: hidden, goal: null, revision: 3 },
      ],
    });
  });
});

test("a card of a routine or of an address hides its words, and keeps whom and where it is about", async () => {
  const words = { name: KEY, instructions: PERSONAL, time_zone: PERSONAL };
  const { body } = await slackRowByRules(
    company,
    rowOf("routine_notice", {
      text: "",
      routine_card: {
        id: PERSONAL,
        act: "change",
        before: null,
        after: words,
        done: { by: PERSONAL },
      },
      address_ask: { host: PERSONAL, port: 443, why: PERSONAL },
      connects: { account: "own", again: false, server: PERSONAL },
    } as never),
  );
  const hidden = "[가린 값: 고객 번호]";
  expect(body as unknown).toMatchObject({
    routine_card: {
      id: PERSONAL,
      after: {
        name: "[가린 값: 사번]",
        instructions: hidden,
        time_zone: PERSONAL,
      },
      done: { by: PERSONAL },
    },
    address_ask: { host: PERSONAL, port: 443, why: hidden },
    connects: { account: "own", server: hidden },
  });
});

describe("the window of a routine's proposal", () => {
  const press = async (by: SlackCompanyRules) => {
    const views: string[] = [];
    const deferred: Promise<void>[] = [];
    const outcomes: string[] = [];
    const pressed = createRoutineProposalViewPress(
      {
        ok: (result: string) => result,
        defer: (run: () => Promise<void>) => {
          deferred.push(run());
        },
        botToken: async () => crypto.randomUUID(),
        localeOf: async () => "ko",
        failed: () => {},
        handled: (_agent: string, outcome: unknown) => {
          outcomes.push(String(outcome));
        },
      } as unknown as Parameters<typeof createRoutineProposalViewPress>[0],
      {
        routineDrafts: {
          view: async () =>
            ({
              status: "open",
              postsAt: { kind: "channel" },
              card: {
                text: PERSONAL,
                draft: {
                  id: crypto.randomUUID(),
                  name: KEY,
                  instructions: `${KEY} 그리고 ${PERSONAL}`,
                  schedule: { kind: "daily", time: "09:00" },
                  time_zone: "Asia/Seoul",
                  next_run_at: "2027-01-05T00:00:00.000Z",
                  thread_ts: null,
                  on_count: 0,
                  runs_within_day: 1,
                  run_token_max: null,
                },
              },
            }) as never,
        },
        company: by,
        connectUrl: "https://werft.example/connect",
        slack: {
          openView: async () => ({ viewId: "V1" }),
          updateView: async (_token: string, { view }: { view: unknown }) => {
            views.push(JSON.stringify(view));
          },
        } as never,
        channelLeftFor: async () => false,
      },
    );
    await pressed(
      "agent-1",
      { workspaceId: "ws-1", slackAppId: "sa", appId: "A1" } as never,
      {
        trigger_id: "trigger",
        team: { id: "T1" },
        user: { id: "U0PRESSER" },
        channel: { id: "C1" },
        message: { ts: "200.000001" },
      } as never,
      JSON.stringify({ p: crypto.randomUUID() }),
    );
    await Promise.all(deferred);
    return { views: views.join("\n"), outcomes };
  };

  test("shows its words with what any rule finds hidden", async () => {
    asked.length = 0;
    const { views, outcomes } = await press(company);
    expect(outcomes).toEqual(["routine_proposal_view:open"]);
    expect(views).toContain("[가린 값: 사번] 그리고 [가린 값: 고객 번호]");
    expect(views).not.toContain(KEY);
    expect(views).not.toContain(PERSONAL);
    expect(asked).toEqual([{ workspaceId: "ws-1" }]);
  });

  test("shows none of them while the rules cannot check them", async () => {
    const { views, outcomes } = await press(broken);
    expect(outcomes).toEqual(["routine_proposal_view:unavailable"]);
    expect(views).not.toContain(KEY);
  });
});

describe("a card is drawn again by its workspace's rules", () => {
  const words = `${KEY} 그리고 ${PERSONAL}`;
  async function redrawn(over: Partial<SurfaceCardClaim>, by = company) {
    const texts: string[] = [];
    const claim: SurfaceCardClaim = {
      id: crypto.randomUUID(),
      claimToken: crypto.randomUUID(),
      workspaceId: "ws-1",
      appId: "app-1",
      sessionId: "session-1",
      channelId: "C0ROOM",
      messageTs: "1700000000.000300",
      dedupeKey: "prompt:1",
      body: { locale: "ko", text: words },
      rendered: null,
      uncertainRev: 0,
      uncertain: false,
      inherited: false,
      attempts: 0,
      kind: "input_notice",
      surfaceUserId: null,
      ...over,
    };
    const batches = [[claim], []];
    await settleSlackCards({
      store: {
        expireInflight: async () => 0,
        markDue: async () => 0,
        claim: async () => batches.shift() ?? [],
        proposal: async () => ({
          state: "expired",
          sessionId: null,
          starterSlackUserId: null,
        }),
        turnWaits: async () => true,
        beginSend: async () => new Date(0),
        finish: async () => true,
        skip: async () => true,
        uncertain: async () => {},
        defer: async () => true,
        abandon: async () => true,
      } as unknown as SurfaceCardSettleStore,
      slack: {
        updateMessage: async (_token: string, card: { text: string }) => {
          texts.push(card.text);
        },
      } as never,
      botToken: async () => crypto.randomUUID(),
      logger: { info: () => {}, warn: () => {} },
      consoleOrigin: null,
      company: by,
      foot: () => Promise.resolve({ rendered: "foot:", foot: null }),
      batchSize: 10,
      deadline: 1_000,
      now: () => 0,
    });
    return texts.join("\n");
  }

  test("one that waits as it was posted, one that closed by all of them", async () => {
    expect(await redrawn({ detached: true })).toContain(
      `[가린 값: 사번] 그리고 ${PERSONAL}`,
    );
    for (const over of [
      { dedupeKey: "task_proposal:1", kind: "task_proposal" },
      { kind: "reply" },
    ] as const) {
      expect(await redrawn(over)).toContain(
        "[가린 값: 사번] 그리고 [가린 값: 고객 번호]",
      );
    }
  });

  test("not at all while they cannot check it", async () => {
    expect(
      await redrawn(
        { dedupeKey: "task_proposal:1", kind: "task_proposal" },
        broken,
      ),
    ).toBe("");
  });
});
