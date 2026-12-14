import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import {
  AUTHORIZATION_REASON_VALUES,
  type AuthorizationReason,
  authorizationSurfaceSchema,
  slackUserKindOf,
} from "../access-control/authorization.ts";
import { APPROVAL_PLACE_VALUES } from "../api/event.ts";
import {
  approvalWaitText,
  cleanupNoticeText,
  SLACK_NOTICE_MESSAGES,
  slackNoticeFor,
  slackNoticeText,
} from "./slack-notices.ts";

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

  test("the copy is the wording the design gives", () => {
    expect(SLACK_NOTICE_MESSAGES.ko).toMatchObject({
      connect: "웹에서 Slack 계정을 연결해 주세요",
      noRequestRight: "이 채널에서 이 에이전트에게 요청할 권한이 없어요",
      noApproveRight: "이 요청을 승인할 권한이 없어요",
      guestDisabled:
        "이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않아요",
      membersOnly: "이 에이전트는 이 워크스페이스 구성원만 쓸 수 있어요",
    });
  });

  test("a stop's lines are the wording decided for them, the count in each language", () => {
    expect(SLACK_NOTICE_MESSAGES.ko).toMatchObject({
      sessionStopped:
        "요청하신 대로 작업을 멈췄어요. 이어서 하려면 이 스레드에 다시 써 주세요.",
      sessionStoppedQueued:
        "요청하신 대로 작업을 멈췄어요. 기다리던 글 {count}개도 처리하지 않았어요. 이어서 하려면 이 스레드에 다시 써 주세요.",
      nothingToStop: "지금 멈출 작업이 없어요.",
      stopNotPermitted: "작업을 맡긴 사람만 멈출 수 있어요",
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
  const ADMIN = { ko: "관리자", en: "admin", ja: "管理者" } as const;
  const OWNER = { ko: "오너", en: "owner", ja: "オーナー" } as const;

  for (const locale of USER_LOCALE_VALUES) {
    const [budget, unknown, month, later] = WORDS[locale];
    const m = SLACK_NOTICE_MESSAGES[locale];

    test(`both reasons, and only both, are named when both refused (${locale})`, () => {
      for (const text of [
        m.budgetAccountUserAndUnknownPrice,
        m.budgetAccountTeamAndUnknownPrice,
      ]) {
        expect(text).toContain(budget);
        expect(text).toContain(unknown);
        expect(text).toContain(month);
      }
      expect(m.budgetAccountUser).not.toContain(unknown);
      expect(m.unknownPriceTokens).not.toContain(budget);
    });

    test(`a person's limit lifts only with the month, a team's also by an admin (${locale})`, () => {
      // No screen or API raises a person's budget limit; a team's has one.
      const admin = ADMIN[locale];
      for (const text of [
        m.budgetAccountUser,
        m.budgetAccountUserAndUnknownPrice,
      ]) {
        expect(text).toContain(month);
        expect(text.toLowerCase()).not.toContain(admin);
        expect(text.toLowerCase()).not.toContain(OWNER[locale]);
      }
      for (const text of [
        m.budgetAccountTeam,
        m.budgetAccountTeamAndUnknownPrice,
      ]) {
        expect(text).toContain(month);
        expect(text.toLowerCase()).toContain(admin);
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
  const reserve = (message: "budgetReserve" | "budgetReserveUnasked") =>
    Object.fromEntries(
      USER_LOCALE_VALUES.map((locale) => [
        locale,
        slackNoticeText(locale, { message, cost: 2.8672 }),
      ]),
    );

  test("a call's reserve names its cost, in every language", () => {
    expect(reserve("budgetReserve")).toEqual({
      ko: "이번 호출의 최대 예상 비용($2.87)이 남은 예산 기준을 넘어 모델을 부르지 않았어요",
      en: "This call's highest expected cost ($2.87) goes past what is left of the budget, so the model was not called",
      ja: "この呼び出しの最大見込み費用（$2.87）が予算の残りの基準を超えるため、モデルを呼び出しませんでした",
    });
  });

  test("an agent's own turn's says a mention makes it a person's request", () => {
    expect(reserve("budgetReserveUnasked")).toEqual({
      ko: "이번 대화 호출의 최대 예상 비용($2.87)이 남은 예산 기준을 넘어 답하지 않았어요. 멘션하면 사람 요청으로 처리돼요",
      en: "This conversation call's highest expected cost ($2.87) goes past what is left of the budget, so I did not answer. Mention me and it is handled as a person's request",
      ja: "この会話の呼び出しの最大見込み費用（$2.87）が予算の残りの基準を超えるため、返信しませんでした。メンションすると人の依頼として処理されます",
    });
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
      ko: "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했어요. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀려요",
      en: "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit",
      ja: "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください",
    });
  });

  test("a cost under half a cent is not told as nothing, and no cost is no amount", () => {
    expect(
      slackNoticeText("en", { message: "budgetReserve", cost: 0.004 }),
    ).toContain("(<$0.01)");
    expect(() =>
      slackNoticeText("en", { message: "budgetReserve", cost: Number.NaN }),
    ).toThrow(RangeError);
  });
});

describe("approvalWaitText", () => {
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

describe("cleanupNoticeText", () => {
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
  // session was deleted and until when it may be restored.
  test("says the session was deleted and the last moment it may be restored, and nothing of the session", () => {
    const said = (message: "cleanupHiddenTask" | "cleanupHiddenSession") =>
      USER_LOCALE_VALUES.map((locale) =>
        slackNoticeText(locale, { message, time: purgeAfter }),
      );
    expect(said("cleanupHiddenTask")).toEqual([
      `이 작업 세션은 오래 쓰지 않아 지워졌어요. ${date}까지는 관리자가 되살릴 수 있어요.`,
      `この作業セッションは長く使われなかったため削除されました。${date}まで管理者が復元できます。`,
      `This task session was deleted after going unused. An admin can restore it until ${date}.`,
    ]);
    expect(said("cleanupHiddenSession")).toEqual([
      `이 세션은 오래 쓰지 않아 지워졌어요. ${date}까지는 관리자가 되살릴 수 있어요.`,
      `このセッションは長く使われなかったため削除されました。${date}まで管理者が復元できます。`,
      `This session was deleted after going unused. An admin can restore it until ${date}.`,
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

describe("cost notices send people to a workspace admin", () => {
  const KEYS = [
    "unknownPriceTokens",
    "budgetAccountTeamAndUnknownPrice",
    "sessionLimitUnknownPrice",
    "sessionLimitSpend",
  ] as const;

  test("the session-limit notice says an admin raises the limits, in every locale", () => {
    expect(SLACK_NOTICE_MESSAGES.ko.sessionLimitSpend).toContain(
      "워크스페이스 어드민이 실행 설정에서 닿은 한도를",
    );
    expect(SLACK_NOTICE_MESSAGES.en.sessionLimitSpend).toContain(
      "It lifts when a workspace admin raises every limit reached",
    );
    expect(SLACK_NOTICE_MESSAGES.en.sessionLimitSpend).toContain(
      "under Execution settings",
    );
    expect(SLACK_NOTICE_MESSAGES.ja.sessionLimitSpend).toContain(
      "ワークスペースのアドミンが「実行の設定」で",
    );
  });

  test("the unknown-price notices say to ask a workspace admin, in every locale", () => {
    for (const key of KEYS.filter((k) => k !== "sessionLimitSpend")) {
      expect(SLACK_NOTICE_MESSAGES.ko[key]).toContain(
        "워크스페이스 어드민에게 문의해 주세요",
      );
      expect(SLACK_NOTICE_MESSAGES.en[key]).toContain("ask a workspace admin");
      expect(SLACK_NOTICE_MESSAGES.ja[key]).toContain(
        "ワークスペースのアドミンに問い合わせてください",
      );
    }
  });

  test("none of them still names an owner", () => {
    for (const key of KEYS) {
      expect(SLACK_NOTICE_MESSAGES.ko[key]).not.toContain("오너");
      expect(SLACK_NOTICE_MESSAGES.en[key]).not.toMatch(/owner/i);
      expect(SLACK_NOTICE_MESSAGES.ja[key]).not.toContain("オーナー");
    }
  });
});
