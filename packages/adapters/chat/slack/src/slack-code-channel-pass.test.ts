import { beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CODE_CHANNEL_REFUSAL_NOTICE,
  CODE_CHANNEL_REFUSALS,
  codeChannelId,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  type CodeChannelEndTold,
  type CodeChannelPullRequest,
  type CodeChannelToEnd,
  type CodeChannelToOpen,
  type CodeChannelToShut,
  type CodeChannelToTell,
  type CodeChannelUnsaid,
  codeChannelKeys,
  type SurfaceOutboxEntry,
} from "@werft-ai/platform";
import { createSlackCodeChannelApi } from "./slack-code-channel-api.ts";
import {
  createSlackCodeChannelPass,
  nameOf,
} from "./slack-code-channel-pass.ts";
import { SlackApiError, type SlackBotApi } from "./slack-config-api.ts";
import type { SlackNoticeRecord } from "./slack-notice-sink.ts";

type SlackChannelPlace = Awaited<
  ReturnType<NonNullable<SlackBotApi["channelPlace"]>>
>;

const ID = codeChannelId(randomUUID());
const SESSION = randomUUID();
const PLACE = {
  id: ID,
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  slackAppId: randomUUID(),
  installationId: randomUUID(),
  teamId: "T1",
  sessionId: SESSION,
  originChannelId: "C0ORIGIN",
  originThreadTs: "900.000100",
  requestedSlackUserId: "U0ASKER",
  locale: "en" as const,
};
const PUBLIC: SlackChannelPlace = {
  kind: "public_channel",
  sharing: "internal",
  organizations: [],
};
const PRIVATE: SlackChannelPlace = { ...PUBLIC, kind: "private_channel" };

const refused = (method: string, code: string) =>
  new SlackApiError(method, code, true);

let toOpen: CodeChannelToOpen[];
let toTell: CodeChannelToTell[];
let toEnd: CodeChannelToEnd[];
let pulls: CodeChannelPullRequest[];
let places: Record<string, SlackChannelPlace | Error>;
let fails: Record<string, Error>;
let told: CodeChannelEndTold;
let result: boolean;
let unsaid: CodeChannelUnsaid;
/** What the last look at the channel's lines of handed-on work comes to. */
let lastEdits: "waiting" | "done" | Error;
let mayShow: "yes" | "no" | "unknown";
let sharing: "internal" | "external" | null;
let mayTell: "yes" | "no" | "unknown";
let moves: "moved" | "gone" | "hidden";
let toShut: CodeChannelToShut[];
let warned: unknown[][];
let token: string | null;
/** What was done, in order: the store's steps and the calls to Slack. */
let did: unknown[][];
let queued: SurfaceOutboxEntry[];
let notices: SlackNoticeRecord[];

beforeEach(() => {
  toOpen = [];
  toTell = [];
  toEnd = [];
  pulls = [];
  places = { C0ORIGIN: PUBLIC, C0CODE: PUBLIC };
  fails = {};
  told = "none";
  result = true;
  unsaid = { result: null, pullRequest: null };
  lastEdits = "done";
  mayShow = "yes";
  sharing = "internal";
  mayTell = "yes";
  moves = "moved";
  toShut = [];
  warned = [];
  token = "token";
  did = [];
  queued = [];
  notices = [];
});

function step<T>(name: string, answer: T) {
  return async (...args: unknown[]): Promise<T> => {
    did.push([name, ...args]);
    const failure = fails[name];
    if (failure !== undefined) throw failure;
    return answer;
  };
}

