import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  slackHomeActionsPayloadSchema,
  slackQuestionViewMetadataSchema,
  slackViewSubmissionPayloadSchema,
} from "@werft-ai/contracts";
import type {
  AskedRequest,
  LinkedSubject,
  SessionStop,
  SurfaceProgressLink,
} from "@werft-ai/platform";
import type { SlackHome } from "./slack-home.ts";
import { createHomePress, type HomePressHost } from "./slack-home-press.ts";
import type { HomeWork } from "./slack-home-view.ts";
import type { Allowed } from "./slack-owner-card.ts";
import { slackAlreadySaid } from "./slack-prompt-said.ts";
import { SLACK_PROMPT_MESSAGES } from "./slack-prompts.ts";

const A = SLACK_INTERACTION_ACTIONS;
const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const TEAM = "T0TEAM";
const PERSON = "U0PERSON";
const CONNECT = "https://console.example.test/settings/linked-accounts";
const SESSION = randomUUID();
const REQUEST = "req-1";
const LINK = randomUUID();
const ITEM = randomUUID();
const VALUE = JSON.stringify({ s: SESSION, r: REQUEST });
const STOP = JSON.stringify({ s: SESSION, r: LINK });
const MOVE = JSON.stringify({ t: ITEM });
const ACCOUNT = randomUUID();
const UNLINK = JSON.stringify({ p: "slack", a: ACCOUNT });
const APP = {
  workspaceId: WORKSPACE,
  slackAppId: randomUUID(),
  appId: "A0APP",
};
const AT = { ...APP, agentId: AGENT, teamId: TEAM, slackUserId: PERSON };
const CARD = {
  channelId: "C0WORK",
  threadTs: "1700000000.000100",
  messageTs: "1700000001.000200",
  conversationScope: null,
};
const EXPIRES = "2026-12-27T00:00:00.000Z";
const QUESTION = {
  kind: "question",
  requestId: REQUEST,
  questions: [{ id: "q0", prompt: "Which branch?" }],
  expiresAt: EXPIRES,
} as unknown as AskedRequest;
const PERMISSION = {
  kind: "permission",
  requestId: REQUEST,
  tool: "Bash",
  input: { command: "bun run release" },
  context: {},
  expiresAt: EXPIRES,
} as unknown as AskedRequest;

const linked: LinkedSubject = {
  status: "linked",
  linkedAccount: { id: randomUUID(), revision: 1 },
  userId: randomUUID(),
  workspaceId: WORKSPACE,
  role: "member",
};

const pressed = (actionId: string, value = VALUE, view = {}) =>
  slackHomeActionsPayloadSchema.parse({
    type: "block_actions",
    api_app_id: APP.appId,
    team: { id: TEAM },
    user: { id: PERSON },
    container: { type: "view", view_id: "V0HOME" },
    view: { id: "V0HOME", type: "home", ...view },
    trigger_id: "trigger-1",
    actions: [{ action_id: actionId, value }],
  });

const EMPTY: HomeWork = {
  waiting: [],
  running: [],
  scheduled: [],
  unread: false,
};

type Shown = {
  how: "open" | "push" | "update";
  viewId?: string;
  view: Record<string, unknown>;
};

