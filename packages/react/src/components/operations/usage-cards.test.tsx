import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { UsageCard } = await import("./usage-card.tsx");
const { UsageInitiatorSplit } = await import("./usage-initiator-split.tsx");
const { toolCallRows, UsageToolCallsCard } = await import(
  "./usage-tool-calls.tsx"
);
const { axisScale } = await import("./usage-trend.tsx");

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <WerftProvider
      client={{} as ApiClient}
      locale={locale}
      renderLink={({ children }) => <span>{children}</span>}
    >
      {node}
    </WerftProvider>,
  );
}

describe("y축 눈금", () => {
  test("세션 축은 1·2·5 × 10의 거듭제곱 간격이라 눈금이 늘 정수고 네 칸을 넘지 않는다", () => {
    const top = (peak: number) => {
      const { step, intervals } = axisScale(peak, true);
      return [step, intervals];
    };
    expect(top(0)).toEqual([1, 2]);
    expect(top(1)).toEqual([1, 2]);
    expect(top(4)).toEqual([1, 4]);
    expect(top(5)).toEqual([2, 3]);
    expect(top(9)).toEqual([5, 2]);
    expect(top(14)).toEqual([5, 3]);
    for (let peak = 1; peak <= 2000; peak += 1) {
      const { step, intervals } = axisScale(peak, true);
      expect(Number.isInteger(step)).toBe(true);
      expect(intervals).toBeLessThanOrEqual(4);
      expect(step * intervals).toBeGreaterThanOrEqual(peak);
    }
  });
});

describe("도구 호출 묶음", () => {
  /** `days` UTC dates from `first`: calls 1..10 again and again, a failure each fifth day. */
  const perDay = (first: string, days: number) =>
    Array.from({ length: days }, (_, i) => ({
      date: new Date(Date.parse(first) + i * 86_400_000)
        .toISOString()
        .slice(0, 10),
      calls: (i % 10) + 1,
      failed: i % 5 === 0 ? 1 : 0,
    }));
  const spans = (days: ReturnType<typeof perDay>) =>
    toolCallRows(days).rows.map((row) => [row.from, row.to, row.days]);

  test("90일은 bucket=auto의 주 13개다: 마지막 날부터 7일씩, 첫 묶음은 남은 6일이고 합은 날의 합이다", () => {
    // The period of the server's own 90-day test, 2026-09-18 to 2026-12-16:
    // it answers weeks starting 09-18 (6 days), 09-24, … 12-10 (7 days).
    const days = perDay("2026-09-18", 90);
    const { unit, rows } = toolCallRows(days);
    expect(unit).toBe("week");
    expect(rows).toHaveLength(13);
    const figures = rows.map((row) => [
      row.label,
      row.days,
      row.total,
      row.parts[0],
    ]);
    expect(figures.slice(0, 2)).toEqual([
      ["9/18–9/23", 6, 21, 2],
      ["9/24–9/30", 7, 40, 1],
    ]);
    expect(figures.at(-1)).toEqual(["12/10–12/16", 7, 49, 1]);
    expect(rows.slice(1).every((row) => row.days === 7)).toBe(true);
    expect(rows.reduce((sum, row) => sum + row.total, 0)).toBe(495);
    expect(rows.reduce((sum, row) => sum + (row.parts[0] ?? 0), 0)).toBe(18);
  });

  test("읽은 때에 끝나지 않은 날과 시간, 7일이 못 되는 주는 빗금이고, 읽은 때를 모르면 빗금이 없다", () => {
    const days = perDay("2026-12-14", 3);
    const open = (rows: ReturnType<typeof toolCallRows>["rows"]) =>
      rows.map((row) => row.open);
    expect(
      open(toolCallRows(days, undefined, "2026-12-16T05:06:00.000Z").rows),
    ).toEqual([false, false, true]);
    expect(
      open(toolCallRows(days, undefined, "2026-12-17T00:00:00.000Z").rows),
    ).toEqual([false, false, false]);
    expect(open(toolCallRows(days).rows)).toEqual([false, false, false]);
    const hours = ["04", "05"].map((hour) => ({
      since: `2026-12-16T${hour}:00:00.000Z`,
      calls: 1,
      failed: 0,
    }));
    expect(
      open(toolCallRows(days, hours, "2026-12-16T05:06:00.000Z").rows),
    ).toEqual([false, true]);
    expect(
      toolCallRows(perDay("2026-09-18", 90)).rows.map((row) => row.short),
    ).toEqual([true, ...Array(12).fill(false)]);

    const card = withPlatform(
      <UsageToolCallsCard
        perDay={days}
        refreshedAt="2026-12-16T05:06:00.000Z"
      />,
    );
    expect(
      card.getByRole("button", {
        name: "12/16 · 호출 3 · 실패 0 · 아직 세는 중",
      }),
    ).toBeTruthy();
    expect(card.getByText("빗금은 아직 끝나지 않은 기간입니다.")).toBeTruthy();
  });

  test("31일까지는 날마다, 32일부터 주다(bucket=auto의 31일 경계)", () => {
    expect(toolCallRows(perDay("2026-10-25", 30)).unit).toBe("day");
    expect(spans(perDay("2026-10-25", 30))).toHaveLength(30);
    expect(spans(perDay("2026-10-25", 30)).at(-1)).toEqual([
      "11/23",
      "11/23",
      1,
    ]);
    expect(spans(perDay("2026-10-25", 31))).toHaveLength(31);
    expect(toolCallRows(perDay("2026-10-25", 32)).unit).toBe("week");
    expect(spans(perDay("2026-10-25", 32))).toEqual([
      ["10/25", "10/28", 4],
      ["10/29", "11/4", 7],
      ["11/5", "11/11", 7],
      ["11/12", "11/18", 7],
      ["11/19", "11/25", 7],
    ]);
    expect(toolCallRows([]).rows).toEqual([]);
  });

  test("시간별 수가 오면 날 대신 시간마다 막대 하나고, 합과 막대의 값도 시간의 것이다", () => {
    const hours = Array.from({ length: 24 }, (_, i) => ({
      since: new Date(Date.UTC(2026, 9, 1, 13 + i)).toISOString(),
      calls: i,
      failed: i === 23 ? 2 : 0,
    }));
    const { getByRole, container } = withPlatform(
      <UsageToolCallsCard perDay={perDay("2026-10-01", 2)} perHour={hours} />,
    );
    const chart = getByRole("figure", { name: "시간별 도구 호출, 24시간" });
    expect(
      container.querySelector("[data-slot=tool-calls-figure]")?.textContent,
    ).toBe("276실패 2");
    const bars = within(chart).getAllByRole("button");
    expect(bars).toHaveLength(24);
    expect(bars.at(-1)?.getAttribute("aria-label")).toContain(
      "12:00 · 호출 23 · 실패 2",
    );
  });
});

