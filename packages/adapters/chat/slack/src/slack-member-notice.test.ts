import { describe, expect, test } from "bun:test";
import type {
  MemberNoticeClaim,
  MemberNoticeOver,
  MemberNoticeSettle,
} from "@werft-ai/platform";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import {
  createSlackLastNotice,
  createSlackMemberNotices,
  slackMemberNoticeSettle,
} from "./slack-member-notice.ts";
import { slackPersonNotice } from "./slack-person-notice.ts";

const CONSOLE = "https://werft.example.invalid";

const answer = (over: Partial<SlackSendResponse>): SlackSendResponse => ({
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "1.0" },
  ...over,
});
const refusal = (error: string) => answer({ body: { ok: false, error } });

describe("what Slack's answer leaves a notice as", () => {
  test.each([
    ["a post", 1, answer({}), { status: "sent", slackTs: "1.0" }],
    [
      "a rate limit",
      1,
      answer({ httpStatus: 429, retryAfterHeader: "420", body: null }),
      { status: "pending", errorCode: "rate_limited", retryInMs: 420_000 },
    ],
    [
      "a server error that names its time",
      1,
      answer({ httpStatus: 503, retryAfterHeader: "7", body: null }),
      { status: "pending", errorCode: "http_503", retryInMs: 7_000 },
    ],
    [
      "the fifth rate limit",
      5,
      answer({ httpStatus: 429, retryAfterHeader: "1", body: null }),
      { status: "failed", errorCode: "rate_limited" },
    ],
    [
      "the fifth server error",
      5,
      answer({ httpStatus: 500, body: { ok: false, error: "fatal_error" } }),
      { status: "failed", errorCode: "fatal_error", disconnected: false },
    ],
    [
      "an answer that cannot be read",
      1,
      answer({ body: null }),
      { status: "uncertain", errorCode: "unreadable_answer" },
    ],
    [
      "a server error that says nothing",
      1,
      answer({ httpStatus: 502, body: null }),
      { status: "uncertain", errorCode: "unreadable_answer" },
    ],
    [
      "a refusal of this person alone",
      1,
      refusal("channel_not_found"),
      {
        status: "failed",
        errorCode: "channel_not_found",
        disconnected: false,
      },
    ],
  ] as [string, number, SlackSendResponse, MemberNoticeSettle][])(
    "%s",
    (_label, attempts, response, settled) => {
      expect(slackMemberNoticeSettle(attempts, response)).toEqual(settled);
    },
  );

  test("a server error with Slack's word is tried again", () => {
    expect(
      slackMemberNoticeSettle(
        1,
        answer({ httpStatus: 500, body: { ok: false, error: "fatal_error" } }),
      ),
    ).toMatchObject({ status: "pending", errorCode: "fatal_error" });
  });

  test.each(["token_revoked", "account_inactive"])(
    "%s disconnects the app",
    (error) => {
      expect(slackMemberNoticeSettle(1, refusal(error))).toEqual({
        status: "failed",
        errorCode: error,
        disconnected: true,
      });
    },
  );

  test.each(["invalid_auth", "token_expired", "not_authed"])(
    "%s ends at most this one notice",
    (error) => {
      for (const attempts of [1, 5]) {
        const settled = slackMemberNoticeSettle(attempts, refusal(error));
        expect(settled).toMatchObject({ errorCode: error });
        expect(["pending", "failed"]).toContain(settled.status);
        expect("disconnected" in settled && settled.disconnected).toBe(false);
      }
    },
  );
});