function harness(
  options: {
    link?: LinkedSubject;
    user?: Record<string, unknown>;
    asked?: AskedRequest | null;
    moved?: "moved" | "moved_unposted" | "refused";
    unlinked?: "unlinked" | "refused";
    accountAnswer?: "taken" | "refused";
    followUps?: "record" | "on";
    thread?: Partial<SurfaceProgressLink> | null;
    stopped?: Awaited<ReturnType<SessionStop["stop"]>>;
    act?: HomePressHost["actOn"];
    fill?: HomePressHost["fillView"];
    admitted?: { refused: string };
    standing?: Awaited<ReturnType<HomePressHost["standing"]>>;
    homeless?: boolean;
  } = {},
) {
  const shown: Shown[] = [];
  const results: string[] = [];
  const acted: unknown[][] = [];
  const work: Promise<void>[] = [];
  const asked = options.asked === undefined ? QUESTION : options.asked;
  const home: SlackHome = {
    work: async (person, at) => {
      acted.push(["work", person.kind, at]);
      return EMPTY;
    },
    accounts: async (_person, at) => {
      acted.push(["accounts", at]);
      return {
        slack: { id: ACCOUNT, name: "정서윤", tenant: "한빛랩" },
        github: null,
        githubLinkable: true,
      };
    },
    codeChannels: async () => new Set(),
    unlink: async (person, at, linkedAccountId) => {
      acted.push(["unlink", person.kind, at, linkedAccountId]);
      return options.unlinked ?? "unlinked";
    },
    cardOf: async (agentId, request) => {
      acted.push(["card", agentId, request]);
      return asked === null ? null : { ...CARD, asked };
    },
    move: async (_person, at, move) => {
      acted.push(["move", at, move]);
      return options.moved ?? "moved";
    },
    answerAccount: async (person, _at, askId, answer) => {
      acted.push(["account", person.kind, askId, answer]);
      return options.accountAnswer ?? "taken";
    },
    redraw: async (at) => {
      acted.push(["redraw", at]);
    },
  };
  const { pressHome, submitUnlink } = createHomePress(
    {
      ok: (result) => ({ kind: "ok", body: { ok: true }, result }),
      defer: (run) => {
        work.push(run());
      },
      botToken: async () => "bot-credential",
      localeOf: async () => "ko",
      failed: () => {},
      handled: (_agentId, outcome) => {
        if (outcome.kind === "ok") results.push(outcome.result);
      },
      fillView: async (at, viewId, card, value) => {
        acted.push(["fill", at.channelId, at.threadTs, viewId, card, value]);
        return (
          options.fill?.(at, viewId, card, value) ?? {
            kind: "ok",
            body: { ok: true },
            result: "view_filled",
          }
        );
      },
      admitOnCard: async (at, ts) => {
        acted.push(["admit", at.channelId, ts]);
        return options.admitted ?? ({ caller: {}, pressed: at } as Allowed);
      },
      standing: async () => options.standing ?? "open",
      actOn: async (at, card, actionId, value) => {
        acted.push(["act", at.channelId, at.threadTs, card, actionId, value]);
        return (
          options.act?.(at, card, actionId, value) ?? {
            kind: "ok",
            body: { ok: true },
            result: "answered",
          }
        );
      },
    },
    {
      ...(options.homeless ? {} : { home }),
      stops: {
        stop: async (caller, sessionId) => {
          const { surface } = caller.subject;
          acted.push(["stop", surface, caller.actor?.userId, sessionId]);
          return (
            options.stopped ?? {
              outcome: "stopped",
              interrupted: true,
              cancelled: 0,
              waits: 0,
              closed: false,
            }
          );
        },
      },
      slack: {
        userInfo: async (_credential, id) => ({
          id,
          team_id: TEAM,
          ...options.user,
        }),
        openView: async (_credential, { view }) => {
          shown.push({ how: "open", view });
          return { viewId: "V1" };
        },
        pushView: async (_credential, { view }) => {
          shown.push({ how: "push", view });
          return { viewId: "V2" };
        },
        updateView: async (_credential, { viewId, view }) => {
          shown.push({ how: "update", viewId, view });
        },
      },
      links: { resolveLinkedSubject: async () => options.link ?? linked },
      outbox: {
        progressLink: async () =>
          options.thread === null
            ? null
            : {
                id: LINK,
                agentId: AGENT,
                channelId: CARD.channelId,
                threadId: CARD.threadTs,
                ...options.thread,
              },
      },
      logger: { warn() {} },
      connectUrl: CONNECT,
      ...(options.followUps ? { followUps: options.followUps } : {}),
    },
  );
  return {
    shown,
    results,
    acted,
    last: () => JSON.stringify(shown.at(-1)?.view),
    press: async (...args: Parameters<typeof pressed>) => {
      const answered = await pressHome(AGENT, APP, pressed(...args));
      await Promise.all(work);
      return answered.kind === "ok" ? answered.result : answered.kind;
    },
    submit: async (metadata: string) => {
      const answered = await submitUnlink(
        AGENT,
        APP,
        slackViewSubmissionPayloadSchema.parse({
          type: "view_submission",
          api_app_id: APP.appId,
          team: { id: TEAM },
          user: { id: PERSON },
          trigger_id: "trigger-2",
          view: {
            id: "V1",
            callback_id: "home.unlink",
            private_metadata: metadata,
            state: { values: {} },
          },
        }),
      );
      await Promise.all(work);
      return answered;
    },
  };
}

const ok = (result: string) =>
  ({ kind: "ok", body: { ok: true }, result }) as const;

const TAKEN: [string, string][] = [
  [A.homeShowAll, "running"],
  [A.homeAnswer, VALUE],
  [A.homeStopWork, STOP],
  [A.homeRoutinePause, MOVE],
  [A.homeRoutineResume, MOVE],
  [A.homeFollowUpStop, MOVE],
  [A.homeUnlink, UNLINK],
  [A.mcpAskReview, JSON.stringify({ a: ACCOUNT, c: "review" })],
];