// The breakdown totals of one period: $16.00 of sessions and $2.00 of
// conversation calls.
const SPLIT_TOTALS = {
  session_count: 8,
  input_tokens: 200,
  output_tokens: 0,
  cache_read_input_tokens: 600,
  cache_creation_input_tokens: 200,
  token_count: 1000,
  cost_usd: "16.000000",
  session_by_requester: { person_usd: "12.000000", agent_usd: "4.000000" },
  conversation: {
    call_count: 9,
    cost_usd: "2.000000",
    cost_complete: true,
    by_class: {
      judgment_usd: "0.600000",
      turn_usd: "1.200000",
      summary_usd: "0.200000",
      other_usd: "0",
    },
    by_requester: { person_usd: "1.500000", agent_usd: "0.500000" },
  },
};

const NO_TALK = {
  ...SPLIT_TOTALS.conversation,
  call_count: 0,
  cost_usd: "0",
  by_class: {
    judgment_usd: "0",
    turn_usd: "0",
    summary_usd: "0",
    other_usd: "0",
  },
  by_requester: { person_usd: "0", agent_usd: "0" },
};

const tableRows = (table: HTMLElement) =>
  [...table.querySelectorAll("[role=row]")].map((row) =>
    [...row.querySelectorAll("[role=cell]")].map((cell) => cell.textContent),
  );

