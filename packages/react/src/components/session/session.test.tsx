import { afterEach, describe, expect, jest, test } from "bun:test";
import { SESSION_STATE_VALUES, type SessionSummary } from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import { act } from "react";
import { sessionsEn, sessionsJa, sessionsKo } from "../../messages/sessions.ts";
import type { SessionRowMessages } from "./session-row.tsx";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { SESSION_NARROW_TEMPLATE, SESSION_TEMPLATE, SessionRow } = await import(
  "./session-row.tsx"
);
const { sessionReminderOf } = await import("./session-overview.tsx");
const { StatusLabel } = await import("../status/status-label.tsx");
const { withWaitPlace } = await import("./session-status-label.tsx");

// One track per column: minmax(0,…), fixed, or as wide as the column's content.
const TRACK = /^(minmax\((0|\d+px),[\d.]+fr\)|\d+px|max-content)$/;
test.each([
  [SESSION_TEMPLATE, 4],
  [SESSION_NARROW_TEMPLATE, 3],
])("세션 표 열 정의 %s는 열마다 트랙 하나다", (columns, count) => {
  const tracks = columns.split(" ");
  expect(tracks).toHaveLength(count);
  for (const track of tracks) expect(track).toMatch(TRACK);
});

const ROW_MESSAGES: SessionRowMessages = {
  status: (status) => `status:${status}`,
  reason: (reason) => `reason:${reason}`,
  statusAxis: "work",
  runtime: "runtime",
  lastEvent: "last",
  created: "created",
  queuedTurns: (count) => `queued:${count}`,
  none: "none",
};

const SESSION: SessionSummary = {
  id: "0192f0c4-7d3a-7b4e-9f00-000000000001",
  title: null,
  title_deleted_at: null,
  agent: null,
  preview: false,
  agent_hidden: false,
  created_by: null,
  channel: null,
  slack_permalink: null,
  slack_channel: null,
  revision: 3,
  admission_state: "active",
  status: "running",
  runtime: {
    connection_id: "anthropic-main",
    kind: "claude_agent_sdk",
    version: "1.2.3",
    model: "model-claude-default",
    permission_mode: "default",
  },
  model: "model-claude-default",
  repository_id: null,
  repository: null,
  current_turn_id: null,
  queued_turn_count: 2,
  turn_time_ms: 0,
  last_turn_cut_off: false,
  last_event_at: null,
  created_at: "2026-10-21T01:00:00.000Z",
  updated_at: "2026-10-21T01:00:00.000Z",
};

describe("SessionRow", () => {
  test("the row says the session's state, which its status alone does not tell", () => {
    const stateOf = (session: SessionSummary) => {
      const { container, unmount } = render(
        <SessionRow
          session={session}
          renderLink={(link) => <a href="/sessions/abc" {...link} />}
          messages={ROW_MESSAGES}
        />,
      );
      const label = container.querySelector("[data-axis=session]");
      const read = [label?.getAttribute("data-state"), label?.textContent];
      unmount();
      return read;
    };
    const cutOff = { ...SESSION, status: "idle", last_turn_cut_off: true };
    expect(stateOf(cutOff as SessionSummary)).toEqual([
      "cut_off",
      "work: status:cut_off",
    ]);
    expect(stateOf({ ...SESSION, last_turn_cut_off: true })).toEqual([
      "running",
      "work: status:running",
    ]);
  });

  test("행 전체를 여는 링크가 전체 id로 읽히고 런타임과 대기 작업을 그린다", () => {
    const { getByRole, container } = render(
      <SessionRow
        session={SESSION}
        renderLink={(link) => <a href="/sessions/abc" {...link} />}
        messages={ROW_MESSAGES}
      />,
    );
    const link = getByRole("link", { name: SESSION.id });
    expect(link.getAttribute("href")).toBe("/sessions/abc");
    expect(link.dataset.slot).toBe("grid-table-row-opener");
    expect(link.closest('[role="cell"]')).toBeTruthy();
    const row = link.closest('[role="row"]');
    expect(row?.querySelectorAll("a")).toHaveLength(1);
    expect(
      Array.from(row?.children ?? []).every(
        (cell) => cell.getAttribute("role") === "cell",
      ),
    ).toBe(true);
    expect(link.closest('[role="cell"]')?.textContent).toBe(SESSION.id);
    const text = container.textContent ?? "";
    for (const part of [
      "work: status:running",
      "queued:2",
      "runtime: anthropic-main · claude_agent_sdk 1.2.3",
    ]) {
      expect(text).toContain(part);
    }
  });

  test("renderLink가 fragment를 돌려줘도 링크가 행을 덮고 포커스를 보인다", () => {
    const { getByRole } = render(
      <SessionRow
        session={SESSION}
        renderLink={(link) => (
          <>
            <a href="/sessions/abc" {...link} />
          </>
        )}
        messages={ROW_MESSAGES}
      />,
    );
    const link = getByRole("link", { name: SESSION.id });
    expect(link.className).toContain("absolute inset-0");
    expect(link.className).toContain("focus-visible:outline-2");
    // Still the row's opener, for the row's hover fill and cell rules.
    expect(link.dataset.slot).toBe("grid-table-row-opener");
  });

  test.each(SESSION_STATE_VALUES)(
    "a session at %s wears one badge in the list row",
    (state) => {
      const session = { ...SESSION, state, state_reason: null };
      const badges = (container: HTMLElement) =>
        [...container.querySelectorAll(".werft-status")].map(
          (label) => label.textContent,
        );
      const row = render(
        <SessionRow
          session={session}
          renderLink={(link) => <a href="/sessions/abc" {...link} />}
          messages={ROW_MESSAGES}
        />,
      );
      expect(badges(row.container)).toEqual([`work: status:${state}`]);
    },
  );
});