/** Who is not shown or let do what is the person's own, and what they read. */
const NOT_CONFIRMED: [Parameters<typeof harness>[0], string, string][] = [
  [{ user: { is_restricted: true } }, "outsider", "멤버인지 확인하지"],
  [{ link: { ...linked, status: "disabled" } }, "unconfirmed", "멤버인지"],
  [{ link: { status: "unlinked" } }, "unlinked", CONNECT],
  [{ link: { ...linked, status: "stale" } }, "stale", CONNECT],
];

describe("a press on the Home tab", () => {
  test.each(TAKEN)(
    "%s does nothing for one who is not confirmed, and tells them alone",
    async (action, value) => {
      for (const [options, kind, text] of NOT_CONFIRMED) {
        const h = harness(options);
        expect(await h.press(action, value)).toBe("accepted");
        expect(h.results).toEqual([`home:refused:${kind}`]);
        expect(h.acted).toEqual([]);
        expect(h.last()).toContain(text);
      }
    },
  );

  test.each([
    [A.mcpAskReview, "review", "use"],
    [A.mcpAskDecline, "decline", "decline"],
  ])(
    "%s answers the person's own question, and the tab is drawn again",
    async (action, c, choice) => {
      const h = harness();
      await h.press(action, JSON.stringify({ a: ACCOUNT, c }));
      expect(h.acted).toEqual([
        ["account", "confirmed", ACCOUNT, { choice }],
        ["redraw", expect.anything()],
      ]);
      expect(h.shown).toEqual([]);
      expect(h.results).toEqual(["home:mcp_ask:taken"]);
    },
  );

  test("a question answered elsewhere meanwhile says so, and leaves the tab", async () => {
    const h = harness({ accountAnswer: "refused" });
    await h.press(A.mcpAskReview, JSON.stringify({ a: ACCOUNT, c: "review" }));
    expect(h.shown.map(({ how }) => how)).toEqual(["open"]);
    expect(h.last()).toContain(SLACK_NOTICE_MESSAGES.ko.mcpAskAlreadyChosen);
    expect(h.acted.at(-1)?.[0]).toBe("redraw");
  });

  test("the buttons of a window are judged as the tab's are", async () => {
    const h = harness({
      asked: PERMISSION,
      link: { status: "unlinked" },
    });
    await h.press(A.permissionAllow, VALUE, {
      type: "modal",
      callback_id: "home.answer",
    });
    expect(h.acted).toEqual([]);
    expect(h.shown.map(({ how }) => how)).toEqual(["push"]);
    expect(h.results).toEqual(["home:refused:unlinked"]);
  });

  test("a button that only opens a page, one the tab does not have, or any with nothing to read do nothing", async () => {
    const h = harness();
    expect(await h.press(A.homeLink)).toBe("ignored");
    expect(await h.press(A.permissionAllow)).toBe("ignored");
    expect(await harness({ homeless: true }).press(A.homeStopWork)).toBe(
      "ignored",
    );
    expect(h.acted).toEqual([]);
    expect(h.shown).toEqual([]);
  });

  test("a value that names nothing moves nothing", async () => {
    for (const [action] of TAKEN) {
      const h = harness();
      await h.press(action, "not a value");
      expect(h.results).toEqual(["home:ignored"]);
      expect(h.acted).toEqual([]);
    }
  });
});

describe("a routine or a look back from the Home tab", () => {
  test.each([
    [A.homeRoutinePause, "routine_pause"],
    [A.homeRoutineResume, "routine_resume"],
    [A.homeFollowUpStop, "follow_up_stop"],
  ])("%s moves it as the person, and draws the tab again", async (id, act) => {
    const h = harness();
    await h.press(id, MOVE);
    expect(h.acted).toEqual([
      ["move", AT, { act, id: ITEM }],
      ["redraw", AT],
    ]);
    expect(h.results).toEqual([`home:${act}:moved`]);
    expect(h.shown).toEqual([]);
  });

  test("one refused is told in a window, and the tab is drawn as it stands", async () => {
    const h = harness({ moved: "refused" });
    await h.press(A.homeRoutinePause, MOVE);
    expect(h.last()).toContain("권한이 없거나 이미 끝난 일");
    expect(h.acted).toContainEqual(["redraw", AT]);
  });

  test("one on again whose runs are not posted says so in a window, and the tab is drawn again", async () => {
    const h = harness({ moved: "moved_unposted" });
    await h.press(A.homeRoutineResume, MOVE);
    expect(h.shown.map(({ how }) => how)).toEqual(["open"]);
    expect(h.last()).toContain(SLACK_NOTICE_MESSAGES.ko.routineResumedUnposted);
    expect(h.acted).toContainEqual(["redraw", AT]);
  });

  test("from the window of a list, the list is drawn again too", async () => {
    const h = harness();
    await h.press(A.homeRoutinePause, MOVE, {
      type: "modal",
      callback_id: "home.list",
      private_metadata: "scheduled",
    });
    expect(h.acted.map(([what]) => what)).toEqual(["move", "redraw", "work"]);
    expect(h.shown).toMatchObject([{ how: "update", viewId: "V0HOME" }]);
  });
});

