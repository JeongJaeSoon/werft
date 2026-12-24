import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import type {
  UsageSeatTimeResponse,
  UsageSummaryResponse,
} from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const {
  CostliestSessionsCard,
  CostReviewCard,
  SeatTimeByLevelCard,
  SeatTimeByTeamCard,
  SessionLimitsCard,
} = await import("./cost-cards.tsx");

const show = (node: ReactNode, locale: "ko" | "en" | "ja" = "ko") =>
  render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children }) => <span>{children}</span>}
    >
      {node}
    </WerftProvider>,
  );

const cells = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent),
    );

describe("비용이 큰 세션", () => {
  const session = {
    session_id: crypto.randomUUID(),
    title: "분기 정산 표 대조",
    agent: { id: crypto.randomUUID(), name: "문의 분류" },
    agent_hidden: false,
    created_by: { user_id: crypto.randomUUID(), display_name: "이준우" },
    created_at: "2026-12-09T03:00:00.000Z",
    cost_usd: "14.820000",
    cost_complete: true,
    token_count: 812_400,
    run_seconds: 9660,
  };

  test("받은 차례대로 한 줄씩이고, 빠진 비용이 있으면 '이상'으로 적는다", () => {
    const { getByRole } = show(
      <CostliestSessionsCard
        sessions={[
          session,
          {
            ...session,
            session_id: "0a1b2c3d-0000-4000-8000-000000000000",
            title: null,
            agent: null,
            created_by: null,
            cost_complete: false,
          },
        ]}
      />,
    );
    const rows = cells(getByRole("table"));
    expect(rows[0]).toEqual([
      "분기 정산 표 대조문의 분류 · $14.82 · 2시간 41분 · 12월 9일",
      "문의 분류",
      "이준우",
      "$14.82",
      "812K",
      "2시간 41분",
      "12월 9일",
    ]);
    expect(rows[1]?.slice(1, 4)).toEqual([
      "에이전트 없음",
      "에이전트 스스로",
      "$14.82 이상",
    ]);
    expect(rows[1]?.[0]).toStartWith("0a1b2c3d");
  });

  test("이름을 받지 못한 에이전트는 세션 목록과 같은 말로 적고, 에이전트 없는 세션과 가른다", () => {
    for (const [locale, words] of [
      ["ko", "볼 수 없는 에이전트"],
      ["en", "Agent you can't view"],
      ["ja", "表示できないエージェント"],
    ] as const) {
      const view = show(
        <CostliestSessionsCard
          sessions={[{ ...session, agent: null, agent_hidden: true }]}
        />,
        locale,
      );
      const cell = view.getByRole("table").querySelectorAll("td")[1];
      expect(cell?.textContent).toBe(words);
      expect(cell?.className).toContain("text-subtle-foreground");
      view.unmount();
    }
  });

  test("보여 줄 세션이 없어도 빠진 세션이 있다고 하지 않고, 실패면 표 대신 실패를 둔다", () => {
    const some = show(<CostliestSessionsCard sessions={[session]} />);
    const note = some.container.querySelector("p")?.textContent;
    some.unmount();
    const none = show(<CostliestSessionsCard sessions={[]} />);
    expect(none.getByText("보여 줄 세션이 없습니다.")).toBeTruthy();
    expect(none.container.querySelector("p")?.textContent).toBe(note as string);
    none.unmount();
    const failed = show(
      <CostliestSessionsCard sessions={undefined} error={<p>읽지 못함</p>} />,
    );
    expect(failed.getByText("읽지 못함")).toBeTruthy();
    expect(failed.queryByRole("table")).toBeNull();
  });
});