describe("sessionReminderOf", () => {
  const at = "2026-11-23T01:20:00.000Z";
  const of = (wakeup: unknown) =>
    sessionReminderOf({ ...SESSION, wakeup } as SessionSummary);

  test("reads a wakeup still to come and one that went without firing", () => {
    expect(of({ state: "next", at })).toEqual({
      state: "next",
      at: "2026-11-23T01:20:00.000Z",
    });
    expect(of({ state: "paused", at })).toEqual({
      state: "paused",
      at: "2026-11-23T01:20:00.000Z",
    });
  });

  test.each([
    [{ state: "later", at }],
    [{ state: "toString", at }],
    [{ state: "next" }],
    [{ state: "next", at: "soon" }],
    [null],
    [undefined],
  ])("reads none from a wakeup it cannot read: %o", (wakeup) => {
    expect(of(wakeup)).toBeNull();
  });

  test("reads none from a summary without the field, as from an older server", () => {
    expect(sessionReminderOf(SESSION)).toBeNull();
  });
});

describe("a session whose worker waits for room", () => {
  afterEach(() => jest.useRealTimers());

  const at = "2026-10-21T01:00:00.000Z";
  const waiting: SessionSummary = {
    ...SESSION,
    status: "queued",
    wait_reason: "waiting_for_capacity",
    waiting_since: at,
  };

  const rowOf = (session: SessionSummary) => (
    <SessionRow
      session={session}
      renderLink={(link) => <a href="/sessions/abc" {...link} />}
      messages={ROW_MESSAGES}
    />
  );
  const WAITS = "reason:waiting_for_slot";

  test("the row says small that it waits for a slot, only once it has waited 30 seconds", () => {
    jest.useFakeTimers({ now: new Date(Date.parse(at) + 10_000) });
    const { container } = render(rowOf(waiting));
    expect(container.textContent).not.toContain(WAITS);
    act(() => jest.advanceTimersByTime(20_000));
    expect(container.textContent).toContain(WAITS);
    // The word beside it stays the state's own.
    expect(
      container.querySelector('[data-axis="session"]')?.textContent,
    ).toContain("status:queued");
  });

  test("a wait begun after the screen opened is counted from its own start", () => {
    jest.useFakeTimers({ now: new Date(at) });
    const { container, rerender } = render(
      rowOf({ ...waiting, wait_reason: null }),
    );
    act(() => jest.advanceTimersByTime(10 * 60_000));
    const since = new Date(Date.parse(at) + 10 * 60_000).toISOString();
    rerender(rowOf({ ...waiting, waiting_since: since }));
    expect(container.textContent).not.toContain(WAITS);
    act(() => jest.advanceTimersByTime(30_000));
    expect(container.textContent).toContain(WAITS);
  });

  test("a wait no free slot ends says nothing", () => {
    jest.useFakeTimers({ now: new Date(Date.parse(at) + 31_000) });
    const { container } = render(
      rowOf({ ...waiting, wait_reason: "waiting_for_isolation" }),
    );
    expect(container.textContent).toContain("status:queued");
    expect(container.textContent).not.toContain("reason:");
  });

  test("the detail counts its place in line, and past the counted head says only that", () => {
    const place = {
      at: (n: number) => `줄 ${n}번째`,
      past: (n: number) => `줄 ${n}번째 뒤`,
    };
    expect(withWaitPlace("차례", { place: 3, counted: 50 }, place)).toBe(
      "차례 · 줄 3번째",
    );
    expect(withWaitPlace("차례", { place: null, counted: 50 }, place)).toBe(
      "차례 · 줄 50번째 뒤",
    );
    expect(withWaitPlace("차례", null, place)).toBe("차례");
    expect(withWaitPlace("차례", undefined, place)).toBe("차례");
  });
});