describe("showing all of a list", () => {
  test("opens a window at once and fills it", async () => {
    const h = harness();
    await h.press(A.homeShowAll, "running");
    expect(h.shown).toMatchObject([
      { how: "open" },
      { how: "update", viewId: "V1", view: { callback_id: "home.list" } },
    ]);
    expect(h.last()).toContain("지금 하는 일");
  });
});

describe("stopping work from the Home tab", () => {
  test("is the console's stop for the person, and draws the tab again", async () => {
    const h = harness();
    await h.press(A.homeStopWork, STOP);
    expect(h.acted).toEqual([
      ["stop", { kind: "web" }, linked.userId, SESSION],
      ["redraw", AT],
    ]);
    expect(h.shown).toEqual([]);
    expect(h.results).toEqual(["home:work_stopped"]);
  });

  test.each([
    ["not_permitted", "권한이 없거나 이미 끝난 일"],
    ["restricted", SLACK_NOTICE_MESSAGES.ko.restrictedByAdmin],
  ] as const)(
    "one that is %s is told of in a window",
    async (outcome, text) => {
      const h = harness({ stopped: { outcome } });
      await h.press(A.homeStopWork, STOP);
      expect(h.last()).toContain(text);
      expect(h.acted.at(-1)).toEqual(["redraw", AT]);
      expect(h.results).toEqual([`home:refused:${outcome}`]);
    },
  );

  test("work with no thread, another agent's, or in another thread now is refused without a word of it", async () => {
    for (const thread of [
      null,
      { channelId: "C0ELSE", threadId: "1.2", agentId: randomUUID() },
      { channelId: "C0ELSE", threadId: "1.2", id: randomUUID() },
    ]) {
      const h = harness({ thread });
      await h.press(A.homeStopWork, STOP);
      expect(h.acted).toEqual([["redraw", AT]]);
      expect(h.last()).toContain("권한이 없거나 이미 끝난 일");
    }
  });
});

describe("answering from the Home tab", () => {
  test("a question is asked in the form its card opens", async () => {
    const h = harness();
    await h.press(A.homeAnswer);
    expect(h.acted).toEqual([
      ["card", AGENT, { s: SESSION, r: REQUEST }],
      [
        "fill",
        CARD.channelId,
        CARD.threadTs,
        "V1",
        { message: { ts: CARD.messageTs } },
        { s: SESSION, r: REQUEST },
      ],
    ]);
    expect(h.shown.map(({ how }) => how)).toEqual(["open"]);
  });

  test("a question that is over is told of, and the tab is drawn again", async () => {
    const h = harness({ fill: async () => ok("already") });
    await h.press(A.homeAnswer);
    expect(h.acted.at(-1)).toEqual(["redraw", AT]);
  });

  test("a request with no card is answered on the web", async () => {
    const h = harness({ asked: null });
    await h.press(A.homeAnswer);
    expect(h.last()).toContain("웹에서 답해 주세요");
    expect(h.last()).toContain(`/sessions/${SESSION}`);
  });

  test("a permission request is shown with its card's buttons once the presser is admitted", async () => {
    const h = harness({ asked: PERMISSION });
    await h.press(A.homeAnswer);
    const { view } = h.shown.at(-1) as Shown;
    expect(view.callback_id).toBe("home.answer");
    expect(
      slackQuestionViewMetadataSchema.parse(
        JSON.parse(String(view.private_metadata)),
      ),
    ).toEqual({
      s: SESSION,
      r: REQUEST,
      c: CARD.channelId,
      m: CARD.messageTs,
      t: CARD.threadTs,
      h: true,
    });
    expect(h.last()).toContain(A.permissionAllow);
    expect(h.last()).toContain(A.permissionDeny);
    expect(h.last()).toContain("command: bun run release");
    expect(h.last()).toContain(
      `/sessions/${SESSION}#request=${REQUEST}|웹에서 열기`,
    );
  });

  test.each(["denied", "expired"] as const)(
    "a permission request that is over (%s) shows how it ended and nothing of it",
    async (standing) => {
      const h = harness({ asked: PERMISSION, standing });
      await h.press(A.homeAnswer);
      expect(h.last()).toContain(slackAlreadySaid("ko", standing).text);
      expect(h.last()).not.toContain("bun run release");
      expect(h.last()).not.toContain(A.permissionAllow);
      expect(h.results).toEqual(["home:already"]);
      expect(h.acted.at(-1)).toEqual(["redraw", AT]);
    },
  );

  test("one who may not answer it reads nothing of it", async () => {
    const h = harness({
      asked: PERMISSION,
      admitted: { refused: "session_role" },
    });
    await h.press(A.homeAnswer);
    expect(JSON.stringify(h.shown)).not.toContain("bun run release");
    expect(h.results).toEqual(["home:refused:session_role"]);
  });

  const window = (request = REQUEST) => ({
    type: "modal",
    callback_id: "home.answer",
    private_metadata: JSON.stringify({
      s: SESSION,
      r: request,
      c: CARD.channelId,
      m: CARD.messageTs,
      t: CARD.threadTs,
      h: true,
    }),
  });

  test("a permission answered in the window is answered on its card", async () => {
    const h = harness();
    await h.press(A.permissionAllow, VALUE, window());
    expect(h.acted).toEqual([
      [
        "act",
        CARD.channelId,
        CARD.threadTs,
        { message: { ts: CARD.messageTs } },
        A.permissionAllow,
        { s: SESSION, r: REQUEST },
      ],
      ["redraw", AT],
    ]);
    expect(h.shown).toMatchObject([{ how: "update", viewId: "V0HOME" }]);
  });

  test("a button of another request than the window's does nothing", async () => {
    const h = harness();
    await h.press(A.permissionAllow, VALUE, window("req-2"));
    expect(h.acted.filter(([what]) => what === "act")).toEqual([]);
    expect(h.results).toEqual(["home:ignored"]);
  });
});