describe("the last notice of an app taken out", () => {
  const LAST: MemberNoticeClaim = {
    kind: "app_disconnected",
    facts: { by_name: "Kim" },
    notice: {
      kind: "slack_app_disconnected",
      facts: { by: { user: "u1", name: "Kim" } },
    },
    accounts: {},
    id: "last",
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    slackUserId: "U0PARK",
    locale: "en",
    attempts: 1,
  };

  test.each([
    ["is sent", async () => answer({}), "sent"],
    [
      "that must wait is not tried again",
      async () => answer({ httpStatus: 429, retryAfterHeader: "9" }),
      "failed",
    ],
    [
      "that gets no answer is left uncertain",
      () => Promise.reject(new Error("socket closed")),
      "uncertain",
    ],
  ] as [string, () => Promise<SlackSendResponse>, string][])(
    "one %s, and nothing is thrown",
    async (_label, post, status) => {
      const settled: string[] = [];
      let posts = 0;
      const send = createSlackLastNotice({
        store: {
          settle: async (_claim, result) => {
            settled.push(result.status);
            throw new Error("the database went away");
          },
        },
        slack: {
          postMessage: () => {
            posts += 1;
            return post();
          },
        },
        consoleOrigin: CONSOLE,
        logger: { warn: () => {} },
      });
      await send(LAST, "bot");
      expect([posts, settled]).toEqual([1, [status]]);
    },
  );
});

