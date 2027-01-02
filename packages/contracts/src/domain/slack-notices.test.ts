import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { slackUserKindOf } from "../access-control/authorization.ts";
import {
  AUTHORIZATION_REASON_VALUES,
  type AuthorizationReason,
  authorizationSurfaceSchema,
} from "../access-control/authorization-requests.ts";
import {
  agentBudgetUrl,
  budgetReserveNotice,
  budgetZeroNotice,
} from "./slack-budget-notices.ts";
import { approvalWaitSaid, cleanupNoticeSaid } from "./slack-dated-notices.ts";
import { listenChangedText, listenUndoneText } from "./slack-filled-notices.ts";
import {
  SLACK_NOTICE_MESSAGES,
  slackNoticeFor,
  slackNoticeText,
} from "./slack-notices.ts";
import {
  type RoutineNotice,
  routineNoticeSaid,
  routineNoticeText,
} from "./slack-routine-notice.ts";

const links = { connectUrl: "https://app.example/settings/accounts" };
const deny = (reason_code: AuthorizationReason) => ({
  outcome: "deny" as const,
  reason_code,
});

describe("slackNoticeFor", () => {
  test.each([
    ["unlinked", "session.submit", "connect", true],
    ["stale_link", "session.submit", "connect", true],
    ["role", "session.submit", "noRequestRight", false],
    ["restricted_by_policy", "session.submit", "restrictedByAdmin", false],
    ["share_view_only", "session.submit", "workViewOnly", false],
    ["surface_ceiling", "session.submit", "noRequestRight", false],
    ["role", "session.approve", "noApproveRight", false],
    ["surface_ceiling", "session.approve", "noApproveRight", false],
    ["unlinked", "session.approve", "connect", true],
    ["guest_disabled", "session.submit", "guestDisabled", false],
    ["external_user", "session.submit", "membersOnly", false],
    ["not_found", "session.approve", "outOfShare", false],
    ["justification_required", "session.read", "noRequestRight", false],
    ["error", "session.submit", "failed", false],
  ] as const)("%s on %s", (reason, action, message, linked) => {
    expect(slackNoticeFor(deny(reason), action, links)).toEqual(
      linked ? { message, link_url: links.connectUrl } : { message },
    );
  });

  test("in a DM a missing right is told of the agent, and of no channel", () => {
    for (const reason of ["role", "surface_ceiling", "disabled"] as const) {
      expect(
        slackNoticeFor(deny(reason), "session.submit", { ...links, dm: true }),
      ).toEqual({ message: "noUseRight" });
    }
    expect(
      USER_LOCALE_VALUES.map((locale) =>
        slackNoticeText(locale, { message: "noUseRight" }),
      ).join(),
    ).not.toMatch(/채널|channel|チャンネル/);
  });

  test("a guest is not sent to an owner for a setting nobody can turn on", () => {
    for (const locale of USER_LOCALE_VALUES) {
      expect(SLACK_NOTICE_MESSAGES[locale].guestDisabled).not.toMatch(
        /관리자|오너|부탁|요청|owner|ask|オーナー|依頼/i,
      );
    }
  });

  test("the `!help` list names a stop only in its stop wording, and there says who may stop", () => {
    const WHO = {
      ko: "작업을 맡긴 사람",
      en: "the person who asked",
      ja: "作業を依頼した人",
    } as const;
    const STOP = { ko: "멈추기", en: "Stop:", ja: "止める" } as const;
    for (const locale of USER_LOCALE_VALUES) {
      const messages = SLACK_NOTICE_MESSAGES[locale];
      expect(messages.commandHelp).not.toContain(STOP[locale]);
      expect(messages.commandHelp).not.toContain("stop");
      expect(messages.commandHelpStop).toContain(messages.commandHelp);
      expect(messages.commandHelpStop).toContain(STOP[locale]);
      expect(messages.commandHelpStop).toContain(WHO[locale]);
    }
  });

  test("no line uses a code name, or speaks of a release: an agent has settings its owners save", () => {
    for (const locale of USER_LOCALE_VALUES)
      for (const text of Object.values(SLACK_NOTICE_MESSAGES[locale]))
        expect(text).not.toMatch(
          /Musterrolle|Werft|Kollegium|Kiel|Lotse|릴리스|リリース|\breleases?\b/i,
        );
  });

  test("every refusal reason has a notice; an allow or a redact has none", () => {
    for (const reason of AUTHORIZATION_REASON_VALUES) {
      if (reason === "ok") continue;
      const notice = slackNoticeFor(deny(reason), "session.submit", links);
      expect(notice && SLACK_NOTICE_MESSAGES.ko[notice.message]).toEqual(
        expect.any(String),
      );
    }
    expect(
      slackNoticeFor(
        { outcome: "allow", reason_code: "ok" },
        "session.submit",
        links,
      ),
    ).toBeNull();
    expect(
      slackNoticeFor(
        { outcome: "redact", reason_code: "surface_ceiling" },
        "session.read",
        links,
      ),
    ).toBeNull();
  });
});

