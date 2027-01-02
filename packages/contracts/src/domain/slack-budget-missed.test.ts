import { describe, expect, test } from "bun:test";
import { SESSION_TITLE_MAX_GRAPHEMES } from "../api/session.ts";
import { type BudgetMissed, budgetMissedSaid } from "./slack-budget-missed.ts";

const WORKS = ["reminder", "own_reminder", "once", "routine"] as const;
const WHYS = ["spent", "short", "untold"] as const;

const said = (locale: "ko" | "en" | "ja", missed: Partial<BudgetMissed>) =>
  budgetMissedSaid(locale, {
    work: "reminder",
    name: "주간 보고",
    why: "spent",
    agentName: "마루",
    ...missed,
  });

describe("work the agent's budget kept from being done", () => {
  test.each([
    [
      "ko",
      {
        reminder:
          "이번 달 에이전트 예산을 다 써서 ‘주간 보고’ 리마인드를 하지 못했어요. 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 이 스레드에 다시 부탁해 주세요.",
        own_reminder:
          "이번 달 에이전트 예산을 다 써서 ‘주간 보고’ 리마인드를 하지 못했어요. 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 이 스레드에서 부탁해 주세요.",
        once: "이번 달 에이전트 예산을 다 써서 ‘주간 보고’ 루틴을 하지 못했어요. 한 번만 하는 루틴이니 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 다시 부탁해 주세요.",
        routine:
          "이번 달 에이전트 예산을 다 써서 ‘주간 보고’ 루틴을 건너뛰었어요. 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 저절로 다시 해요. 그때까지 이 채널에서 마루의 다른 루틴도 쉬어요.",
      },
      ["예산을 다 써서", "예산이 모자라서"],
      {
        reminder:
          "‘주간 보고’ 리마인드를 하지 못했어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
        once: "‘주간 보고’ 루틴을 하지 못했어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
        routine:
          "‘주간 보고’ 루틴을 건너뛰었어요. 이 에이전트를 관리하는 사람에게 알려 주세요.",
      },
    ],
    [
      "en",
      {
        reminder:
          "This agent has used all of this month's budget, so the reminder \"주간 보고\" wasn't done. Ask again in this thread once a workspace owner raises the budget or next month begins.",
        own_reminder:
          "This agent has used all of this month's budget, so the reminder \"주간 보고\" wasn't done. If you still need it, ask in this thread once a workspace owner raises the budget or next month begins.",
        once: "This agent has used all of this month's budget, so the routine \"주간 보고\" wasn't run. It was set to run once, so ask again once a workspace owner raises the budget or next month begins.",
        routine:
          "This agent has used all of this month's budget, so the routine \"주간 보고\" was skipped. It starts again by itself once a workspace owner raises the budget or next month begins. Until then, this agent's other routines in this channel are paused too.",
      },
      [
        "has used all of this month's budget",
        "doesn't have enough budget left this month",
      ],
      {
        reminder:
          'The reminder "주간 보고" wasn\'t done. Let the person who manages this agent know.',
        once: 'The routine "주간 보고" wasn\'t run. Let the person who manages this agent know.',
        routine:
          'The routine "주간 보고" was skipped. Let the person who manages this agent know.',
      },
    ],
    [
      "ja",
      {
        reminder:
          "このエージェントは今月の予算を使い切ったため、リマインド「주간 보고」を実行できませんでした。ワークスペースオーナーが予算を上げるか翌月になったら、このスレッドでもう一度依頼してください。",
        own_reminder:
          "このエージェントは今月の予算を使い切ったため、リマインド「주간 보고」を実行できませんでした。必要な場合は、ワークスペースオーナーが予算を上げるか翌月になったら、このスレッドで依頼してください。",
        once: "このエージェントは今月の予算を使い切ったため、ルーティン「주간 보고」を実行できませんでした。1回だけのルーティンなので、ワークスペースオーナーが予算を上げるか翌月になったら、もう一度依頼してください。",
        routine:
          "このエージェントは今月の予算を使い切ったため、ルーティン「주간 보고」をスキップしました。ワークスペースオーナーが予算を上げるか翌月になると、自動で再開します。それまで、このチャンネルのほかのルーティンも休止します。",
      },
      ["予算を使い切ったため", "予算が足りないため"],
      {
        reminder:
          "リマインド「주간 보고」を実行できませんでした。このエージェントの管理者に知らせてください。",
        once: "ルーティン「주간 보고」を実行できませんでした。このエージェントの管理者に知らせてください。",
        routine:
          "ルーティン「주간 보고」をスキップしました。このエージェントの管理者に知らせてください。",
      },
    ],
  ] as const)(
    "%s: says it, why, and what to do; outside the workspace, nothing of a budget",
    (locale, spent, [all, little], untold) => {
      for (const work of WORKS) {
        expect(said(locale, { work }).text).toBe(spent[work]);
        expect(said(locale, { work, why: "short" }).text).toBe(
          spent[work].replace(all, little),
        );
        const outside = said(locale, { work, why: "untold" }).text;
        expect(outside).toBe(
          untold[work === "own_reminder" ? "reminder" : work],
        );
        expect(outside).not.toMatch(/예산|budget|予算/);
      }
    },
  );

  test("with no name to tell, every line still reads whole", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      for (const work of WORKS) {
        for (const why of WHYS) {
          const { text } = said(locale, { work, why, name: null });
          expect(text).not.toMatch(/[{}‘’「」"]|\s{2}|^\s/);
        }
      }
    }
    expect(said("ko", { name: null }).text).toStartWith(
      "이번 달 에이전트 예산을 다 써서 리마인드를 하지 못했어요.",
    );
  });

  test("a name goes in on one line, cut where a title is, and is no placeholder", () => {
    expect(said("ko", { name: " 배포를\n\n확인  하기 " }).text).toContain(
      "‘배포를 확인 하기’",
    );
    const long = "가".repeat(SESSION_TITLE_MAX_GRAPHEMES + 1);
    expect(said("ko", { name: long }).text).toContain(
      `‘${"가".repeat(SESSION_TITLE_MAX_GRAPHEMES - 1)}…’`,
    );
    const { text } = said("ko", {
      work: "routine",
      name: "{agent} $& {budget}",
      agentName: "{name}",
    });
    expect(text).toContain("‘{agent} $& {budget}’");
    expect(text).toContain("{name}의 다른 루틴");
  });
});