const run = () =>
  createSlackCodeChannelPass({
    store: {
      toOpen: async () => toOpen,
      toTell: async () => toTell,
      toEnd: async () => toEnd,
      pullRequestsToShow: async () => pulls,
      markEnded: async () => 0,
      endTold: async () => told,
      queueResult: async () => {
        did.push(["queueResult"]);
        return result;
      },
      unsaidOfEnd: async () => unsaid,
      move: async (...args: unknown[]) => {
        did.push(["move", ...args]);
        return moves;
      },
      opened: step("opened", undefined),
      refuse: step("refuse", undefined),
      retry: step("retry", undefined),
      told: step("told", undefined),
      archived: step("archived", undefined),
      toShut: () => Promise.resolve(toShut),
      shut: step("shut", undefined),
      pullRequestShown: step("shown", undefined),
    } as unknown as Parameters<typeof createSlackCodeChannelPass>[0]["store"],
    lines: {
      finish: async () => {
        if (lastEdits instanceof Error) throw lastEdits;
        return lastEdits;
      },
    },
    slack: {
      channelPlace: async (_token, channelId) => {
        const place = places[channelId];
        if (place === undefined || place instanceof Error) {
          throw place ?? new Error("no such channel here");
        }
        return place;
      },
      createCodeChannel: async (_token, input) => {
        await step("create", undefined)(input);
        return { channelId: "C0CODE" };
      },
      archiveCodeChannel: async (_token, channelId) =>
        step("archive", undefined)(channelId),
      renameCodeChannel: (_token, input) => step("rename", undefined)(input),
      invite: async (_token, input) => step("invite", undefined)(input),
      showPullRequest: async (_token, input) => step("tab", undefined)(input),
    },
    codeChannels: { ofLink: async () => mayShow },
    // The agent may be called in a shared channel, and no more.
    sharingOf: async (_row, use) => (use === "call" ? "internal" : sharing),
    outsidersIn: async () => "absent",
    readByMembersOnly: async () => true,
    channelReads: {
      mayTell: async (_to: unknown, channels: readonly string[]) => {
        did.push(["mayTell", channels]);
        return mayTell;
      },
    } as unknown as NonNullable<
      Parameters<typeof createSlackCodeChannelPass>[0]["channelReads"]
    >,
    outbox: {
      enqueue: async (row) => {
        did.push(["enqueue", row.dedupeKey]);
        queued.push(row);
        return { status: "enqueued" } as never;
      },
    },
    notices: {
      record: async (notice) => {
        notices.push(notice);
      },
    },
    botToken: async () => token,
    consoleOrigin: "https://werft.example",
    logger: {
      info() {},
      warn: (...args: unknown[]) => {
        warned.push(args);
      },
    },
    leaseMs: 60_000,
    now: () => 1_000,
  })({ limit: 10, deadline: 2_000 });

const steps = () => did.map(([name]) => name);
const opening = (over: Partial<CodeChannelToOpen> = {}): CodeChannelToOpen => ({
  ...PLACE,
  channelId: null,
  title: "Retry the webhook",
  attempts: 1,
  ...over,
});