describe("slackUserKindOf", () => {
  const TEAM = "T0OPS";
  test.each([
    [{}, "member"],
    [{ is_restricted: true }, "guest"],
    [{ is_restricted: true, is_ultra_restricted: true }, "guest"],
    [{ is_stranger: true }, "external"],
    [{ is_external: true }, "external"],
    // A Slack Connect user is not marked restricted, but a guest flag on
    // someone from elsewhere does not make them a guest of this workspace.
    [{ is_restricted: true, team_id: "T0PARTNER" }, "external"],
    [{ team_id: "T0PARTNER" }, "external"],
  ] as const)("%o is %s", (fields, kind) => {
    expect(slackUserKindOf({ id: "U0", team_id: TEAM, ...fields }, TEAM)).toBe(
      kind,
    );
  });
});

describe("authorizationSurfaceSchema", () => {
  test("only a slack surface carries the user's kind, a channel ceiling and its agent", () => {
    const ceiling = { actions: ["session.submit"], disclosure: "full" };
    const agent_id = "019a0000-0000-7000-8000-0000000000a2";
    expect(
      authorizationSurfaceSchema.safeParse({
        kind: "slack",
        slack_user_kind: "external",
        ceiling,
        agent_id,
      }).success,
    ).toBe(true);
    for (const extra of [
      { slack_user_kind: "member" },
      { ceiling },
      { agent_id },
    ]) {
      expect(
        authorizationSurfaceSchema.safeParse({ kind: "web", ...extra }).success,
      ).toBe(false);
    }
  });

  test("a routine's run is named by a uuid, on a slack surface alone", () => {
    const routine_id = crypto.randomUUID();
    const on = (surface: Record<string, unknown>) =>
      authorizationSurfaceSchema.safeParse(surface).success;
    expect(on({ kind: "slack", routine_id })).toBe(true);
    expect(on({ kind: "slack", routine_id: "R0A1" })).toBe(false);
    expect(on({ kind: "web", routine_id })).toBe(false);
    expect(on({ kind: "api", routine_id })).toBe(false);
  });

  test("no channel ceiling can name a web-only action", () => {
    for (const action of [
      "session.recover",
      "session.delete",
      "workspace.manage",
    ]) {
      expect(
        authorizationSurfaceSchema.safeParse({
          kind: "slack",
          ceiling: { actions: [action], disclosure: "full" },
        }).success,
      ).toBe(false);
    }
  });
});

