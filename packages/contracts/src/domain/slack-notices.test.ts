import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { slackUserKindOf } from "../access-control/authorization.ts";
import {
  AUTHORIZATION_REASON_VALUES,
  type AuthorizationReason,
  authorizationSurfaceSchema,
} from "../access-control/authorization-requests.ts";
import { APPROVAL_PLACE_VALUES } from "../api/event.ts";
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
  routineNoticeText,
} from "./slack-routine-notice.ts";

const links = { connectUrl: "https://app.example/settings/accounts" };
const deny = (reason_code: AuthorizationReason) => ({
  outcome: "deny" as const,
  reason_code,
});

test("a full installation's notice asks an owner to raise the setting by its name", () => {
  expect(SLACK_NOTICE_MESSAGES.ko.storageLimit).toContain(
    "오너에게 ‘받은 메시지 보관 용량’을 늘려",
  );
  expect(SLACK_NOTICE_MESSAGES.en.storageLimit).toContain(
    "Ask an owner to raise “Space for received messages”",
  );
  expect(SLACK_NOTICE_MESSAGES.ja.storageLimit).toContain(
    "オーナーに「受け取ったメッセージの保存容量」を増やすよう",
  );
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
    ["credential_unbound", "session.submit", "credentialUnbound", false],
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
    expect(slackNoticeText("ko", { message: "noUseRight" })).toBe(
      "이 에이전트를 쓸 권한이 없어요. 에이전트 관리자에게 문의해 주세요",
    );
  });

  test("a stopped agent's line asks for the message again, promising no later answer", () => {
    expect(
      USER_LOCALE_VALUES.map((locale) => [
        locale,
        slackNoticeText(locale, { message: "agentInactive" }),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [
          "ko",
          "이 에이전트는 지금 멈춰 있어요. 에이전트 관리자에게 문의하고, 긴급 정지가 풀린 뒤에 다시 말해 주세요",
        ],
        [
          "ja",
          "このエージェントは現在停止しています。エージェントの管理者に問い合わせ、緊急停止が解除された後にもう一度話しかけてください",
        ],
        [
          "en",
          "This agent is stopped right now. Contact the agent's manager, and write again once the emergency stop is lifted",
        ],
      ]),
    );
  });

  test("the copy is the wording the design gives", () => {
    expect(SLACK_NOTICE_MESSAGES.ko).toMatchObject({
      connect: "웹에서 Slack 계정을 연결해 주세요",
      noRequestRight: "이 채널에서 이 에이전트에게 요청할 권한이 없어요",
      noApproveRight: "이 요청을 승인할 권한이 없어요",
      guestDisabled:
        "이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않아요",
      membersOnly: "이 에이전트는 이 워크스페이스 멤버만 쓸 수 있어요",
    });
  });

  test("a guest is not sent to an owner for a setting nobody can turn on", () => {
    for (const locale of USER_LOCALE_VALUES) {
      expect(SLACK_NOTICE_MESSAGES[locale].guestDisabled).not.toMatch(
        /관리자|오너|부탁|요청|owner|ask|オーナー|依頼/i,
      );
    }
  });

  test("a mute's line says what still comes, in each language", () => {
    expect(
      (["ko", "en", "ja"] as const).map(
        (locale) => SLACK_NOTICE_MESSAGES[locale].muteOn,
      ),
    ).toEqual([
      "이 스레드에는 글을 올리지 않을게요. 일이 실패하거나 취소되거나 답이 필요할 때만 알려요.",
      "I won't post in this thread. I'll only tell you if the work fails, is cancelled or needs your answer.",
      "このスレッドには投稿しません。作業が失敗したとき、取り消されたとき、回答が必要なときだけお知らせします。",
    ]);
  });

  test("a stop's lines are the wording decided for them, the count in each language", () => {
    expect(SLACK_NOTICE_MESSAGES.ko).toMatchObject({
      sessionStopped:
        "요청하신 대로 작업을 멈췄어요. 이어서 하려면 저를 다시 불러 주세요.",
      sessionStoppedQueued:
        "요청하신 대로 작업을 멈췄어요. 기다리던 글 {count}개도 처리하지 않았어요. 이어서 하려면 저를 다시 불러 주세요.",
      nothingToStop: "지금 멈출 작업이 없어요.",
      stopNotPermitted: "멈출 권한이 없어요. 작업은 계속 중이에요.",
      taskStoppedBeforeStart:
        "요청하신 대로 작업을 시작하기 전에 멈추고 닫았어요. 다시 하려면 새로 맡겨 주세요.",
    });
    expect(SLACK_NOTICE_MESSAGES.ja.taskStoppedBeforeStart).toBe(
      "ご依頼どおり、作業を始める前に止めて閉じました。もう一度行うには、新しく依頼してください。",
    );
    expect(SLACK_NOTICE_MESSAGES.en.taskStoppedBeforeStart).toBe(
      "Stopped and closed the task before it started, as you asked. To do it again, ask for it as a new task.",
    );
    for (const locale of USER_LOCALE_VALUES) {
      const messages = SLACK_NOTICE_MESSAGES[locale];
      expect(messages.sessionStoppedQueued).toContain("{count}");
      expect(messages.sessionStopped).not.toContain("{count}");
      expect(messages.taskStoppedBeforeStartQueued).toContain("{count}");
      expect(messages.taskStoppedBeforeStart).not.toContain("{count}");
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

  test("every language says every notice, in its own words", () => {
    const keys = Object.keys(SLACK_NOTICE_MESSAGES.ko).sort();
    for (const locale of USER_LOCALE_VALUES) {
      const messages = SLACK_NOTICE_MESSAGES[locale];
      expect(Object.keys(messages).sort()).toEqual(keys);
      for (const text of Object.values(messages)) {
        expect(text.trim()).not.toBe("");
        expect(text).not.toMatch(/Musterrolle|Werft|Kollegium|Kiel|Lotse/);
      }
    }
    expect(SLACK_NOTICE_MESSAGES.en.connect).toMatch(/^[\x20-\x7e]+$/);
    expect(SLACK_NOTICE_MESSAGES.ja.connect).toMatch(/[ぁ-ん]/);
  });

  test("no notice speaks of a release: an agent has settings its owners save", () => {
    for (const locale of USER_LOCALE_VALUES)
      for (const text of Object.values(SLACK_NOTICE_MESSAGES[locale]))
        expect(text).not.toMatch(/릴리스|リリース|\breleases?\b/i);
    expect(SLACK_NOTICE_MESSAGES.ko.releaseUnavailable).toEndWith(
      "에이전트 설정에서 쓸 수 있는 연결과 모델을 골라 저장해야 해요",
    );
    expect(SLACK_NOTICE_MESSAGES.en.releaseUnavailable).toEndWith(
      "choose an available connection and model in the agent's settings in the web console and save",
    );
    expect(SLACK_NOTICE_MESSAGES.ja.releaseUnavailable).toEndWith(
      "エージェント設定で、使える接続とモデルを選んで保存する必要があります",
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
  // Each locale's words for: the account's limit, the month's tokens of
  // unknown price, the 1st of next month, and "try again shortly".
  const WORDS = {
    ko: ["예산 한도", "단가를 모르는 모델", "다음 달 1일", "잠시 뒤"],
    en: ["budget limit", "no known price", "1st of next month", "try again"],
    ja: ["予算上限", "単価が分からない", "来月1日", "しばらくしてから"],
  } as const;
  const RAISER = { ko: "오너", en: "owner", ja: "オーナー" } as const;
  const PRIMARY = {
    ko: "프라이머리",
    en: "primary",
    ja: "プライマリー",
  } as const;

  for (const locale of USER_LOCALE_VALUES) {
    const [budget, unknown, month, later] = WORDS[locale];
    const m = SLACK_NOTICE_MESSAGES[locale];

    test(`both reasons, and only both, are named when both refused (${locale})`, () => {
      for (const text of [
        m.budgetAccountUserAndUnknownPrice,
        m.budgetAccountTeamAndUnknownPrice,
        m.budgetAccountAgentAndUnknownPrice,
      ]) {
        expect(text).toContain(budget);
        expect(text).toContain(unknown);
        expect(text).toContain(month);
      }
      expect(m.budgetAccountUser).not.toContain(unknown);
      expect(m.unknownPriceTokens).not.toContain(budget);
    });

    test(`a person's limit lifts only with the month, a team's or an agent's also by an owner (${locale})`, () => {
      // No screen or API raises a person's budget limit; a team's has one.
      const raiser = RAISER[locale];
      for (const text of [
        m.budgetAccountUser,
        m.budgetAccountUserAndUnknownPrice,
      ]) {
        expect(text).toContain(month);
        expect(text.toLowerCase()).not.toContain(raiser);
        expect(text.toLowerCase()).not.toContain(PRIMARY[locale]);
      }
      for (const text of [
        m.budgetAccountTeam,
        m.budgetAccountAgent,
        m.budgetAccountTeamAndUnknownPrice,
        m.budgetAccountAgentAndUnknownPrice,
      ]) {
        expect(text).toContain(month);
        expect(text.toLowerCase()).toContain(raiser);
      }
    });

    test(`a session's own limit is no month's and no wait's (${locale})`, () => {
      for (const text of [m.sessionLimitUnknownPrice, m.sessionLimitSpend]) {
        expect(text).not.toContain(month);
        expect(text.toLowerCase()).not.toContain(later);
        expect(text).not.toBe(m.failed);
      }
      expect(m.failed.toLowerCase()).toContain(later);
    });
  }
});

describe("a refusal only the call's reserve made is told apart from a limit reached", () => {
  const reserve = (insider: boolean, unasked?: boolean, held?: boolean) =>
    Object.fromEntries(
      USER_LOCALE_VALUES.map((locale) => [
        locale,
        slackNoticeText(locale, {
          message: budgetReserveNotice(insider, unasked, held),
        }),
      ]),
    );

  test("a call's reserve says some is left but too little for one call, and when it lifts, with no amount, in every language", () => {
    expect(reserve(true)).toEqual({
      ko: "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않았어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 월 예산을 올리면 풀려요",
      en: "This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the monthly budget",
      ja: "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに月間予算を上げてもらってください",
    });
  });

  test("an agent's own turn's says a mention makes it a person's request", () => {
    expect(reserve(true, true)).toEqual({
      ko: "이 에이전트의 이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 답하지 않았어요. 멘션하면 사람 요청으로 처리돼요. 그래도 안 되면 워크스페이스 오너에게 월 예산을 올려 달라고 하세요",
      en: "This agent has a little of this month's budget left, but too little for one call, so I did not answer. Mention me and it is handled as a person's request. If that doesn't work either, ask a workspace owner to raise its monthly budget",
      ja: "このエージェントの今月の予算は少し残っていますが、1回の呼び出しには足りないため、返信しませんでした。メンションすると人の依頼として処理されます。それでも動かない場合は、ワークスペースオーナーに月間予算を上げてもらってください",
    });
  });

  test("a budget the agent's other work holds is told as held, to try again once that work ends, with no amount", () => {
    expect(reserve(true, false, true)).toEqual({
      ko: "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 모델을 부르지 못했어요. 그 일이 끝난 뒤 다시 해 보세요",
      en: "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends",
      ja: "このエージェントが進めているほかの作業が今月の残りの予算を確保しているため、モデルを呼び出せませんでした。その作業が終わってから、もう一度お試しください",
    });
  });

  test("and on an agent's own turn, that it could not answer and that a mention makes it a person's request", () => {
    expect(reserve(true, true, true)).toEqual({
      ko: "이 에이전트가 하고 있는 다른 일이 이번 달 남은 예산을 잡아 두고 있어 답하지 못했어요. 멘션하면 사람 요청으로 처리돼요. 그래도 안 되면 워크스페이스 오너에게 월 예산을 올려 달라고 하세요",
      en: "Other work this agent is doing is holding what is left of its budget for this month, so I could not answer. Mention me and it is handled as a person's request. If that doesn't work either, ask a workspace owner to raise its monthly budget",
      ja: "このエージェントが進めているほかの作業が今月の残りの予算を確保しているため、返信できませんでした。メンションすると人の依頼として処理されます。それでも動かない場合は、ワークスペースオーナーに月間予算を上げてもらってください",
    });
  });

  test("outside the workspace no reason is told, whoever's turn it was", () => {
    const untold = {
      ko: "지금은 답할 수 없어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
      en: "I can't answer right now. Please tell whoever manages this agent.",
      ja: "今は返信できません。このエージェントを管理している人に知らせてください。",
    };
    expect(reserve(false)).toEqual(untold);
    expect(reserve(false, true)).toEqual(untold);
    expect(reserve(false, false, true)).toEqual(untold);
  });

  test("a limit reached keeps its own words, and names no cost", () => {
    expect(
      Object.fromEntries(
        USER_LOCALE_VALUES.map((locale) => [
          locale,
          slackNoticeText(locale, { message: "budgetAccountTeam" }),
        ]),
      ),
    ).toEqual({
      ko: "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 한도를 올리면 풀려요",
      en: "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
      ja: "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースオーナーに上限を上げてもらってください",
    });
  });
});

describe("approvalWaitSaid", () => {
  const approvalWaitText = (...of: Parameters<typeof approvalWaitSaid>) =>
    approvalWaitSaid(...of).text;
  const expiresAt = new Date("2026-12-09T03:04:59.900Z");
  const date =
    "<!date^1796785499^{date_short_pretty} {time}|2026-12-09 03:04 UTC>";
  const slack = new Set(["public_channel", "private_channel", "dm"]);

  for (const locale of USER_LOCALE_VALUES) {
    const m = SLACK_NOTICE_MESSAGES[locale];
    test.each(APPROVAL_PLACE_VALUES.map((place) => [place]))(
      `${locale}: a request asked in %s says to carry on where it was asked`,
      (place) => {
        const go = slack.has(place)
          ? m.approvalWaitContinueThread
          : m.approvalWaitContinueWeb;
        const other = slack.has(place)
          ? m.approvalWaitContinueWeb
          : m.approvalWaitContinueThread;
        const said = (stage: "parked" | "reminder" | "last") =>
          approvalWaitText(locale, { stage, expiresAt, place });
        expect(said("parked")).toBe(
          m.approvalWaitParked
            .replace("{time}", date)
            .replace("{continue}", go),
        );
        expect(said("last")).toBe(
          m.approvalWaitLastDay
            .replace("{time}", date)
            .replace("{continue}", go),
        );
        expect(said("reminder")).toBe(
          m.approvalWaitReminder.replace("{time}", date),
        );
        const expired = approvalWaitText(locale, { stage: "expired", place });
        expect(expired).toBe(m.approvalWaitExpired.replace("{continue}", go));
        expect(expired).not.toContain(other);
        expect(expired).not.toMatch(/\{(time|continue)\}|<!date/);
        // It takes no answer any more, and going on declines nothing.
        expect(approvalWaitText(locale, { stage: "ended", place })).toBe(
          m.approvalWaitEnded,
        );
        expect(
          approvalWaitText(locale, { stage: "ended", cut: true, place }),
        ).toBe(m.approvalWaitCut);
        for (const stage of ["parked", "reminder", "last"] as const) {
          expect(said(stage)).toContain(date);
          expect(said(stage)).not.toContain(other);
          expect(said(stage).replace(date, "")).not.toMatch(
            /\{(time|continue)\}/,
          );
        }
      },
    );
  }
});

describe("cleanupNoticeSaid", () => {
  const cleanupNoticeText = (...of: Parameters<typeof cleanupNoticeSaid>) =>
    cleanupNoticeSaid(...of).text;
  const deleteAfter = new Date("2026-12-20T09:30:41.500Z");
  const date =
    "<!date^1797759041^{date_short_pretty} {time}|2026-12-20 09:30 UTC>";
  const WORK_FILES = {
    ko: "작업 공간의 파일",
    ja: "作業スペースのファイル",
    en: "the files in its workspace",
  } as const;

  for (const locale of USER_LOCALE_VALUES) {
    const m = SLACK_NOTICE_MESSAGES[locale];

    test(`${locale}: a task and any other session are told their unused days and the earliest deletion as a Slack date`, () => {
      const task = cleanupNoticeText(locale, {
        task: true,
        idleDays: 23,
        deleteAfter,
      });
      const other = cleanupNoticeText(locale, {
        task: false,
        idleDays: 3643,
        deleteAfter,
      });
      expect(task).toBe(
        m.cleanupNoticeTask.replace("{days}", "23").replace("{time}", date),
      );
      expect(other).toBe(
        m.cleanupNoticeSession
          .replace("{days}", "3643")
          .replace("{time}", date),
      );
      expect(task).not.toBe(
        cleanupNoticeText(locale, { task: false, idleDays: 23, deleteAfter }),
      );
      for (const said of [task, other]) {
        expect(said.replace(date, "")).not.toMatch(/\{(days|time)\}|<!date/);
      }
    });

    test(`${locale}: the line says the work area's files go too`, () => {
      expect(m.cleanupNoticeTask).toContain(WORK_FILES[locale]);
      expect(m.cleanupNoticeSession).toContain(WORK_FILES[locale]);
    });
  }

  test("a day count that is not a whole number of days, or a date that is not one, is refused", () => {
    for (const idleDays of [
      0,
      -1,
      23.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(() =>
        cleanupNoticeText("ko", { task: true, idleDays, deleteAfter }),
      ).toThrow(RangeError);
    }
    expect(() =>
      cleanupNoticeText("ko", {
        task: true,
        idleDays: 23,
        deleteAfter: new Date(Number.NaN),
      }),
    ).toThrow(RangeError);
  });
});

describe("the line in a hidden session's thread", () => {
  const purgeAfter = new Date("2026-12-20T09:30:41.500Z");
  const date =
    "<!date^1797759041^{date_short_pretty} {time}|2026-12-20 09:30 UTC>";

  // Anyone's post in the thread may bring it, so it says only that the
  // session was hidden and until when it may be shown again.
  test("says the session was hidden and the last moment it may be shown again, and nothing of the session", () => {
    const said = (message: "cleanupHiddenTask" | "cleanupHiddenSession") =>
      USER_LOCALE_VALUES.map((locale) =>
        slackNoticeText(locale, { message, time: purgeAfter }),
      );
    expect(said("cleanupHiddenTask")).toEqual([
      `이 작업 세션은 오래 쓰지 않아 숨겼어요. ${date}까지는 오너가 다시 보이게 할 수 있어요.`,
      `この作業セッションは長く使われなかったため非表示になりました。${date}までオーナーが再表示できます。`,
      `This task session was hidden after going unused. An owner can show it again until ${date}.`,
    ]);
    expect(said("cleanupHiddenSession")).toEqual([
      `이 세션은 오래 쓰지 않아 숨겼어요. ${date}까지는 오너가 다시 보이게 할 수 있어요.`,
      `このセッションは長く使われなかったため非表示になりました。${date}までオーナーが再表示できます。`,
      `This session was hidden after going unused. An owner can show it again until ${date}.`,
    ]);
  });

  test("a time that is no date is refused", () => {
    expect(() =>
      slackNoticeText("ko", {
        message: "cleanupHiddenTask",
        time: new Date(Number.NaN),
      }),
    ).toThrow(RangeError);
  });
});

describe("the line of a session whose cleanup was put off", () => {
  test("says a decision is still open and the cleanup was put off, in every locale, and nothing of the decision", () => {
    const said = (key: "cleanupDeferredTask" | "cleanupDeferredSession") =>
      USER_LOCALE_VALUES.map((locale) => SLACK_NOTICE_MESSAGES[locale][key]);
    expect(said("cleanupDeferredTask")).toEqual([
      "이 작업 세션은 정할 일이 남아 정리를 미뤘어요.",
      "この作業セッションには決めることが残っているため、整理を延期しました。",
      "This task session still has something to decide, so its cleanup was put off.",
    ]);
    expect(said("cleanupDeferredSession")).toEqual([
      "이 세션은 정할 일이 남아 정리를 미뤘어요.",
      "このセッションには決めることが残っているため、整理を延期しました。",
      "This session still has something to decide, so its cleanup was put off.",
    ]);
  });
});

describe("cost notices send people to a workspace owner", () => {
  const KEYS = [
    "unknownPriceTokens",
    "budgetAccountTeamAndUnknownPrice",
    "budgetAccountAgentAndUnknownPrice",
    "sessionLimitUnknownPrice",
    "sessionLimitSpend",
  ] as const;

  test("the session-limit notice says an owner raises the limits, in every locale", () => {
    expect(SLACK_NOTICE_MESSAGES.ko.sessionLimitSpend).toContain(
      "워크스페이스 오너가 세션 규칙에서 닿은 한도를",
    );
    expect(SLACK_NOTICE_MESSAGES.en.sessionLimitSpend).toContain(
      "It lifts when a workspace owner raises every limit reached",
    );
    expect(SLACK_NOTICE_MESSAGES.en.sessionLimitSpend).toContain(
      "under Session rules",
    );
    expect(SLACK_NOTICE_MESSAGES.ja.sessionLimitSpend).toContain(
      "ワークスペースオーナーが「セッションルール」で",
    );
  });

  test("the unknown-price notices say to ask a workspace owner, in every locale", () => {
    for (const key of KEYS.filter((k) => k !== "sessionLimitSpend")) {
      expect(SLACK_NOTICE_MESSAGES.ko[key]).toContain(
        "워크스페이스 오너에게 문의해 주세요",
      );
      expect(SLACK_NOTICE_MESSAGES.en[key]).toContain("ask a workspace owner");
      expect(SLACK_NOTICE_MESSAGES.ja[key]).toContain(
        "ワークスペースオーナーに問い合わせてください",
      );
    }
  });

  test("none of them names the primary owner", () => {
    for (const key of KEYS) {
      expect(SLACK_NOTICE_MESSAGES.ko[key]).not.toContain("프라이머리");
      expect(SLACK_NOTICE_MESSAGES.en[key]).not.toMatch(/primary/i);
      expect(SLACK_NOTICE_MESSAGES.ja[key]).not.toContain("プライマリー");
    }
  });
});

describe("routineNoticeText", () => {
  const name = "월요일 PR 정리";
  const notices: Record<string, RoutineNotice> = {
    run_started: { kind: "run_started", name, createdBy: "민수" },
    run_started_no_maker: { kind: "run_started", name, createdBy: null },
    skips_continue: { kind: "skips_continue", name, count: 2 },
    paused_missed: {
      kind: "paused_itself",
      name,
      cause: "missed",
      count: 3,
      mentionUserIds: ["U0MAKER", "W0ADMIN"],
    },
    paused_run_token_max: {
      kind: "paused_itself",
      name,
      cause: "run_token_max",
      count: 3,
      mentionUserIds: [],
    },
    paused_thread_gone: {
      kind: "paused_itself",
      name,
      cause: "thread_gone",
      count: 3,
      mentionUserIds: [],
    },
    // Stopped on a late first time, it has missed no run.
    paused_maker_unseen: {
      kind: "paused_itself",
      name,
      cause: "maker_unseen",
      count: 0,
      mentionUserIds: [],
    },
    skipped_once_maker_unseen: {
      kind: "paused_itself",
      name,
      cause: "once_maker_unseen",
      count: 0,
      mentionUserIds: [],
    },
    run_interrupted: { kind: "run_interrupted", name },
    run_token_max: { kind: "run_token_max", tokens: 2_000_000 },
    server_down: { kind: "server_down", name, count: 4 },
    drafts_deleted: { kind: "drafts_deleted" },
    budget_short: { kind: "budget_short", name, once: false },
    budget_short_once: { kind: "budget_short", name, once: true },
  };

  test.each([
    [
      "ko",
      {
        run_started: "루틴 · 월요일 PR 정리 · 민수",
        run_started_no_maker: "루틴 · 월요일 PR 정리",
        skips_continue:
          "'월요일 PR 정리' 루틴의 회차를 2번 이어서 건너뛰었어요. 이대로 이어지면 스스로 멈춰요.",
        paused_missed:
          "'월요일 PR 정리' 루틴을 멈췄어요. 회차가 3번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요. <@U0MAKER> <@W0ADMIN>",
        paused_run_token_max:
          "'월요일 PR 정리' 루틴을 멈췄어요. 앞 회차가 한 회차 최대 토큰을 넘겨 멈춘 채 3번 건너뛰었어요. 웹 콘솔에서 다시 켤 수 있어요.",
        paused_thread_gone:
          "'월요일 PR 정리' 루틴을 멈췄어요. 만든 스레드를 찾을 수 없어 회차가 3번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요.",
        paused_maker_unseen:
          "'월요일 PR 정리' 루틴을 멈췄어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 웹 콘솔에서 다시 켤 수 있어요.",
        skipped_once_maker_unseen:
          "'월요일 PR 정리' 루틴의 회차를 건너뛰었어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 한 번짜리 실행이라 다시 돌지 않아요.",
        run_interrupted:
          "'월요일 PR 정리' 루틴의 이번 회차가 중간에 끊겼어요. 끊긴 턴에서 [이어서 하기]를 누르거나 작업을 닫아 주세요. 그때까지 다음 회차는 건너뛰어요.",
        run_token_max:
          "이 회차가 한 회차 최대 토큰(2,000,000)을 넘겨 멈췄어요. 이어 가려면 이 스레드에 한 줄 남겨 주세요.",
        server_down:
          "서버가 쉬는 동안 '월요일 PR 정리' 루틴의 회차 4번이 지나가 건너뛰었어요. 다음 회차는 정해진 시각에 돌아요.",
        drafts_deleted:
          "메시지가 삭제되어, 그 메시지로 만든 루틴 초안도 삭제했어요.",
        budget_short:
          "예산이 모자라 '월요일 PR 정리' 루틴의 회차가 돌지 못했어요. 예산이 풀린 뒤의 회차부터 다시 돌고, 워크스페이스 오너가 예산을 올리면 풀려요.",
        budget_short_once:
          "예산이 모자라 '월요일 PR 정리' 루틴의 회차가 돌지 못했어요. 한 번짜리 실행이라 다시 돌지 않아요.",
      },
    ],
    [
      "ja",
      {
        run_started: "ルーティン · 월요일 PR 정리 · 민수",
        run_started_no_maker: "ルーティン · 월요일 PR 정리",
        skips_continue:
          "ルーティン「월요일 PR 정리」の実行を2回続けてスキップしました。このまま続くと自動で停止します。",
        paused_missed:
          "ルーティン「월요일 PR 정리」を停止しました。3回続けて実行できませんでした。Webコンソールで再開できます。 <@U0MAKER> <@W0ADMIN>",
        paused_run_token_max:
          "ルーティン「월요일 PR 정리」を停止しました。前の実行が1回あたりの最大トークンを超えて止まったまま、3回スキップしました。Webコンソールで再開できます。",
        paused_thread_gone:
          "ルーティン「월요일 PR 정리」を停止しました。作成したスレッドが見つからず、3回続けて実行できませんでした。Webコンソールで再開できます。",
        paused_maker_unseen:
          "ルーティン「월요일 PR 정리」を停止しました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。Webコンソールで再開できます。",
        skipped_once_maker_unseen:
          "ルーティン「월요일 PR 정리」の実行をスキップしました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。1回だけの実行なので、もう実行されません。",
        run_interrupted:
          "ルーティン「월요일 PR 정리」の今回の実行が途中で途切れました。途切れたターンで［続きから進める］を押すか、作業を閉じてください。それまで次の実行はスキップします。",
        run_token_max:
          "この実行は1回あたりの最大トークン（2,000,000）を超えたため止まりました。続けるには、このスレッドに一言書いてください。",
        server_down:
          "サーバーが止まっていた間に、ルーティン「월요일 PR 정리」の実行4回が過ぎたためスキップしました。次の実行は予定の時刻に行います。",
        drafts_deleted:
          "メッセージが削除されたため、そのメッセージから作ったルーティンの下書きも削除しました。",
        budget_short:
          "予算が足りず、ルーティン「월요일 PR 정리」を実行できませんでした。予算が使えるようになった後の回から再び実行します。ワークスペースオーナーが予算を上げると使えるようになります。",
        budget_short_once:
          "予算が足りず、ルーティン「월요일 PR 정리」を実行できませんでした。1回だけの実行なので、もう実行されません。",
      },
    ],
    [
      "en",
      {
        run_started: "Routine · 월요일 PR 정리 · 민수",
        run_started_no_maker: "Routine · 월요일 PR 정리",
        skips_continue:
          "The routine '월요일 PR 정리' skipped 2 runs in a row. If this goes on, it pauses itself.",
        paused_missed:
          "The routine '월요일 PR 정리' is paused. 3 runs in a row didn't go through. You can turn it back on in the web console. <@U0MAKER> <@W0ADMIN>",
        paused_run_token_max:
          "The routine '월요일 PR 정리' is paused. Its last run stopped past its per-run token maximum and 3 runs were skipped after it. You can turn it back on in the web console.",
        paused_thread_gone:
          "The routine '월요일 PR 정리' is paused. The thread it was made in could not be found, so 3 runs in a row didn't go through. You can turn it back on in the web console.",
        paused_maker_unseen:
          "The routine '월요일 PR 정리' is paused. Whoever made it could not be confirmed as a member of this private channel. You can turn it back on in the web console.",
        skipped_once_maker_unseen:
          "The routine '월요일 PR 정리' was skipped. Whoever made it could not be confirmed as a member of this private channel. It was a one-time run, so it will not run again.",
        run_interrupted:
          "This run of the routine '월요일 PR 정리' was cut off. Press [Continue] on the cut-off turn or close the task. Until then, the next runs are skipped.",
        run_token_max:
          "This run stopped past its per-run token maximum (2,000,000). To carry on, write a line in this thread.",
        server_down:
          "4 runs of the routine '월요일 PR 정리' passed while the server was down, so they were skipped. The next run goes at its scheduled time.",
        drafts_deleted:
          "A message was deleted, so the routine drafts made from it were deleted too.",
        budget_short:
          "The budget ran short, so a run of the routine '월요일 PR 정리' did not go through. It runs again once the budget has room, which it does when a workspace owner raises it.",
        budget_short_once:
          "The budget ran short, so the routine '월요일 PR 정리' did not run. It was a one-time run, so it will not run again.",
      },
    ],
  ] as const)("%s: each line reads as written", (locale, expected) => {
    const said = Object.fromEntries(
      Object.entries(notices).map(([key, notice]) => [
        key,
        routineNoticeText(locale, notice),
      ]),
    );
    expect(said).toEqual(expected);
  });

  test.each([
    [
      "ko",
      "멈춤",
      [
        "루틴을 멈췄어요. 웹 콘솔에서 다시 켤 수 있어요",
        "이 루틴은 이미 멈춰 있어요",
        "이 루틴은 삭제됐어요",
        "이 루틴을 멈출 권한이 없어요",
        "지금은 루틴을 멈추지 못했어요. 잠시 뒤 다시 눌러 주세요",
      ],
    ],
    [
      "ja",
      "停止",
      [
        "ルーティンを停止しました。Webコンソールで再開できます",
        "このルーティンはすでに停止しています",
        "このルーティンは削除されています",
        "このルーティンを停止する権限がありません",
        "今はルーティンを停止できませんでした。しばらくしてからもう一度押してください",
      ],
    ],
    [
      "en",
      "Pause",
      [
        "The routine is paused. You can turn it back on in the web console",
        "This routine is already paused",
        "This routine was deleted",
        "You don't have permission to pause this routine",
        "The routine couldn't be paused right now. Press again in a moment",
      ],
    ],
  ] as const)(
    "%s: the [Pause] label and what its presser alone is told",
    (locale, label, told) => {
      const m = SLACK_NOTICE_MESSAGES[locale];
      expect(m.routinePause).toBe(label);
      expect([
        m.routinePaused,
        m.routineAlreadyPaused,
        m.routineDeleted,
        m.routinePauseNoRight,
        m.routinePauseUnavailable,
      ]).toEqual([...told]);
    },
  );

  test("a name or maker is filled in as given, never read as a placeholder or a replacement pattern", () => {
    expect(
      routineNoticeText("en", {
        kind: "skips_continue",
        name: "{count} $& $' report",
        count: 2,
      }),
    ).toBe(
      "The routine '{count} $& $' report' skipped 2 runs in a row. If this goes on, it pauses itself.",
    );
    expect(
      routineNoticeText("en", {
        kind: "run_started",
        name: "$&",
        createdBy: "  ",
      }),
    ).toBe("Routine · $&");
  });

  test.each([
    ["an empty name", { kind: "run_interrupted", name: "  " }],
    ["no runs", { kind: "skips_continue", name, count: 0 }],
    ["part of a run", { kind: "server_down", name, count: 1.5 }],
    ["no tokens", { kind: "run_token_max", tokens: 0 }],
    [
      "tokens past a safe whole number",
      { kind: "run_token_max", tokens: 2 ** 53 },
    ],
    [
      "a mention that is no Slack user id",
      {
        kind: "paused_itself",
        name,
        cause: "missed",
        count: 3,
        mentionUserIds: ["U0MAKER> <!channel"],
      },
    ],
  ] satisfies [string, RoutineNotice][])("%s is refused", (_name, notice) => {
    expect(() => routineNoticeText("ko", notice)).toThrow(RangeError);
  });
});

describe("the listen change lines", () => {
  test.each(USER_LOCALE_VALUES)(
    "%s: the change line names the person and the bot and leaves no placeholder",
    (locale) => {
      const text = listenChangedText(locale, {
        person: "<@U0PERSON>",
        bot: "<@U0BOT>",
      });

      expect(text).toContain("<@U0PERSON>");
      expect(text).toContain("<@U0BOT>");
      expect(text).not.toMatch(/\{(person|bot)\}/);
    },
  );

  test.each(USER_LOCALE_VALUES)(
    "%s: an undone line says who, and the agent-off form differs from the plain one",
    (locale) => {
      const plain = listenUndoneText(locale, {
        person: "<@U0PERSON>",
        agentOff: false,
      });
      const off = listenUndoneText(locale, {
        person: "<@U0PERSON>",
        agentOff: true,
      });

      expect(plain).toContain("<@U0PERSON>");
      expect(off).toContain("<@U0PERSON>");
      expect(off).not.toBe(plain);
    },
  );

  test("the button words are the specified ones", () => {
    expect(SLACK_NOTICE_MESSAGES.ko.listenMentionOnly).toBe(
      "이 채널에서는 부를 때만 답",
    );
    expect(SLACK_NOTICE_MESSAGES.en.listenMentionOnly).toBe(
      "Only answer when mentioned here",
    );
    expect(SLACK_NOTICE_MESSAGES.ja.listenMentionOnly).toBe(
      "このチャンネルでは呼ばれた時だけ答える",
    );
  });
});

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