describe("opening what was asked for", () => {
  test("Slack is asked under the ask's own id, and its channel kept before anything else", async () => {
    toOpen = [opening()];
    await run();
    expect(did).toEqual([
      [
        "create",
        {
          name: "Retry the webhook",
          isPrivate: false,
          sessionId: ID,
          originChannelId: "C0ORIGIN",
          originMessageTs: "900.000100",
        },
      ],
      ["opened", ID, "C0CODE"],
      ["move", ID, { originPrivate: false, isPrivate: false }],
    ]);
  });

  test("a channel an earlier pass was given is gone on with, not opened again", async () => {
    toOpen = [opening({ channelId: "C0CODE", attempts: 2 })];
    await run();
    expect(steps()).toEqual(["move"]);
  });

  test("work of a private channel goes to a private one, and its asker is brought in", async () => {
    places = { C0ORIGIN: PRIVATE, C0CODE: PRIVATE };
    toOpen = [opening()];
    await run();
    expect(did.slice(-2)).toEqual([
      ["invite", { channelId: "C0CODE", userId: "U0ASKER" }],
      ["move", ID, { originPrivate: true, isPrivate: true }],
    ]);
  });

  test("the channel of a private one's work is named after it once it is known to be private", async () => {
    const said = (name: string) =>
      did.filter(([step]) => step === name).map(([, input]) => input);
    places = { C0ORIGIN: PRIVATE, C0CODE: PRIVATE };
    toOpen = [opening()];
    await run();
    expect(said("create")).toMatchObject([
      { name: "Requested work", isPrivate: true },
    ]);
    expect(said("rename")).toEqual([
      { channelId: "C0CODE", name: "Retry the webhook" },
    ]);
    // Not renamed, the work moves all the same.
    did = [];
    fails.rename = refused("agents.sessions.rename", "missing_scope");
    await run();
    expect(steps()).toContain("move");
    // Slack's own trouble is waited out twice, in the channel already made.
    fails.rename = refused("agents.sessions.rename", "internal_error");
    for (const [attempts, last] of [
      [1, "retry"],
      [2, "retry"],
      [3, "move"],
    ] as const) {
      did = [];
      toOpen = [opening({ attempts, channelId: "C0CODE" })];
      await run();
      expect(steps().at(-1)).toBe(last);
      expect(steps()).not.toContain("create");
      expect(steps()).not.toContain("archive");
    }
    // Work with no title has none to be named after.
    did = [];
    toOpen = [opening({ title: " " })];
    await run();
    expect(steps()).toEqual(["create", "opened", "invite", "move"]);
    // Not known to be private: shut as it was opened, with no title said.
    for (const code of [
      PUBLIC,
      refused("conversations.info", "internal_error"),
    ]) {
      did = [];
      places.C0CODE = code;
      toOpen = [opening({ attempts: 6 })];
      await run();
      expect(steps()).toEqual(["create", "opened", "archive", "refuse"]);
      expect(JSON.stringify(did)).not.toContain("Retry the webhook");
    }
  });

  test("an asker who is in it already is no failure", async () => {
    places = { C0ORIGIN: PRIVATE, C0CODE: PRIVATE };
    fails.invite = refused("conversations.invite", "already_in_channel");
    toOpen = [opening()];
    await run();
    expect(steps()).toContain("move");
  });

  test("[보안] a private channel's work never goes to a channel not known to be private", async () => {
    for (const code of [
      PUBLIC,
      refused("conversations.info", "channel_not_found"),
    ]) {
      did = [];
      places = { C0ORIGIN: PRIVATE, C0CODE: code };
      toOpen = [opening()];
      await run();
      expect(did.slice(-2)).toEqual([
        ["archive", "C0CODE"],
        ["refuse", ID, "kind_unknown"],
      ]);
      expect(steps()).not.toContain("move");
    }
  });

  test.each([
    [
      "Slack does not say what the channel is",
      refused("conversations.info", "channel_not_found"),
      "kind_unknown",
    ],
    ["a shared channel", { ...PUBLIC, sharing: "external" }, "shared"],
    ["sharing Slack did not say", { ...PUBLIC, sharing: "unknown" }, "shared"],
    ["a direct message", { ...PUBLIC, kind: "dm" }, "direct"],
  ] as [string, SlackChannelPlace | Error, string][])(
    "%s: nothing is opened",
    async (_name, origin, reason) => {
      places.C0ORIGIN = origin;
      toOpen = [opening()];
      await run();
      expect(did).toEqual([["refuse", ID, reason]]);
    },
  );

  test.each([
    ["feature_disabled", "disabled"],
    ["missing_scope", "not_approved"],
    ["not_allowed_token_type", "not_approved"],
    ["origin_channel_externally_shared", "shared"],
    ["restricted_action", "restricted"],
    ["user_not_enabled", "user_not_enabled"],
    ["name_taken", "open_failed"],
  ])("Slack refuses with %s: the work stays, for %s", async (code, reason) => {
    fails.create = refused("agents.conversations.create", code);
    toOpen = [opening()];
    await run();
    expect(did.slice(1)).toEqual([["refuse", ID, reason]]);
  });

  test("trouble that passes is tried again, a few times", async () => {
    fails.create = refused("agents.conversations.create", "internal_error");
    toOpen = [opening({ attempts: 1 }), opening({ attempts: 6 })];
    await run();
    expect(did.filter(([name]) => name !== "create")).toEqual([
      ["retry", ID, 5_000],
      ["refuse", ID, "open_failed"],
    ]);
  });

  test("work that ended meanwhile leaves no channel open", async () => {
    moves = "gone";
    toOpen = [opening()];
    await run();
    expect(did.slice(-2)).toEqual([
      ["archive", "C0CODE"],
      ["refuse", ID, "ended"],
    ]);
  });
});