describe("a pass", () => {
  const claimOf = (id: string): MemberNoticeClaim => ({
    kind: "api_key_revoked",
    facts: { key_name: "deploy script" },
    notice: { kind: "api_key_revoked", facts: { name: "deploy script" } },
    accounts: {},
    id,
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    slackUserId: `U0${id.toUpperCase()}`,
    locale: "en",
    attempts: 1,
  });

  async function pass(
    claims: MemberNoticeClaim[],
    post: SlackBotSender["postMessage"],
    options: {
      token?: string | null;
      deadline?: number;
      overs?: MemberNoticeOver[];
      edit?: SlackBotSender["editMessage"];
    } = {},
  ) {
    const settled: [string, MemberNoticeSettle][] = [];
    const overs = [...(options.overs ?? [])];
    const redrawn: (number | null)[] = [];
    const swept = await createSlackMemberNotices({
      store: {
        collect: () => Promise.resolve(0),
        collectScopeAsks: () => Promise.reject(new Error("no such table")),
        collectMemorySecrets: () => Promise.reject(new Error("no such table")),
        claim: () => Promise.resolve(claims.shift() ?? null),
        settle: (claim, result) => {
          settled.push([claim.id, result]);
          return Promise.resolve();
        },
        claimOver: () => Promise.resolve(overs.shift() ?? null),
        settleOver: async (_over, retryInMs) => {
          redrawn.push(retryInMs);
        },
      },
      slack: {
        postMessage: post,
        editMessage: options.edit ?? (() => Promise.reject(new Error("none"))),
      },
      botToken: () =>
        Promise.resolve(options.token === undefined ? "bot" : options.token),
      consoleOrigin: CONSOLE,
      logger: { warn: () => {} },
    }).sweep({
      limit: 10,
      deadline: options.deadline ?? Number.POSITIVE_INFINITY,
    });
    return { swept, settled, redrawn };
  }

  const settledAsk = (attempts: number): MemberNoticeOver => ({
    id: "ask",
    workspaceId: "workspace-1",
    workspaceName: "Acme",
    slackAppId: "app-1",
    channelId: "D0ADA",
    slackTs: "1.0",
    locale: "en",
    attempts,
    accounts: { u1: "U0PARK" },
    notice: {
      kind: "conversation_deletion",
      facts: {
        talk: { id: "0a1b2c3d", agent: { agent: "a1", name: "Docs" } },
        hidden: "h1",
        by: { user: "u1", name: "Park" },
        reason: "other",
        at: "2026-12-25T00:00:00.000Z",
        state: "deleted",
      },
    },
  });
  const noPost = () => Promise.reject(new Error("nothing is posted"));

  test("edits the message of a deletion settled since, where it was put, to say so", async () => {
    const edits: unknown[] = [];
    const over = settledAsk(1);
    const { swept, redrawn } = await pass([], noPost, {
      overs: [over],
      edit: async (_token, input) => {
        edits.push(input);
        return answer({});
      },
    });
    expect(edits).toEqual([
      {
        channelId: "D0ADA",
        ts: "1.0",
        ...slackPersonNotice(over.notice, { ...over, consoleOrigin: CONSOLE }),
      },
    ]);
    expect(JSON.stringify(edits)).toContain("U0PARK");
    expect(redrawn).toEqual([null]);
    expect(swept).toEqual({ sent: 0, unsent: 0 });
  });

  test.each([
    ["no answer", 1, () => Promise.reject(new Error("closed")), 30_000],
    [
      "an answer that says nothing",
      2,
      async () => answer({ body: null }),
      120_000,
    ],
    [
      "a wait longer than its own",
      1,
      async () => answer({ httpStatus: 429, retryAfterHeader: "90" }),
      90_000,
    ],
    ["a failure at its last try", 5, async () => refusal("fatal_error"), null],
    [
      "a message no edit reaches",
      1,
      async () => refusal("channel_not_found"),
      null,
    ],
  ] as [string, number, () => Promise<SlackSendResponse>, number | null][])(
    "an edit met by %s waits or is given up",
    async (_label, attempts, edit, retryInMs) => {
      const { redrawn } = await pass([], noPost, {
        overs: [settledAsk(attempts)],
        edit,
      });
      expect(redrawn).toEqual([retryInMs]);
    },
  );

  test("an edit waits for the app's token", async () => {
    const { redrawn } = await pass([], noPost, {
      overs: [settledAsk(1)],
      token: null,
      edit: noPost,
    });
    expect(redrawn).toEqual([30_000]);
  });

  test("goes to the person's direct messages as the app, with no sender's name or icon", async () => {
    const posts: unknown[] = [];
    const claim = claimOf("ada");
    const { swept } = await pass([claim], (_token, input) => {
      posts.push(input);
      return Promise.resolve(answer({}));
    });
    expect(swept).toEqual({ sent: 1, unsent: 0 });
    expect(posts).toEqual([
      {
        channelId: "U0ADA",
        threadTs: "",
        ...slackPersonNotice(claim.notice, {
          ...claim,
          consoleOrigin: CONSOLE,
        }),
      },
    ]);
  });

  test("a send with no answer is left uncertain, and the next still goes", async () => {
    let calls = 0;
    const { settled } = await pass([claimOf("ada"), claimOf("bo")], () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("socket closed"))
        : Promise.resolve(answer({}));
    });
    expect(settled).toEqual([
      ["ada", { status: "uncertain", errorCode: "send_threw" }],
      ["bo", { status: "sent", slackTs: "1.0" }],
    ]);
  });

  test("one that cannot be drawn is not sent, and the next still goes", async () => {
    const undrawable = { ...claimOf("ada"), notice: null as never };
    const posted: string[] = [];
    const { settled } = await pass(
      [undrawable, claimOf("bo")],
      async (_token, { channelId }) => {
        posted.push(channelId);
        return answer({});
      },
    );
    expect(posted).toEqual(["U0BO"]);
    expect(settled.map(([id, { status }]) => [id, status])).toEqual([
      ["ada", "uncertain"],
      ["bo", "sent"],
    ]);
  });

  test("with no readable token nothing is posted, and it waits", async () => {
    let calls = 0;
    const { settled } = await pass(
      [claimOf("ada")],
      () => {
        calls += 1;
        return Promise.resolve(answer({}));
      },
      { token: null },
    );
    expect(calls).toBe(0);
    expect(settled).toMatchObject([
      ["ada", { status: "pending", errorCode: "no_bot_token" }],
    ]);
  });

  test("past the pass's deadline nothing more is taken", async () => {
    const claims = [claimOf("ada")];
    await pass(claims, () => Promise.resolve(answer({})), { deadline: 0 });
    expect(claims).toHaveLength(1);
  });
});