describe("a budget refusal's notice says when and by whom it lifts", () => {
  const MONTH = {
    ko: "다음 달 1일",
    en: "1st of next month",
    ja: "来月1日",
  } as const;
  const RAISER = {
    ko: "워크스페이스 오너",
    en: "workspace owner",
    ja: "ワークスペースオーナー",
  } as const;

  test.each([...USER_LOCALE_VALUES])(
    "a person's lifts only with the month, a team's or an agent's also by an owner (%s)",
    (locale) => {
      const m = SLACK_NOTICE_MESSAGES[locale];
      // No screen or API raises a person's budget limit; a team's has one.
      expect(m.budgetAccountUser).toContain(MONTH[locale]);
      expect(m.budgetAccountUser).not.toContain(RAISER[locale]);
      for (const text of [
        m.budgetAccountTeam,
        m.budgetAccountAgent,
        m.budgetReserve,
      ]) {
        expect(text).toContain(MONTH[locale]);
        expect(text).toContain(RAISER[locale]);
      }
      expect(m.budgetAccountAgentAndUnknownPrice).toContain(RAISER[locale]);
      // A session's own limit is no month's.
      for (const text of [m.sessionLimitUnknownPrice, m.sessionLimitSpend]) {
        expect(text).not.toContain(MONTH[locale]);
        expect(text).toContain(RAISER[locale]);
      }
    },
  );

  test("a budget other work holds is told apart from one with too little left", () => {
    expect([
      budgetReserveNotice(true),
      budgetReserveNotice(true, true),
      budgetReserveNotice(true, false, true),
      budgetReserveNotice(true, true, true),
    ]).toEqual([
      "budgetReserve",
      "budgetReserveUnasked",
      "budgetHeld",
      "budgetHeldUnasked",
    ]);
  });

  test("outside the workspace no budget is spoken of, whoever's turn it was", () => {
    for (const unasked of [false, true])
      for (const held of [false, true])
        expect(budgetReserveNotice(false, unasked, held)).toBe("budgetUntold");
    for (const locale of USER_LOCALE_VALUES)
      for (const message of ["budgetUntold", "agentUnavailable"] as const)
        expect(SLACK_NOTICE_MESSAGES[locale][message]).not.toMatch(
          /예산|budget|予算/i,
        );
  });
});

test("an approval's wait tells when it lapses, and nothing of a time once it is over", () => {
  const expiresAt = new Date("2026-12-09T03:04:59.900Z");
  const date =
    "<!date^1796785499^{date_short_pretty} {time}|2026-12-09 03:04 UTC>";
  for (const locale of USER_LOCALE_VALUES) {
    for (const stage of ["parked", "reminder", "last"] as const) {
      const { text } = approvalWaitSaid(locale, { stage, expiresAt });
      expect(text).toContain(date);
      expect(text.replace(date, "")).not.toMatch(/\{\w+\}/);
    }
    for (const stage of ["expired", "ended", "cut"] as const)
      expect(approvalWaitSaid(locale, { stage }).text).not.toMatch(
        /\{\w+\}|<!date/,
      );
  }
});

