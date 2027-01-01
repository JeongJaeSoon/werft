import { describe, expect, test } from "bun:test";
import type { ApiClient } from "@werft-ai/client";
import type { UsageBreakdownResponse } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists, for every later file in the run too.
const { WerftProvider } = await import("../../provider.tsx");
const { foldBreakdown, UsageBreakdown, USAGE_BREAKDOWN_LIMIT } = await import(
  "./usage-breakdown.tsx"
);
const { USAGE_BREAKDOWN_MESSAGES } = await import(
  "./usage-breakdown-messages.ts"
);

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

const figures = (sessions: number, cost: string) => ({
  session_count: sessions,
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
  token_count: 1000 * sessions,
  cost_usd: cost,
});

const rows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    key: `a${i + 1}`,
    label: `agent-${i + 1}`,
    ...figures(1, (100 - i).toFixed(2)),
  }));

// What the API answers with limit=11 over `count` rows.
function limited(count: number): UsageBreakdownResponse {
  const all = rows(count);
  const past = all.slice(USAGE_BREAKDOWN_LIMIT);
  return {
    rows: all.slice(0, USAGE_BREAKDOWN_LIMIT),
    totals: figures(count, "1000"),
    rest: {
      row_count: past.length,
      ...figures(
        past.length,
        past.reduce((sum, row) => sum + Number(row.cost_usd), 0).toFixed(2),
      ),
    },
  };
}

const names = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("td")?.firstChild?.textContent);

/** The one line a phone shows under a row's name. */
const phoneLine = (row: HTMLElement) =>
  row.querySelector("[data-slot=table-summary]")?.textContent;

const card = (
  answer: UsageBreakdownResponse,
  by: "agent" | "model" = "agent",
) =>
  withPlatform(
    <UsageBreakdown
      by={by}
      answer={answer}
      find={undefined}
      onFind={() => {}}
      all={false}
      onShowAll={() => {}}
    />,
  );