describe("the accounts from the Home tab", () => {
  test("are shown in a window, read again for the one confirmed", async () => {
    const h = harness();
    await h.press(A.homeAccounts, "open");
    expect(h.acted).toEqual([["accounts", AT]]);
    expect(h.shown.map(({ how }) => how)).toEqual(["open", "update"]);
    expect(h.last()).toContain("Werft와 연결됨 · 한빛랩");
    for (const [options, kind] of NOT_CONFIRMED) {
      const other = harness(options);
      await other.press(A.homeAccounts, "open");
      expect(other.acted).toEqual([]);
      expect(other.results).toEqual([`home:refused:${kind}`]);
    }
  });

  test("[Unlink] asks first, over the window it was pressed in, and unlinks nothing", async () => {
    const h = harness();
    await h.press(A.homeUnlink, UNLINK, { type: "modal" });
    expect(h.acted).toEqual([]);
    expect(h.shown).toMatchObject([
      { how: "push" },
      {
        how: "update",
        viewId: "V2",
        view: { callback_id: "home.unlink", private_metadata: UNLINK },
      },
    ]);
  });

  test("the look back is named only while one wakes its agent", async () => {
    const line = "비공개 채널의 리마인드";
    for (const [followUps, named] of [
      ["record", false],
      ["on", true],
    ] as const) {
      const h = harness({ followUps });
      await h.press(A.homeUnlink, UNLINK);
      expect(h.last()?.includes(line)).toBe(named);
    }
  });

  test("the account asked about is unlinked for the one who submits, and nothing more is said", async () => {
    const h = harness();
    expect(await h.submit(UNLINK)).toBe("accepted");
    expect(h.acted).toEqual([["unlink", "confirmed", AT, ACCOUNT]]);
    expect(h.shown).toEqual([]);
    expect(h.results).toEqual(["home:unlink:unlinked"]);
  });

  test("one who is not confirmed when they submit unlinks nothing", async () => {
    for (const [options, kind, text] of NOT_CONFIRMED) {
      const h = harness(options);
      await h.submit(UNLINK);
      expect(h.acted).toEqual([]);
      expect(h.last()).toContain(text);
      expect(h.results).toEqual([`home:refused:${kind}`]);
    }
  });

  test("an account no longer linked is told of, and the tab is drawn as it stands", async () => {
    const h = harness({ unlinked: "refused" });
    await h.submit(UNLINK);
    expect(h.last()).toContain("이미 해제됐거나");
    expect(h.acted.at(-1)).toEqual(["redraw", AT]);
  });

  test("a window that names no account unlinks nothing", async () => {
    const h = harness();
    expect(await h.submit("{}")).toBe("ignored");
    expect(h.acted).toEqual([]);
  });
});