test("work an owner hid as its channel opened is left where it is, the channel too", async () => {
  moves = "hidden";
  toOpen = [opening()];
  await run();
  expect(steps()).toEqual(["create", "opened", "move"]);
});

describe("the code channel of a conversation deleted for good", () => {
  const shutting = (attempts = 1): CodeChannelToShut => ({
    id: ID,
    workspaceId: PLACE.workspaceId,
    slackAppId: PLACE.slackAppId,
    channelId: "C0CODE",
    attempts,
  });

  test("is archived, with no word in either place", async () => {
    toShut = [shutting()];
    await run();
    expect(did).toEqual([
      ["archive", "C0CODE"],
      ["shut", ID],
    ]);
    expect([queued, notices, warned]).toEqual([[], [], []]);
  });

  test.each([
    "already_archived",
    "is_archived",
    "channel_not_found",
    "not_in_channel",
  ])("%s: there is nothing left to do", async (code) => {
    toShut = [shutting()];
    fails.archive = refused("agents.conversations.archive", code);
    await run();
    expect(did.slice(1)).toEqual([["shut", ID]]);
    expect(warned).toEqual([]);
  });

  test.each([
    ["Slack refuses", refused("archive", "restricted_action"), "token"],
    ["Slack does not answer", new Error("C0CODE timed out"), "token"],
    ["the app has no token", undefined, null],
  ] as const)(
    "%s: it is tried again ever later, then left open with that alone on record",
    async (_name, failure, has) => {
      token = has;
      if (failure !== undefined) fails.archive = failure;
      const waits: number[] = [];
      for (let attempt = 1; attempt < 10; attempt += 1) {
        did = [];
        toShut = [shutting(attempt)];
        await run();
        const [name, id, ms] = did.at(-1) ?? [];
        expect([name, id]).toEqual(["retry", ID]);
        waits.push(Number(ms));
      }
      expect(waits).toEqual([...waits].sort((a, b) => a - b));
      expect(warned).toEqual([]);
      did = [];
      toShut = [shutting(10)];
      await run();
      const reason =
        failure === undefined
          ? "no_token"
          : failure instanceof SlackApiError
            ? "restricted_action"
            : "no_answer";
      expect(did.at(-1)).toEqual(["shut", ID, reason]);
      expect(warned).toHaveLength(1);
      expect(warned[0]?.[1]).toEqual({ code_channel_id: ID, code: reason });
      expect(JSON.stringify(warned)).not.toContain("C0CODE");
    },
  );
});