describe("나눠 보기 카드", () => {
  test("11개는 접지 않고 다 보이며 찾기 칸이 없다", () => {
    const { getByRole, queryByRole } = card(limited(11));
    const table = getByRole("table", { name: "에이전트 나눠 보기" });
    expect(names(table)).toEqual(
      Array.from({ length: 11 }, (_, i) => `agent-${i + 1}`),
    );
    expect(queryByRole("searchbox")).toBeNull();
    expect(foldBreakdown(limited(11), true, false).rest).toBeUndefined();
  });

  test("12개는 10줄과 11째 줄·API의 나머지를 더한 '나머지 2개'이고 찾기 칸이 있다", () => {
    const answer = limited(12);
    expect(answer.rest?.row_count).toBe(1);
    const { getByRole } = card(answer);
    const table = getByRole("table", { name: "에이전트 나눠 보기" });
    expect(names(table)).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`),
      "나머지 2개모두 보기",
    ]);
    // agent-11 $90.00 + agent-12 $89.00, of $1,000.
    expect(foldBreakdown(answer, true, false).rest).toEqual({
      count: 2,
      sessionCount: 2,
      tokenCount: 2000,
      costUsd: 179,
      conversationUsd: 0,
      unknownCalls: 0,
      unknownConversationCalls: 0,
      totalUsd: 1000,
    });
    const rest = within(table)
      .getByText("나머지 2개")
      .closest("tr") as HTMLElement;
    expect(phoneLine(rest)).toContain("· 세션 2 · 토큰 2K · 전체의 17.9%");
    expect(
      within(rest).getByRole("button", { name: "모두 보기" }),
    ).toBeTruthy();
    expect(getByRole("searchbox", { name: "이름으로 찾기" })).toBeTruthy();
  });

  test("나머지의 대화 비용은 몫과 휴대폰 줄에 들고, 모델 나눔에는 들지 않는다", () => {
    const talk = (usd: string, unknown = 0) => ({
      call_count: 1,
      cost_usd: usd,
      cost_complete: true,
      by_class: {
        judgment_usd: usd,
        turn_usd: "0",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: usd, agent_usd: "0" },
      unknown_price_calls: {
        call_count: unknown,
        by_class: { judgment: unknown, turn: 0, summary: 0, other: 0 },
        by_requester: { person: unknown, agent: 0 },
      },
    });
    const base = limited(12);
    const answer: UsageBreakdownResponse = {
      rows: base.rows.map((row, i) =>
        i === 10
          ? {
              ...row,
              conversation: talk("5.00", 1),
              unknown_price: { call_count: 3, token_count: 10 },
            }
          : row,
      ),
      totals: { ...base.totals, conversation: talk("100.00") },
      rest: {
        ...(base.rest as NonNullable<typeof base.rest>),
        conversation: talk("6.00", 2),
      },
    };
    expect(foldBreakdown(answer, true, false).rest).toEqual({
      count: 2,
      sessionCount: 2,
      tokenCount: 2000,
      costUsd: 190,
      conversationUsd: 11,
      unknownCalls: 3,
      unknownConversationCalls: 3,
      totalUsd: 1100,
    });
    expect(foldBreakdown(answer, false, false).rest).toEqual({
      count: 2,
      sessionCount: 2,
      tokenCount: 2000,
      costUsd: 179,
      conversationUsd: 0,
      unknownCalls: 3,
      unknownConversationCalls: 0,
      totalUsd: 1000,
    });
    const { getByRole } = card(answer);
    const table = getByRole("table", { name: "에이전트 나눠 보기" });
    const rest = within(table)
      .getByText("나머지 2개")
      .closest("tr") as HTMLElement;
    // ($179 + $11) of ($1,000 + $100).
    expect(phoneLine(rest)).toContain("· 전체의 17.3%");
    // The figure stands in the column and in the phone line, both opening its
    // parts.
    expect(within(rest).getAllByText("$190.00 이상")).toHaveLength(2);
    expect(
      within(rest).getAllByText("세션 $179.00 · 대화 $11.00 · 단가 미상 6건"),
    ).toHaveLength(2);
    expect(within(rest).getByText("$11.00 이상")).toBeTruthy();
  });

  test("대화 호출이 모두 단가 미상이어도 대화 칸이 있다", () => {
    const conversation = {
      call_count: 2,
      cost_usd: "0",
      cost_complete: true,
      by_class: {
        judgment_usd: "0",
        turn_usd: "0",
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: "0", agent_usd: "0" },
      unknown_price_calls: {
        call_count: 2,
        by_class: { judgment: 0, turn: 2, summary: 0, other: 0 },
        by_requester: { person: 0, agent: 2 },
      },
    };
    const { getByRole } = card({
      rows: rows(1).map((row) => ({ ...row, conversation })),
      totals: { ...figures(1, "100"), conversation },
    });
    expect(getByRole("columnheader", { name: "그 가운데 대화" })).toBeTruthy();
  });

  test("줄마다의 비용을 더하면 전체 합계다: 접은 표의 나머지 줄까지", () => {
    const talk = (usd: string) => ({
      call_count: 1,
      cost_usd: usd,
      cost_complete: true,
      by_class: {
        judgment_usd: "0",
        turn_usd: usd,
        summary_usd: "0",
        other_usd: "0",
      },
      by_requester: { person_usd: usd, agent_usd: "0" },
    });
    const all = rows(12).map((row, i) => ({
      ...row,
      conversation: talk(`${i}.25`),
    }));
    const sessions = all.reduce((sum, row) => sum + Number(row.cost_usd), 0);
    const talks = all.reduce(
      (sum, row) => sum + Number(row.conversation.cost_usd),
      0,
    );
    const { getByRole } = card({
      rows: all,
      totals: {
        ...figures(12, sessions.toFixed(2)),
        conversation: talk(talks.toFixed(2)),
      },
    });
    const shown = within(getByRole("table", { name: "에이전트 나눠 보기" }))
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        Number(
          [...row.querySelectorAll("td")]
            .at(-2)
            ?.querySelector("[tabindex='0']")
            ?.textContent?.replace(/[$,]/g, ""),
        ),
      );
    expect(shown).toHaveLength(11);
    expect(shown.reduce((sum, usd) => sum + usd, 0)).toBeCloseTo(
      sessions + talks,
      2,
    );
  });

  test("휴대폰 줄에도 가격 모르는 호출 수가 남는다", () => {
    const answer: UsageBreakdownResponse = {
      rows: [
        {
          key: "a1",
          label: "agent-1",
          ...figures(1, "2.00"),
          unknown_price: { call_count: 3, token_count: 30 },
        },
      ],
      totals: figures(1, "2.00"),
    };
    const { getByRole } = card(answer);
    const row = within(
      getByRole("table", { name: "에이전트 나눠 보기" }),
    ).getAllByRole("row")[1] as HTMLElement;
    expect(phoneLine(row)).toContain("$2.00 이상");
    expect(phoneLine(row)).toContain("단가 미상 3건");
  });

  test("모두 보기로 나머지 줄이 사라지면 초점은 표로 가고, 찾은 결과는 알림 칸에 읽힌다", () => {
    const answer = limited(12);
    const view = (all: boolean, find?: string) => (
      <UsageBreakdown
        by="agent"
        answer={answer}
        find={find}
        onFind={() => {}}
        all={all}
        onShowAll={() => {}}
      />
    );
    const { getByRole, rerender } = withPlatform(view(false));
    getByRole("button", { name: "모두 보기" }).focus();
    rerender(
      <WerftProvider
        client={{} as ApiClient}
        locale="ko"
        renderLink={({ children }) => <span>{children}</span>}
      >
        {view(true)}
      </WerftProvider>,
    );
    expect(document.activeElement?.tagName).toBe("TABLE");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "에이전트 나눠 보기",
    );
    expect(getByRole("status").textContent).toBe("");
    rerender(
      <WerftProvider
        client={{} as ApiClient}
        locale="ko"
        renderLink={({ children }) => <span>{children}</span>}
      >
        {view(true, "agent")}
      </WerftProvider>,
    );
    expect(getByRole("status").textContent).toBe("맞는 이름 11개");
    expect(getByRole("searchbox").getAttribute("maxlength")).toBe("100");
  });

  test("모두 보기 답이 올 때 찾기 칸에서 치고 있으면 초점은 그대로다", () => {
    const answer = limited(12);
    const view = (all: boolean) => (
      <WerftProvider
        client={{} as ApiClient}
        locale="en"
        renderLink={({ children }) => <span>{children}</span>}
      >
        <UsageBreakdown
          by="agent"
          answer={answer}
          find={all ? "agent-12" : undefined}
          onFind={() => {}}
          all={all}
          onShowAll={() => {}}
        />
      </WerftProvider>
    );
    const { getByRole, rerender } = render(view(false));
    getByRole("searchbox").focus();
    rerender(view(true));
    expect(document.activeElement?.getAttribute("type")).toBe("search");
    expect(getByRole("status").textContent).toBe("11 names match");
    expect(USAGE_BREAKDOWN_MESSAGES.en.found("1")).toBe("1 name matches");
  });

  test("다 연 답이나 찾은 답은 접지 않는다", () => {
    const all: UsageBreakdownResponse = {
      rows: rows(30),
      totals: figures(30, "1000"),
    };
    expect(foldBreakdown(all, true, true).rows).toHaveLength(30);
    expect(foldBreakdown(all, true, false).rows).toHaveLength(10);
    expect(foldBreakdown(all, true, false).rest?.count).toBe(20);
  });

  test("휴대폰 줄 꼴: 이름 아래 비용, 세션, 토큰 한 줄", () => {
    const { getByRole } = card(limited(3), "model");
    const table = getByRole("table", { name: "모델 나눠 보기" });
    const first = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(phoneLine(first)).toBe("비용 $100.00 · 세션 1 · 토큰 1K");
  });

  test("모델 나눔에만 세션 비용이라는 안내가 붙는다", () => {
    const note =
      "세션 비용만 모델별로 나눕니다. 대화 비용은 들어 있지 않습니다.";
    const models = card(limited(3), "model");
    expect(models.getByText(note)).toBeTruthy();
    models.unmount();
    expect(card(limited(3)).queryByText(note)).toBeNull();
  });

  test("사람·팀 나눔은 제목·첫 열·빈 줄 이름을 그 나눔으로 쓴다", () => {
    const people = {
      rows: [
        { key: "u1", label: "Alice", ...figures(1, "3.00") },
        { key: null, label: null, ...figures(1, "1.00") },
      ],
      totals: figures(2, "4.00"),
    };
    const ko = withPlatform(
      <UsageBreakdown
        by="user"
        answer={people}
        find={undefined}
        onFind={() => {}}
        all={false}
        onShowAll={() => {}}
      />,
    );
    const table = ko.getByRole("table", { name: "사람 나눠 보기" });
    expect(within(table).getAllByRole("columnheader")[0]?.textContent).toBe(
      "사람",
    );
    expect(names(table)).toEqual(["Alice", "사람 없이 시작"]);
    ko.unmount();
    const ja = withPlatform(
      <UsageBreakdown
        by="team"
        answer={{ rows: [], totals: figures(0, "0") }}
        find={undefined}
        onFind={() => {}}
        all={false}
        onShowAll={() => {}}
      />,
      "ja",
    );
    expect(ja.getByRole("table", { name: "チーム別の内訳" })).toBeTruthy();
    expect(
      ja.getByText("この期間に費用を使ったチームはありません。"),
    ).toBeTruthy();
  });
});