describe("cleanupNoticeSaid", () => {
  const deleteAfter = new Date("2026-12-20T09:30:41.500Z");
  const date =
    "<!date^1797759041^{date_short_pretty} {time}|2026-12-20 09:30 UTC>";

  test.each([...USER_LOCALE_VALUES])(
    "%s: the unused days and the last moment to keep it; a shared one names who may hide it",
    (locale) => {
      const said = (own: boolean) =>
        cleanupNoticeSaid(locale, { own, idleDays: 60, deleteAfter }).text;
      for (const text of [said(true), said(false)]) {
        expect(text).toContain("60");
        expect(text).toContain(date);
        expect(text.replace(date, "")).not.toMatch(/\{\w+\}/);
      }
      const owner = /오너|owner|オーナー/;
      expect(said(true)).not.toMatch(owner);
      expect(said(false)).toMatch(owner);
    },
  );

  test("a day count that is not a whole number of days, or a date that is not one, is refused", () => {
    const say = (idleDays: number, at = deleteAfter) =>
      cleanupNoticeSaid("ko", { own: true, idleDays, deleteAfter: at });
    for (const days of [0, -1, 23.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => say(days)).toThrow(RangeError);
    expect(() => say(23, new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe("routineNoticeSaid", () => {
  const name = "월요일 PR 정리";
  const paused = {
    kind: "paused_itself",
    name,
    cause: "missed",
    count: 3,
    mentionUserIds: [] as string[],
  } as const;

  test("a run's first line is the routine's name, with its maker where known", () => {
    const first = (locale: "ko" | "en" | "ja", createdBy: string | null) =>
      routineNoticeText(locale, { kind: "run_started", name, createdBy });
    expect([first("ko", "민수"), first("en", null), first("ja", " ")]).toEqual([
      "루틴 · 월요일 PR 정리 · 민수",
      "Routine · 월요일 PR 정리",
      "ルーティン · 월요일 PR 정리",
    ]);
  });

  test.each([
    [paused, "routinePausedMissed"],
    [{ ...paused, cause: "ignored" }, "routinePausedIgnored"],
    [{ ...paused, cause: "thread_gone" }, "routinePausedThreadGone"],
    [
      { ...paused, cause: "maker_unseen", count: 0 },
      "routinePausedMakerUnseen",
    ],
    [
      { ...paused, cause: "once_maker_unseen", count: 0 },
      "routineSkippedMakerUnseen",
    ],
    [{ kind: "server_down", once: false }, "routineServerDown"],
    [{ kind: "server_down", once: true }, "routineServerDownOnce"],
    [{ kind: "drafts_deleted" }, "routineDraftsDeleted"],
  ] as const satisfies readonly (readonly [RoutineNotice, string])[])(
    "%o has one line, with nothing left to fill in",
    (notice, tells) => {
      for (const locale of USER_LOCALE_VALUES) {
        const said = routineNoticeSaid(locale, notice);
        expect(said.tells).toBe(tells);
        expect(said.text).not.toMatch(/\{\w+\}/);
      }
    },
  );

  test("those a pause tells are called after it", () => {
    expect(
      routineNoticeText("ko", {
        ...paused,
        mentionUserIds: ["U0MAKER", "W0ADMIN"],
      }),
    ).toEndWith(". <@U0MAKER> <@W0ADMIN>");
  });

  test("a name is filled in as given, never read as a placeholder or a replacement pattern", () => {
    const odd = "{count} $& $' report";
    expect(routineNoticeText("en", { ...paused, name: odd })).toContain(odd);
  });

  test.each([
    ["an empty name", { ...paused, name: "  " }],
    [
      "a mention that is no Slack user id",
      { ...paused, mentionUserIds: ["U0MAKER> <!channel"] },
    ],
  ] satisfies [string, RoutineNotice][])("%s is refused", (_name, notice) => {
    expect(() => routineNoticeText("ko", notice)).toThrow(RangeError);
  });
});

test.each([...USER_LOCALE_VALUES])(
  "%s: the listen change lines name the person and the bot",
  (locale) => {
    const person = "<@U0PERSON>";
    const changed = listenChangedText(locale, { person, bot: "<@U0BOT>" });
    expect(changed).toContain(person);
    expect(changed).toContain("<@U0BOT>");
    const plain = listenUndoneText(locale, { person, agentOff: false });
    const off = listenUndoneText(locale, { person, agentOff: true });
    expect(plain).toContain(person);
    expect(off).toContain(person);
    expect(off).not.toBe(plain);
    for (const text of [changed, plain, off])
      expect(text).not.toMatch(/\{\w+\}/);
  },
);

test("the budget page's link is in a workspace owner's line alone", () => {
  const url = agentBudgetUrl("https://console.example", "agent-1");
  const linkOf = (role: "owner" | "agent_manager" | "member" | null) =>
    budgetZeroNotice(
      role === null ? null : { role, owners: ["Owner"], more_owners: 0 },
      url,
    ).link_url;
  expect(linkOf("owner")).toBe(
    "https://console.example/agents/agent-1?tab=budget",
  );
  expect([linkOf("agent_manager"), linkOf("member"), linkOf(null)]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(agentBudgetUrl(null, "agent-1")).toBeUndefined();
});