describe("telling what became of it", () => {
  test("each reason the work stays is told to whoever asked, alone, and in their thread", async () => {
    for (const reason of CODE_CHANNEL_REFUSALS) {
      notices = [];
      toTell = [{ ...PLACE, linkId: null, state: "refused", reason }];
      await run();
      expect(notices).toMatchObject([
        {
          slackUserId: "U0ASKER",
          channelId: "C0ORIGIN",
          threadTs: "900.000100",
          notice: { message: CODE_CHANNEL_REFUSAL_NOTICE[reason] },
          onceKey: codeChannelKeys.refused(ID),
        },
      ]);
    }
    expect(queued).toEqual([]);
  });

  test("the channel hears whose ask it was and that the result goes back; the thread, when and where", async () => {
    toTell = [
      {
        ...PLACE,
        linkId: "link-2",
        state: "open",
        channelId: "C0CODE",
        openedAt: new Date("2026-12-26T01:00:00Z"),
      },
    ];
    await run();
    const [channel, thread] = queued;
    expect(channel).toMatchObject({
      channelId: "C0CODE",
      threadTs: SLACK_CHANNEL_THREAD_TS,
      sessionId: null,
    });
    const first = JSON.stringify(channel?.body);
    expect(first).toContain("<@U0ASKER>");
    expect(first).toContain(SLACK_NOTICE_MESSAGES.en.codeChannelOpened);
    expect(first).toContain("https://slack.com/archives/C0ORIGIN/p900000100");
    expect(thread).toMatchObject({
      channelId: "C0ORIGIN",
      threadTs: "900.000100",
      sessionId: null,
      sessionLinkId: null,
    });
    const line = JSON.stringify(thread?.body);
    expect(line).toContain("<#C0CODE>");
    expect(line).toMatch(/<!date\^1798246800/);
    // The notification's text, which the guard would take the channel out of.
    expect(thread?.body.text).toStartWith("This work moved to a code channel ");
    expect(did.at(-1)).toEqual(["told", ID]);
  });
});

