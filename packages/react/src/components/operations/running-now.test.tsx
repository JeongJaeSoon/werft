import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiClient } from "@werft-ai/client";
import type { InstallationLimitsResponse } from "@werft-ai/contracts";
import type {
  ExecutionQueueAgent,
  ExecutionQueueFlow,
  SeatSession,
} from "@werft-ai/contracts/execution-queue";
import { withQueryScope } from "@werft-ai/core";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";

const { render, within } = await setupDom();
const { WerftProvider } = await import("../../provider.tsx");
const { AgentsNowCard, QueueLineCard, SeatSessionsCard, StorageCard } =
  await import("./running-now.tsx");

const client = withQueryScope({} as ApiClient, {
  actor: "user:u-1",
  workspace: "w-1",
});

function withPlatform(node: ReactNode, locale: "ko" | "en" | "ja" = "ko") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={client}
        locale={locale}
        renderLink={({ children, ...link }) => (
          <a href={"id" in link ? `/sessions/${link.id}` : "/"}>{children}</a>
        )}
      >
        {node}
      </WerftProvider>
    </QueryClientProvider>,
  );
}

const pairs = (container: ParentNode) =>
  [...container.querySelectorAll("dt")].map((term) => [
    term.textContent,
    term.nextElementSibling?.textContent,
  ]);

const rows = (container: ParentNode) =>
  [...container.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  );

const LIMITS = {
  scope: "installation",
  refreshed_at: "2026-12-06T12:00:00.000Z",
  limits: {
    execution_slot_limit: 10,
    execution_seats_basis: "computed",
    storage_limit_bytes: 1_073_741_824,
    max_turn_seconds: 3600,
    session_cost_limit_usd: null,
    session_token_limit: null,
    provider_max_retries: 3,
  },
  usage: {
    execution_slots_used: 4,
    queued_input_count: 0,
    sessions_in_line: 2,
    storage: {
      used_bytes: 412_090_368,
      accounted_content: ["input_messages"],
      updated_at: "2026-12-06T12:00:00.000Z",
    },
    outputs: {
      used_bytes: 1_288_490_189,
      updated_at: "2026-12-06T12:00:00.000Z",
      complete: true,
    },
    archived_events: { used_bytes: 0, updated_at: null },
  },
} as unknown as InstallationLimitsResponse;

function flow(over: Partial<ExecutionQueueFlow> = {}): ExecutionQueueFlow {
  const inLine = Array<number | null>(1440).fill(0);
  // Seven in line at 02:00, three at 23:30, and a minute not recorded.
  inLine[120] = 7;
  inLine[1410] = 3;
  inLine[1420] = null;
  return {
    window_sec: 3600,
    refreshed_at: "2026-12-07T00:00:00.000Z",
    ended_turns: 41,
    claim_wait_p95_ms: 8200,
    history: {
      from: "2026-12-06T00:00:00.000Z",
      minute_sec: 60,
      sessions_in_line: inLine,
      execution_slots_used: inLine,
      execution_slot_limit: inLine,
    },
    ...over,
  } as ExecutionQueueFlow;
}