describe("rows' relative time", () => {
  afterEach(() => jest.useRealTimers());

  const at = "2026-10-21T01:00:00.000Z";
  const shown = (container: HTMLElement) =>
    container.querySelector("time")?.textContent;

  test("now가 없으면 행이 분마다 다시 읽어 'N분 전'이 늘어난다", () => {
    jest.useFakeTimers({ now: new Date(at) });
    const row = render(
      <SessionRow
        session={{ ...SESSION, last_event_at: at }}
        renderLink={(link) => <a href="/sessions/abc" {...link} />}
        messages={ROW_MESSAGES}
      />,
    );
    expect(shown(row.container)).toBe("방금");
    act(() => jest.advanceTimersByTime(3 * 60_000));
    expect(shown(row.container)).toBe("3분 전");
  });

  test("now를 주면 그 시각부터 세고 정확한 시각은 툴팁 설명으로 둔다", () => {
    const { container } = render(
      <SessionRow
        session={{ ...SESSION, last_event_at: at }}
        renderLink={(link) => <a href="/sessions/abc" {...link} />}
        messages={ROW_MESSAGES}
        now={Date.parse(at) + 12 * 60_000}
      />,
    );
    const time = container.querySelector("time") as HTMLElement;
    expect(time.textContent).toBe("12분 전");
    expect(time.tabIndex).toBe(0);
    expect(
      document.getElementById(time.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("2026년 10월 21일 10:00:00 GMT+9");
  });
});

describe("StatusLabel dot", () => {
  test("점은 배지 없이 색 점과 글자이고 작업 중은 진행 중 점이다", () => {
    const { container } = render(
      <>
        <StatusLabel
          appearance="dot"
          axis="session"
          state="needs_input"
          detail="12분"
        />
        <StatusLabel appearance="dot" axis="session" state="running" />
      </>,
    );
    const [waiting, running] = [...container.children] as HTMLElement[];
    expect(waiting?.className).not.toContain("werft-status");
    expect(waiting?.getAttribute("data-tone")).toBe("attention");
    expect(waiting?.textContent).toBe("세션: 답변 대기 · 12분");
    const ring = running?.querySelector('[aria-hidden="true"]');
    expect(ring?.getAttribute("data-status")).toBe("run");
    expect(ring?.className).not.toContain("border-r-transparent");
  });

  test("기본은 지금처럼 배지다", () => {
    const { container } = render(<StatusLabel axis="session" state="idle" />);
    expect(container.querySelector(".werft-status")).toBeTruthy();
  });
});

describe("settings changes in the session's events", () => {
  test("a session whose model left the list goes on, after one more message, on the model the agent was saved with", () => {
    expect(
      sessionsEn["session.event.error.modelRemoved"].endsWith(
        "If the agent was saved with another model instead, one more message runs them on that model.",
      ),
    ).toBe(true);
  });

  // The event is written at the boundary of the turn that runs on them.
  test("the new settings run from the turn the event is written at, in every language", () => {
    expect([
      sessionsKo["session.event.agentSettingsChanged"],
      sessionsEn["session.event.agentSettingsChanged"],
      sessionsJa["session.event.agentSettingsChanged"],
    ]).toEqual([
      "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다.",
      "The agent's settings changed. The session runs with the new settings from this turn on.",
      "エージェントの設定が変わりました。このターンから新しい設定で実行されます。",
    ]);
  });
});