describe("the end", () => {
  const ending = (over: Partial<CodeChannelToEnd> = {}): CodeChannelToEnd => ({
    ...PLACE,
    channelId: "C0CODE",
    linkId: "link-2",
    reason: "completed",
    attempts: 1,
    ...over,
  });

  test("[보안] a channel is archived only once Slack holds what the thread was told", async () => {
    toEnd = [ending()];
    for (const state of ["none", "waiting"] as const) {
      told = state;
      did = [];
      await run();
      expect(steps()).not.toContain("archive");
      expect(steps()).toContain("retry");
    }
    told = "told";
    did = [];
    await run();
    expect(did).toEqual([
      ["archive", "C0CODE"],
      ["archived", ID],
    ]);
  });

  test("finished work posts its result, and one with none, or ended otherwise, a line of its own", async () => {
    toEnd = [ending()];
    await run();
    expect(queued).toEqual([]);
    result = false;
    await run();
    for (const reason of ["cancelled", "abandoned", "failed"] as const) {
      toEnd = [ending({ reason })];
      result = true;
      await run();
    }
    const words = SLACK_NOTICE_MESSAGES.en;
    expect(queued.map((row) => row.body.text)).toEqual([
      words.codeChannelDone,
      words.codeChannelCancelled,
      words.codeChannelLeftIdle,
      words.codeChannelFailed,
    ]);
    for (const row of queued) expect(row.channelId).toBe("C0ORIGIN");
  });

  test.each([
    [
      "ko",
      {
        completed: "코드 채널로 옮긴 작업이 끝났어요.",
        ended_on_web: "코드 채널로 옮긴 작업을 사람이 웹에서 끝냈어요.",
        cancelled: "코드 채널로 옮긴 작업이 취소됐어요.",
        abandoned: "코드 채널로 옮긴 작업이 활동이 없어 닫혔어요.",
        failed: "코드 채널로 옮긴 작업을 끝내지 못했어요.",
      },
    ],
    [
      "ja",
      {
        completed: "コードチャンネルに移した作業が終わりました。",
        ended_on_web:
          "コードチャンネルに移した作業は、ウェブから手動で終了されました。",
        cancelled: "コードチャンネルに移した作業は取り消されました。",
        abandoned: "コードチャンネルに移した作業は、活動がないため閉じました。",
        failed: "コードチャンネルに移した作業を終えられませんでした。",
      },
    ],
    [
      "en",
      {
        completed: "The work moved to a code channel is done.",
        ended_on_web:
          "The work moved to a code channel was ended by someone on the web.",
        cancelled: "The work moved to a code channel was cancelled.",
        abandoned:
          "The work moved to a code channel was closed for inactivity.",
        failed: "The work moved to a code channel did not finish.",
      },
    ],
  ] as const satisfies [
    CodeChannelToEnd["locale"],
    Record<CodeChannelToEnd["reason"], string>,
  ][])(
    "with no result, each end has its own words in %s",
    async (locale, words) => {
      result = false;
      for (const [reason, text] of Object.entries(words)) {
        queued = [];
        toEnd = [
          ending({ locale, reason: reason as CodeChannelToEnd["reason"] }),
        ];
        await run();
        expect(queued.map((row) => row.body.text)).toEqual([text]);
      }
    },
  );

  test("work a person ended on the web posts its result, and no line beside it", async () => {
    toEnd = [ending({ reason: "ended_on_web" })];
    await run();
    expect(steps()).toEqual(["queueResult", "retry"]);
    expect(queued).toEqual([]);
  });

  describe("ended with nothing more asked of it since it moved", () => {
    const PULL = {
      url: "https://github.com/acme/shop/pull/42",
      repository: "acme/shop",
      number: 42,
    };
    const SOURCES = { direct: [], inherited: [] };
    const said = (text: string) => ({
      turnId: 3,
      sources: SOURCES,
      events: [{ payload: { text } }],
    });

    test.each([
      ["Fixed the retries.", `Fixed the retries.\n\n${PULL.url}`],
      [`Fixed in ${PULL.url}`, `Fixed in ${PULL.url}`],
    ])(
      "an earlier result the thread was never given goes there with its pull request, by the rule of answers: %s",
      async (answer, text) => {
        result = false;
        unsaid = { result: said(answer), pullRequest: PULL };
        toEnd = [ending()];
        await run();
        expect(queued).toMatchObject([
          {
            kind: "reply",
            channelId: "C0ORIGIN",
            sessionId: SESSION,
            sessionLinkId: "link-2",
            sources: SOURCES,
            sourcesTurn: 3,
            body: { text },
          },
        ]);
      },
    );

    test("one the thread has is not said again: the end and the pull request are", async () => {
      result = false;
      for (const earlier of [null, said(" ")]) {
        queued = [];
        unsaid = { result: earlier, pullRequest: PULL };
        toEnd = [ending()];
        await run();
        // Of the session, so who may read its answers decides here too.
        expect(queued).toMatchObject([
          { kind: "failure_notice", sessionId: SESSION },
        ]);
        const body = JSON.stringify(queued[0]?.body);
        expect(body).toContain(SLACK_NOTICE_MESSAGES.en.codeChannelDone);
        expect(body).toContain(`<${PULL.url}|acme/shop#42>`);
      }
    });

    test("work that did not finish says only that", async () => {
      unsaid = { result: said("Half of it."), pullRequest: PULL };
      toEnd = [ending({ reason: "cancelled" })];
      await run();
      expect(queued).toMatchObject([{ sessionId: null }]);
      expect(JSON.stringify(queued[0]?.body)).not.toContain(PULL.url);
    });
  });

  test("a channel waits for the last edit of its lines, and not for one that cannot be made", async () => {
    told = "told";
    toEnd = [ending()];
    lastEdits = "waiting";
    await run();
    expect(steps()).toEqual(["retry"]);
    did = [];
    lastEdits = new Error("not read");
    await run();
    expect(steps()).toEqual(["archive", "archived"]);
    expect(warned).toHaveLength(1);
  });

  test("a channel already archived is done with; one Slack will not archive is tried again", async () => {
    told = "told";
    toEnd = [ending()];
    fails.archive = refused("agents.conversations.archive", "already_archived");
    await run();
    expect(steps()).toEqual(["archive", "archived"]);
    did = [];
    fails.archive = refused("agents.conversations.archive", "internal_error");
    await run();
    expect(steps()).toEqual(["archive", "retry"]);
  });
});