describe("살펴볼 것", () => {
  const summary = (
    unpriced: number,
    zeroed?: readonly number[],
  ): UsageSummaryResponse => ({
    scope: "installation",
    period: {
      since: "2026-11-17T00:00:00.000Z",
      until: "2026-12-17T00:00:00.000Z",
    },
    refreshed_at: "2026-12-16T05:06:00.000Z",
    session_count: 1,
    cost_usd: "1",
    cost_complete: true,
    token_count: 10,
    unknown_price: { call_count: unpriced, token_count: unpriced * 10 },
    ...(zeroed && {
      admin_zeroed: {
        call_count: zeroed.reduce((sum, calls) => sum + calls, 0),
        token_count: 1_100_000,
        models: zeroed.map((calls, i) => ({
          model: `model-${i + 1}`,
          call_count: calls,
          token_count: 1,
        })),
      },
    }),
    run_seconds: 1,
    basis: {
      sessions: "created_in_period",
      cost: "provider_usage_estimate",
      run_time: "turn_wall_clock",
    },
  });
  const review = (data: UsageSummaryResponse | undefined, error?: ReactNode) =>
    show(
      <CostReviewCard
        summary={data}
        modelsLink={(children) => <a href="/models">{children}</a>}
        error={error}
      />,
    );

  test("단가 없는 호출과 $0으로 바꾼 호출을 한 줄씩 적고, 모델은 셋까지 이름과 건수를, 나머지는 개수만 적는다", () => {
    const { container, getAllByRole } = review(summary(4, [9, 5, 2, 1, 1]));
    const lines = getAllByRole("listitem");
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toContain("단가가 없는 모델 호출 4건");
    expect(lines[1]?.textContent).toContain(
      "어드민이 $0으로 바꾼 모델 호출 18건",
    );
    expect(lines[1]?.textContent).toContain("토큰 1.1M.");
    expect(lines[1]?.textContent).toEndWith(
      "model-1 9건 · model-2 5건 · model-3 2건 · 외 2개",
    );
    expect(
      getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual(["/models", "/models"]);
    expect(container.textContent).toContain("2건");
    expect(container.textContent).not.toContain("$0.00");
  });

  test("모델이 셋이면 나머지 개수를 적지 않고, 옛 API의 답에는 그 줄이 없다", () => {
    const three = review(summary(0, [3, 2, 1]));
    expect(three.getAllByRole("listitem")).toHaveLength(1);
    expect(three.container.textContent).not.toContain("외 ");
    three.unmount();
    const old = review(summary(1));
    expect(old.getAllByRole("listitem")).toHaveLength(1);
    old.unmount();
    // Nor when no call was on a model set to $0.
    const none = review(summary(1, []));
    expect(none.getAllByRole("listitem")).toHaveLength(1);
  });

  test("영어는 하나와 여럿을 가려 적는다", () => {
    const words = (data: UsageSummaryResponse) => {
      const view = show(
        <CostReviewCard
          summary={data}
          modelsLink={(children) => <a href="/models">{children}</a>}
        />,
        "en",
      );
      const text = view.container.textContent;
      view.unmount();
      return text;
    };
    const one = words(summary(1, [1]));
    expect(one).toContain("2 items");
    expect(one).toContain("1 call on a model without a price");
    expect(one).toContain("1 call on a model an admin set to $0");
    const many = words(summary(2));
    expect(many).toContain("1 item");
    expect(many).toContain("2 calls on models without a price");
  });

  test("살펴볼 것이 없으면 그렇다고 말하고, 읽는 동안에는 말하지 않으며, 실패는 그 자리에 둔다", () => {
    const none = review(summary(0, []));
    expect(none.getByText("이 기간에는 살펴볼 것이 없습니다.")).toBeTruthy();
    expect(none.queryByRole("listitem")).toBeNull();
    none.unmount();
    const loading = review(undefined);
    expect(loading.queryByText("이 기간에는 살펴볼 것이 없습니다.")).toBeNull();
    loading.unmount();
    const failed = review(undefined, <p>읽지 못함</p>);
    expect(failed.getByText("읽지 못함")).toBeTruthy();
    expect(failed.queryByText("이 기간에는 살펴볼 것이 없습니다.")).toBeNull();
  });
});

describe("세션 하나의 최대치", () => {
  const limits = {
    max_turn_seconds: 3600,
    session_cost_limit_usd: "25.00",
    session_token_limit: 10_000_000,
  };

  test("비용과 토큰 두 줄만 보이고, 토큰이 정해지지 않았으면 없음이다", () => {
    const set = show(<SessionLimitsCard limits={limits} />);
    expect(set.getByText("$25.00")).toBeTruthy();
    expect(set.getByText("10,000,000")).toBeTruthy();
    expect(set.container.querySelectorAll("dt")).toHaveLength(2);
    set.unmount();
    const open = show(
      <SessionLimitsCard limits={{ ...limits, session_token_limit: null }} />,
    );
    expect(open.getByText("없음")).toBeTruthy();
  });

  test("읽는 동안에는 $0.00이나 없음을 보이지 않는다", () => {
    const { container } = show(<SessionLimitsCard limits={undefined} />);
    expect(container.textContent).not.toContain("$0.00");
    expect(container.textContent).not.toContain("없음");
  });
});

describe("자리 시간", () => {
  const team = { id: crypto.randomUUID(), name: "플랫폼" };
  const rows: UsageSeatTimeResponse["rows"] = [
    { team, isolation_level: "standard", agent_count: 3, seat_seconds: 21_600 },
    { team, isolation_level: "highest", agent_count: 1, seat_seconds: 7200 },
    {
      team: null,
      isolation_level: "standard",
      agent_count: 0,
      seat_seconds: 1800,
    },
  ];

  test("수준별은 전용 VM과 표준을 늘 두고 팀을 더하며, 가벼움은 쓴 때만 둔다", () => {
    const usual = show(<SeatTimeByLevelCard rows={rows} />);
    expect(cells(usual.getByRole("table"))).toEqual([
      ["전용 VM", "2시간"],
      ["표준", "7시간"],
    ]);
    usual.unmount();
    const light = show(
      <SeatTimeByLevelCard
        rows={[
          {
            team,
            isolation_level: "reduced",
            agent_count: 1,
            seat_seconds: 3600,
          },
        ]}
      />,
    );
    expect(cells(light.getByRole("table"))).toEqual([
      ["전용 VM", "0시간"],
      ["표준", "0시간"],
      ["가벼움", "1시간"],
    ]);
  });

  test("정리된 세션이 빠진다는 글은 줄이 있든 없든 같다", () => {
    const words = "정리된 세션의 자리는 빠지므로";
    for (const given of [rows, [], undefined]) {
      const view = show(<SeatTimeByLevelCard rows={given} />);
      expect(view.container.textContent).toContain(words);
      view.unmount();
    }
  });

  test("팀별은 팀과 수준마다 한 줄이고, 한 시간이 안 되면 분으로 적는다", () => {
    const { getByRole } = show(<SeatTimeByTeamCard rows={rows} />);
    const table = getByRole("table");
    expect(cells(table).map((row) => row.at(-1))).toEqual([
      "6시간",
      "2시간",
      "30분",
    ]);
    expect(cells(table)[0]?.slice(1, 3)).toEqual(["표준", "3개"]);
    expect(cells(table)[2]?.[0]).toContain("에이전트 없음");
    // Each bar is a share of all the seat time: 6 h + 2 h + 30 min.
    expect(
      within(table).getAllByRole("meter")[0]?.getAttribute("aria-valuemax"),
    ).toBe("30600");
    expect(
      within(table)
        .getAllByRole("meter")
        .map((meter) => meter.getAttribute("aria-label")),
    ).toContain("플랫폼 전용 VM 자리 시간 비율");
  });

  test("자리를 쓴 세션이 없으면 팀별은 빈 줄로 말하고, 실패면 표 대신 실패를 둔다", () => {
    const none = show(<SeatTimeByTeamCard rows={[]} />);
    expect(none.getByText("이 기간에 자리를 쓴 세션이 없습니다.")).toBeTruthy();
    none.unmount();
    for (const Card of [SeatTimeByLevelCard, SeatTimeByTeamCard]) {
      const failed = show(<Card rows={undefined} error={<p>읽지 못함</p>} />);
      expect(failed.getByText("읽지 못함")).toBeTruthy();
      expect(failed.queryByRole("table")).toBeNull();
      failed.unmount();
    }
  });
});