const clock = (iso: string) =>
  [new Date(iso).getHours(), new Date(iso).getMinutes()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

describe("QueueLineCard", () => {
  test("names the span's longest line and when, the wait, the work ended and the seats' basis", () => {
    const view = withPlatform(
      <QueueLineCard
        flow={flow()}
        limits={LIMITS}
        span="hour"
        rulesLink={(label) => <a href="/rules">{label}</a>}
      />,
    );
    expect(pairs(view.container)).toEqual([
      ["가장 길었던 줄", `3개 · ${clock("2026-12-06T23:30:00.000Z")}`],
      ["줄에서 기다린 시간", "95%가 8.2초 안에 시작"],
      ["끝난 일", "41개"],
      ["자리 수의 바탕", "서버 메모리로 계산"],
    ]);
    expect(
      view.getByText(/기다린 시간과 끝난 일은 지난 1시간의 값입니다\./),
    ).toBeTruthy();
    expect(
      view.getByRole("link", { name: "먼저 내주는 기준 보기" }),
    ).toBeTruthy();
    view.unmount();
    const day = withPlatform(
      <QueueLineCard flow={flow()} limits={LIMITS} span="day" />,
    );
    expect(pairs(day.container)[0]).toEqual([
      "가장 길었던 줄",
      `7개 · ${clock("2026-12-06T02:00:00.000Z")}`,
    ]);
  });

  test("tells no line from one that was not recorded, and no work from work that took no time", () => {
    const quiet = flow({ ended_turns: null, claim_wait_p95_ms: null });
    const view = withPlatform(
      <QueueLineCard
        flow={{
          ...quiet,
          history: {
            ...(quiet.history as NonNullable<ExecutionQueueFlow["history"]>),
            sessions_in_line: [null, 0, 0],
          },
        }}
        limits={LIMITS}
        span="hour"
      />,
    );
    expect(pairs(view.container).slice(0, 3)).toEqual([
      ["가장 길었던 줄", "없음"],
      ["줄에서 기다린 시간", "시작한 일 없음"],
      ["끝난 일", "없음"],
    ]);
    view.unmount();
    const older = withPlatform(
      <QueueLineCard
        flow={flow({ history: undefined })}
        limits={LIMITS}
        span="hour"
      />,
    );
    expect(pairs(older.container)[0]).toEqual(["가장 길었던 줄", "기록 없음"]);
  });

  test("limits that could not be read, or are older, leave their row out", () => {
    const older = {
      ...LIMITS,
      limits: { ...LIMITS.limits, execution_seats_basis: undefined },
    } as unknown as InstallationLimitsResponse;
    for (const limits of [null, older]) {
      const view = withPlatform(
        <QueueLineCard flow={flow()} limits={limits} span="hour" />,
      );
      expect(pairs(view.container).map(([label]) => label)).toEqual([
        "가장 길었던 줄",
        "줄에서 기다린 시간",
        "끝난 일",
      ]);
      view.unmount();
    }
  });
});

describe("SeatSessionsCard", () => {
  const session = (over: Partial<SeatSession> = {}): SeatSession =>
    ({
      session_id: crypto.randomUUID(),
      title: "Release notes",
      agent: { id: crypto.randomUUID(), name: "Writer" },
      created_by: { user_id: crypto.randomUUID(), display_name: "Alice" },
      status: "running",
      held_since: "2026-12-06T10:28:00.000Z",
      ...over,
    }) as SeatSession;
  const at = "2026-12-06T12:00:00.000Z";

  test("a row links to its session and says who asked, how long it held its seat and its status", () => {
    const first = session();
    const own = session({
      title: null,
      agent: null,
      created_by: null,
      status: "needs_input",
      // The api's clock may be a moment behind its database's.
      held_since: "2026-12-06T12:00:01.000Z",
    });
    const view = withPlatform(
      <SeatSessionsCard sessions={[first, own]} readAt={at} />,
    );
    const text = rows(view.container);
    expect(text[0]?.slice(1)).toEqual([
      "Writer",
      // The two letters that stand in for a photo, then the name.
      "ALAlice",
      "1시간 32분",
      "작업: 진행 중",
    ]);
    expect(text[1]?.slice(1)).toEqual([
      "에이전트 없음",
      "에이전트 스스로",
      "0.0초",
      "작업: 답변 대기",
    ]);
    // A dot and its word, as in the session list, not a pill.
    expect(view.container.querySelector(".werft-status")).toBeNull();
    expect(
      view.getAllByRole("link").map((link) => link.getAttribute("href")),
    ).toEqual([`/sessions/${first.session_id}`, `/sessions/${own.session_id}`]);
    // A session whose title is withheld is named by its id, never as untitled.
    expect(view.getAllByRole("link")[1]?.textContent).toBe(
      own.session_id.slice(0, 8),
    );
  });

  test("the words about sessions out of view are the same with rows, with none and while it is read", () => {
    const words = [undefined, [], [session()]].map((sessions) => {
      const view = withPlatform(
        <SeatSessionsCard sessions={sessions} readAt={at} />,
      );
      const note = view.getByText(
        "볼 수 없는 세션은 나오지 않습니다.",
      ).outerHTML;
      expect(view.getByRole("table").getAttribute("aria-busy")).toBe(
        String(sessions === undefined),
      );
      view.unmount();
      return note;
    });
    expect(new Set(words).size).toBe(1);
    const empty = withPlatform(<SeatSessionsCard sessions={[]} readAt={at} />);
    expect(empty.getByText("보여 줄 세션이 없습니다.")).toBeTruthy();
  });
});

describe("StorageCard", () => {
  test("shows the stored input against its limit and the outputs, which may be a lower bound", () => {
    const view = withPlatform(<StorageCard limits={LIMITS} />);
    expect(view.container.textContent).toContain("393 MB / 1 GB");
    expect(pairs(view.container)).toEqual([["결과물", "1.2 GB"]]);
    expect(view.getByRole("meter", { name: "입력 보관 사용률" })).toBeTruthy();
    view.unmount();
    const short = withPlatform(
      <StorageCard
        limits={
          {
            ...LIMITS,
            usage: {
              ...LIMITS.usage,
              outputs: { ...LIMITS.usage.outputs, complete: false },
            },
          } as InstallationLimitsResponse
        }
      />,
    );
    expect(pairs(short.container)).toEqual([["결과물", "1.2 GB 이상"]]);
  });
});

describe("AgentsNowCard", () => {
  const agent = (
    name: string | null,
    over: Partial<ExecutionQueueAgent> = {},
  ): ExecutionQueueAgent =>
    ({
      agent: name === null ? null : { id: name, slug: name, name },
      sessions: { running: 0, needs_input: 0, idle: 0 },
      seat_line: null,
      model_line: null,
      ...over,
    }) as ExecutionQueueAgent;
  const card = (
    agents: readonly ExecutionQueueAgent[] | undefined,
    counted = true,
  ) => (
    <AgentsNowCard
      agents={agents}
      counted={counted}
      agentLink={(id, link) => (
        <a href={`/agents/${id}`} className={link.className}>
          {link.children}
        </a>
      )}
    />
  );

  test("each agent's three counts, and its waits told apart by which line they are in", () => {
    const view = withPlatform(
      card([
        agent("Reviewer", {
          sessions: { running: 1, needs_input: 3, idle: 6 },
          seat_line: { waiting: 3, oldest_wait_sec: 420 },
          model_line: { waiting: 5, oldest_wait_sec: 95 },
        }),
        agent(null, { sessions: { running: 0, needs_input: 0, idle: 2 } }),
      ]),
    );
    const [first, second] = rows(view.container);
    expect(first?.slice(1)).toEqual([
      "1",
      "3",
      "6",
      "3 실행 자리 · 가장 오래 7분5 모델 호출 · 가장 오래 1분",
    ]);
    expect(second?.slice(1)).toEqual(["0", "0", "2", "0"]);
    expect(second?.[0]).toContain("에이전트 없음");
    expect(
      view.getByRole("link", { name: "Reviewer" }).getAttribute("href"),
    ).toBe("/agents/Reviewer");
    expect(view.getByText(/맨 위의 숫자와 같습니다/)).toBeTruthy();
  });

  test("the lines have a column only while some agent waits in one", () => {
    const heads = (view: ReturnType<typeof withPlatform>) =>
      view.getAllByRole("columnheader").map((head) => head.textContent);
    const quiet = withPlatform(card([agent("Reviewer"), agent("Triage")]));
    expect(heads(quiet)).not.toContain("줄 섬");
    quiet.unmount();
    const waiting = withPlatform(
      card([
        agent("Reviewer"),
        agent("Triage", { model_line: { waiting: 1, oldest_wait_sec: 4 } }),
      ]),
    );
    expect(heads(waiting)).toContain("줄 섬");
  });

  test("an api that sends no counts reads as unknown, not zero, and claims no sum", () => {
    const view = withPlatform(
      card(
        [
          agent("Triage", {
            sessions: undefined,
            seat_line: { waiting: 1, oldest_wait_sec: 4 },
          }),
        ],
        false,
      ),
    );
    expect(rows(view.container)[0]?.slice(1, 4)).toEqual([
      "모름",
      "모름",
      "모름",
    ]);
    expect(view.queryByText(/맨 위의 숫자와 같습니다/)).toBeNull();
  });

  test("says nothing runs or waits, or of an api without counts that nothing waits, in every language", () => {
    for (const [locale, words, counted] of [
      ["ko", "지금 일하거나 기다리는 에이전트가 없습니다.", true],
      ["en", "No agent is working or waiting now.", true],
      ["ja", "現在動いている、または待機中のエージェントはありません。", true],
      ["ko", "지금 줄 선 에이전트가 없습니다.", false],
      ["en", "No agent is in line now.", false],
      ["ja", "現在列に並んでいるエージェントはありません。", false],
    ] as const) {
      const view = withPlatform(card([], counted), locale);
      const table = view.getByRole("table");
      expect(within(table).getByText(words)).toBeTruthy();
      expect(table.getAttribute("aria-busy")).toBe("false");
      view.unmount();
    }
  });
});