describe("a pull request", () => {
  const pull = (
    over: Partial<CodeChannelPullRequest> = {},
  ): CodeChannelPullRequest => ({
    ...PLACE,
    channelId: "C0CODE",
    linkId: "link-2",
    told: null,
    url: "https://github.com/acme/shop/pull/42",
    repository: "acme/shop",
    number: 42,
    state: "open",
    shows: "https://github.com/acme/shop/pull/42 open",
    ...over,
  });

  test("has its links in the channel, and a tab", async () => {
    pulls = [pull()];
    await run();
    const line = JSON.stringify(queued[0]?.body);
    expect(line).toContain("https://github.com/acme/shop/pull/42");
    expect(line).toContain(`https://werft.example/sessions/${SESSION}`);
    expect(did.slice(1)).toEqual([
      [
        "tab",
        {
          channelId: "C0CODE",
          url: "https://github.com/acme/shop/pull/42",
          viewKey: "acme/shop#42",
          status: "open",
        },
      ],
      ["shown", ID, "https://github.com/acme/shop/pull/42 open"],
    ]);
  });

  test("without Slack's GitHub app the links stay, and the tab is not asked for again", async () => {
    fails.tab = refused("agents.conversations.setView", "github_not_connected");
    pulls = [pull()];
    await run();
    expect(queued).toHaveLength(1);
    expect(did.at(-1)?.[0]).toBe("shown");
  });

  test("[보안] is shown only while everyone there may read the work", async () => {
    pulls = [pull()];
    for (const may of ["no", "unknown"] as const) {
      mayShow = may;
      did = [];
      await run();
      expect(steps()).toEqual(["retry"]);
    }
    mayShow = "yes";
    for (const heard of ["external", null] as const) {
      sharing = heard;
      did = [];
      await run();
      expect(steps()).toEqual(["retry"]);
    }
    sharing = "internal";
    await run();
    expect(steps()).toContain("tab");
  });

  test("[보안] of a session told of other channels is shown as its answers are", async () => {
    const { workspaceId, agentId, installationId } = PLACE;
    const told = {
      workspaceId,
      agentId,
      installationId,
      channelId: "C0CODE",
      dm: false,
      personUserId: null,
      channels: ["C0OTHER"],
    };
    pulls = [pull({ told })];
    for (const may of ["no", "unknown"] as const) {
      mayTell = may;
      did = [];
      await run();
      expect(did[0]).toEqual(["mayTell", ["C0OTHER"]]);
      expect(steps()).toEqual(["mayTell", "retry"]);
    }
    mayTell = "yes";
    await run();
    expect(steps()).toContain("tab");
  });

  test("[보안] what Slack is sent names the pull request and none of its changes", async () => {
    const sent: { method: string; body: unknown }[] = [];
    const api = createSlackCodeChannelApi({
      apiUrl: "https://slack.invalid/api",
      fetch: (async (input: Request | string | URL, init?: RequestInit) => {
        const request = new Request(input as string, init);
        sent.push({
          method: new URL(request.url).pathname,
          body: await request.json(),
        });
        return Response.json({ ok: true });
      }) as typeof fetch,
    });
    await api.showPullRequest("token", {
      channelId: "C0CODE",
      url: "https://github.com/acme/shop/pull/42",
      viewKey: "acme/shop#42",
      status: "merged",
    });
    expect(sent).toEqual([
      {
        method: "/api/agents.conversations.setView",
        body: {
          channel_id: "C0CODE",
          type: "pull_request",
          view_key: "acme/shop#42",
          pr_url: "https://github.com/acme/shop/pull/42",
        },
      },
      {
        method: "/api/agents.conversations.setProperties",
        body: {
          channel_id: "C0CODE",
          code_channel: { pr_status: "merged" },
        },
      },
    ]);
  });
});

test("a channel's name is one line within Slack's bound, and never empty", () => {
  expect(nameOf({ title: " a\n b ", locale: "en" })).toBe("a b");
  expect([...nameOf({ title: "가".repeat(300), locale: "ko" })]).toHaveLength(
    200,
  );
  expect(nameOf({ title: null, locale: "ko" })).toBe("맡긴 일");
});