describe("누가 시작했나 카드", () => {
  test("사람이 시작 + 에이전트 스스로 = 기간의 비용(세션 $16.00 + 대화 $2.00)", () => {
    const view = withPlatform(<UsageInitiatorSplit totals={SPLIT_TOTALS} />);
    expect(
      tableRows(view.getByRole("table", { name: "누가 시작했나" })).map(
        (cells) => [cells[0], cells[2], cells[3]],
      ),
    ).toEqual([
      ["사람이 시작", "$13.50", "75%"],
      ["에이전트 스스로 (루틴, 타이머)", "$4.50", "25%"],
    ]);
  });

  test("사람별 줄은 '사람이 시작' 아래 들여 쓰고, 대화 비용만이라고 한 줄로 밝힌다", () => {
    const person = (label: string | null, usd: string) => ({
      user_id: label ? crypto.randomUUID() : null,
      label,
      call_count: 1,
      cost_usd: usd,
      cost_complete: true,
    });
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={SPLIT_TOTALS}
        people={[person("Alice", "1.350000"), person(null, "0.150000")]}
        sessionsLink={(children) => <a href="/sessions">{children}</a>}
      />,
    );
    const rows = tableRows(view.getByRole("table", { name: "누가 시작했나" }));
    expect(rows.map((cells) => [cells[0], cells[2], cells[3]])).toEqual([
      ["사람이 시작", "$13.50", "75%"],
      ["그 가운데 대화 호출, 사람별", undefined, undefined],
      ["Alice", "$1.35", "8%"],
      ["사람 없는 key", "$0.15", "1%"],
      ["에이전트 스스로 (루틴, 타이머)", "$4.50", "25%"],
    ]);
    const alice = view.getByText("Alice").closest('[role="cell"]');
    expect(alice?.className).toContain("ps-4");
    // One line a row: a label too long for its cell ends in "…".
    expect(
      view.getByText("에이전트 스스로 (루틴, 타이머)").className,
    ).toContain("truncate");
    // No task-session part, so nothing links to the session list.
    expect(view.queryByRole("link")).toBeNull();
    view.unmount();
  });

  test("대화 호출 비용의 종류는 턴·판단·요약 셋이고 몫은 대화 비용 대비, 기타는 0이 아닐 때만", () => {
    const view = withPlatform(<UsageInitiatorSplit totals={SPLIT_TOTALS} />);
    expect(
      tableRows(view.getByRole("table", { name: "대화 호출 비용의 종류" })).map(
        (cells) => [cells[0], cells[2], cells[3]],
      ),
    ).toEqual([
      ["대화 턴", "$1.20", "60%"],
      ["끼어들지 판단", "$0.60", "30%"],
      ["채널 요약", "$0.20", "10%"],
    ]);
    view.unmount();
    const legacy = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          conversation: {
            ...SPLIT_TOTALS.conversation,
            by_class: {
              judgment_usd: "0.600000",
              turn_usd: "1.000000",
              summary_usd: "0.200000",
              other_usd: "0.200000",
            },
          },
        }}
      />,
    );
    expect(
      tableRows(
        legacy.getByRole("table", { name: "대화 호출 비용의 종류" }),
      ).map((cells) => cells[0]),
    ).toEqual(["대화 턴", "끼어들지 판단", "채널 요약", "기타"]);
    legacy.unmount();
  });

  test("대화 비용이 없는 기간에는 종류 표가 없다", () => {
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={{ ...SPLIT_TOTALS, conversation: NO_TALK }}
      />,
    );
    expect(view.getByRole("table", { name: "누가 시작했나" })).toBeTruthy();
    expect(
      view.queryByRole("table", { name: "대화 호출 비용의 종류" }),
    ).toBeNull();
  });

  test("단가 미상 대화 호출은 시킨 쪽과 종류의 줄에 적고, 금액이 없으면 금액 미상이다", () => {
    const rows = (
      conversation: typeof SPLIT_TOTALS.conversation,
      sessions: { person_usd: string; agent_usd: string },
    ) => {
      const view = withPlatform(
        <UsageInitiatorSplit
          totals={{
            ...SPLIT_TOTALS,
            session_by_requester: sessions,
            conversation: {
              ...conversation,
              unknown_price_calls: {
                call_count: 6,
                by_class: { judgment: 0, turn: 3, summary: 2, other: 1 },
                by_requester: { person: 4, agent: 2 },
              },
            },
          }}
        />,
      );
      const read = ["누가 시작했나", "대화 호출 비용의 종류"].map((name) =>
        tableRows(view.getByRole("table", { name })).map((cells) => [
          cells[0],
          cells[2],
          cells[3],
        ]),
      );
      view.unmount();
      return read;
    };
    expect(
      rows(SPLIT_TOTALS.conversation, SPLIT_TOTALS.session_by_requester),
    ).toEqual([
      [
        ["사람이 시작", "$13.50+ 단가 미상 4건", "75%"],
        ["에이전트 스스로 (루틴, 타이머)", "$4.50+ 단가 미상 2건", "25%"],
      ],
      [
        ["대화 턴", "$1.20+ 단가 미상 3건", "60%"],
        ["끼어들지 판단", "$0.60", "30%"],
        ["채널 요약", "$0.20+ 단가 미상 2건", "10%"],
        ["기타", "금액 미상단가 미상 1건", "—"],
      ],
    ]);
    expect(rows(NO_TALK, { person_usd: "16.000000", agent_usd: "0" })).toEqual([
      [
        ["사람이 시작", "$16.00+ 단가 미상 4건", "100%"],
        ["에이전트 스스로 (루틴, 타이머)", "금액 미상단가 미상 2건", "—"],
      ],
      [
        ["대화 턴", "금액 미상단가 미상 3건", "—"],
        ["끼어들지 판단", "$0.00", "0%"],
        ["채널 요약", "금액 미상단가 미상 2건", "—"],
        ["기타", "금액 미상단가 미상 1건", "—"],
      ],
    ]);
  });

  test("단가 미상 호출은 어느 쪽인지 몰라 두 줄 아래 한 줄로 적는다", () => {
    const view = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    expect(view.getByText("+ 단가 미상 2건")).toBeTruthy();
    view.unmount();
    // Nothing of known price: the two parts say no amount, not a free $0.00.
    const unpriced = withPlatform(
      <UsageInitiatorSplit
        totals={{
          ...SPLIT_TOTALS,
          cost_usd: "0",
          session_by_requester: { person_usd: "0", agent_usd: "0" },
          conversation: { ...NO_TALK, call_count: 9 },
          unknown_price: { call_count: 2, token_count: 45 },
        }}
      />,
    );
    expect(
      tableRows(unpriced.getByRole("table", { name: "누가 시작했나" })).map(
        (cells) => cells[2],
      ),
    ).toEqual(["금액 미상", "금액 미상"]);
    expect(unpriced.getByText("단가 미상 2건")).toBeTruthy();
    unpriced.unmount();
  });

  test("사람의 대화 호출이 모두 단가 미상이면 $0.00이 아니라 금액 미상이고, 일부면 금액 아래에 수를 적는다", () => {
    const person = (label: string, usd: string, calls?: number) => ({
      user_id: crypto.randomUUID(),
      label,
      call_count: 5,
      cost_usd: usd,
      cost_complete: true,
      ...(calls === undefined ? {} : { unknown_price_call_count: calls }),
    });
    const rows = (totals: typeof SPLIT_TOTALS) => {
      const view = withPlatform(
        <UsageInitiatorSplit
          totals={totals}
          people={[
            person("Alice", "1.350000", 2),
            person("Bob", "0", 3),
            person("Carol", "0", 0),
            // An API from before the count.
            person("Dave", "0"),
          ]}
        />,
      );
      const read = tableRows(
        view.getByRole("table", { name: "누가 시작했나" }),
      ).map((cells) => [cells[0], cells[2], cells[3]]);
      view.unmount();
      return read;
    };
    expect(rows(SPLIT_TOTALS).slice(2, 6)).toEqual([
      ["Alice", "$1.35+ 단가 미상 2건", "8%"],
      ["Bob", "금액 미상단가 미상 3건", "—"],
      ["Carol", "$0.00", "0%"],
      ["Dave", "$0.00", "0%"],
    ]);
    // The part they are in: no amount either when it holds nothing else.
    expect(rows(SPLIT_TOTALS)[0]).toEqual(["사람이 시작", "$13.50", "75%"]);
    expect(
      rows({
        ...SPLIT_TOTALS,
        session_by_requester: { person_usd: "0", agent_usd: "16.000000" },
        conversation: {
          ...SPLIT_TOTALS.conversation,
          by_requester: { person_usd: "0", agent_usd: "2.000000" },
        },
      })[0],
    ).toEqual(["사람이 시작", "금액 미상", "—"]);
  });

  test("읽는 동안에도 두 줄의 이름을 둔다", () => {
    const view = withPlatform(<UsageInitiatorSplit totals={undefined} />);
    expect(
      tableRows(view.getByRole("table", { name: "누가 시작했나" })).map(
        (cells) => cells[0],
      ),
    ).toEqual(["사람이 시작", "에이전트 스스로 (루틴, 타이머)"]);
    expect(view.queryByText("작업 세션")).toBeNull();
  });
});

describe("카드 틀", () => {
  test("제목 줄 끝의 단추 자리는 비용·실행 자리 카드만 받는다", () => {
    const { container } = withPlatform(
      <>
        <UsageCard
          card="cost"
          title="비용 추이"
          views={<button type="button">자세히</button>}
        >
          {null}
        </UsageCard>
        {/* @ts-expect-error A card with one view takes no control. */}
        <UsageCard card="seatTime" title="자리 시간" views={<span />}>
          {null}
        </UsageCard>
      </>,
    );
    expect(
      // The mockup's name for a card, which the layout checks look for.
      [...container.querySelectorAll('[data-slot="card"]')].map((card) =>
        card.getAttribute("data-card"),
      ),
    ).toEqual(["cost", "seatTime"]);
    expect(
      container.querySelectorAll('[data-card="cost"] [data-views]').length,
    ).toBe(1);
  });
});
