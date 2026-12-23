import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import {
  type PendingRequest,
  type SessionDetail,
  SLACK_NOTICE_MESSAGES,
  type TurnSummary,
} from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import type { ReactNode } from "react";
import type { SessionEventFrame } from "../sessions.ts";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { SessionRecord } = await import("./session-record.tsx");
const { SessionChat, sessionEndedAt, sessionFinished } = await import(
  "./session-chat.tsx"
);
const { SessionStepList } = await import("./session-progress.tsx");
const { formatClockTime } = await import("@werft-ai/ui");

const SESSION_ID = "0192f0c4-3d1e-4c7a-9b2f-5e6d7c8a9b01";
const NOW = Date.parse("2026-12-19T03:00:00.000Z");

const session = (patch: Partial<SessionDetail> = {}): SessionDetail =>
  ({
    id: SESSION_ID,
    title: "결제 웹훅 고치기",
    agent: { id: "a", name: "배포 지기" },
    status: "idle",
    admission_state: "active",
    attention: null,
    last_event_at: null,
    updated_at: "2026-12-19T00:00:00.000Z",
    ...patch,
  }) as SessionDetail;

const turn = (
  turn_id: string,
  at: string,
  patch: Partial<TurnSummary> = {},
): TurnSummary => ({
  turn_id,
  session_id: SESSION_ID,
  status: "completed",
  message: `지시 ${turn_id}`,
  channel: "web",
  created_by: { user_id: "u1", display_name: "김도현" },
  requester: null,
  routine: null,
  slack_permalink: null,
  slack_channel: null,
  source_deleted_at: null,
  terminal_reason: null,
  prepended_turn_id: null,
  checkpoint_revision: null,
  context: null,
  timing: null,
  created_at: at,
  started_at: at,
  ended_at: at,
  ...patch,
});

const frame = (
  id: string,
  at: string,
  payload: SessionEventFrame["payload"],
  turnId: string | null = "1",
): SessionEventFrame => ({
  id,
  turnId,
  attemptId: null,
  occurredAt: at,
  payload,
});

const toolUse = (id: string, at: string, call: string) =>
  frame(id, at, {
    event: "tool_use",
    data: {
      type: "assistant",
      tool_call: { id: call, name: "Read", input: { file_path: "a.ts" } },
    },
  });

const request = (patch: Record<string, unknown>): PendingRequest =>
  ({
    request_id: "r1",
    kind: "permission",
    tool: "Bash",
    input: {},
    summary: null,
    questions: [],
    created_at: "2026-12-19T02:47:30.000Z",
    ...patch,
  }) as unknown as PendingRequest;

const client = createApiClient({
  baseUrl: "https://console.test",
  fetch: (async () =>
    new Response(null, { status: 404 })) as unknown as typeof fetch,
});

const inProvider = (node: ReactNode, locale: "ko" | "en" | "ja" = "ko") =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WerftProvider
        client={client}
        locale={locale}
        renderLink={({ id, children, ...rest }) => (
          <a href={`/sessions/${id}`} {...rest}>
            {children}
          </a>
        )}
      >
        {node}
      </WerftProvider>
    </QueryClientProvider>,
  );

function record(props: {
  session?: SessionDetail;
  events?: SessionEventFrame[];
  turns?: TurnSummary[];
  requests?: PendingRequest[];
  locale?: "ko" | "en" | "ja";
}) {
  const view = inProvider(
    <SessionRecord
      session={props.session ?? session()}
      events={props.events ?? []}
      turns={props.turns ?? []}
      requests={props.requests ?? []}
      now={NOW}
    />,
    props.locale,
  );
  const rows = [
    ...view.container.querySelectorAll<HTMLElement>(
      "[data-slot=session-record-row]",
    ),
  ].map((row) => ({
    what: row.querySelector("div > span:nth-child(2)")?.textContent ?? "",
    under: row.querySelector("div > span:nth-child(3)")?.textContent ?? "",
    heading: row.querySelector("h3")?.textContent ?? null,
    tag: row.querySelector("[data-slot=badge]")?.textContent ?? null,
  }));
  return { view, rows };
}

describe("the activity tab's record", () => {
  test("a message names who sent it, or a dash when no one is recorded", () => {
    const { rows } = record({
      turns: [
        turn("1", "2026-12-19T01:00:00.000Z"),
        turn("2", "2026-12-19T01:05:00.000Z", { created_by: null }),
      ],
    });
    expect(rows.map((row) => row.what)).toEqual(["메시지", "세션 시작"]);
    expect(rows[0]?.under.startsWith("— · ")).toBe(true);
    expect(rows[1]?.under.startsWith("김도현 · ")).toBe(true);
  });

  test("a message from Slack names its channel after the person; one from the web names none", () => {
    const { rows } = record({
      turns: [
        turn("1", "2026-12-19T01:00:00.000Z", {
          channel: "slack",
          slack_channel: { name: "결제-운영", is_private: false },
        }),
        turn("2", "2026-12-19T01:05:00.000Z"),
      ],
    });
    expect(rows[1]?.under).toMatch(/^김도현 · Slack #결제-운영 · /);
    expect(rows[0]?.under).not.toContain("Slack");
  });

  test("an error reads as a failed turn, a reply as answered", () => {
    const { rows } = record({
      events: [
        frame("e1", "2026-12-19T01:01:00.000Z", {
          event: "assistant",
          data: { type: "assistant", text: "고쳤습니다" },
        }),
        frame("e2", "2026-12-19T01:02:00.000Z", {
          event: "error",
          data: { message: "닿지 못했습니다", code: "X" },
        }),
      ],
    });
    expect(rows.map((row) => row.what)).toEqual(["턴 실패", "답함"]);
    expect(rows[0]?.under.startsWith("배포 지기 · ")).toBe(true);
  });

  test("a run of tool calls counts its calls, one or many", () => {
    const one = record({
      events: [toolUse("t1", "2026-12-19T01:01:00.000Z", "c1")],
    });
    expect(one.rows.map((row) => row.what)).toEqual(["도구 호출 1"]);
    one.view.unmount();
    const many = record({
      events: [
        toolUse("t1", "2026-12-19T01:01:00.000Z", "c1"),
        toolUse("t2", "2026-12-19T01:01:30.000Z", "c2"),
        toolUse("t3", "2026-12-19T01:02:00.000Z", "c3"),
      ],
    });
    expect(many.rows.map((row) => row.what)).toEqual(["도구 호출 3"]);
    // The run sits at its first call's time.
    expect(many.rows[0]?.under).toContain("배포 지기 · ");
  });

  test.each([
    [
      "ko",
      "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
      "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았습니다",
      "Slack에서 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
    ],
    [
      "en",
      "The channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
      "A guest or someone from another organization took part in the request, so tools connected to the workspace were not used",
      "Slack could not confirm whether the channel is shared or who made the request, so tools connected to the workspace were not used",
    ],
    [
      "ja",
      "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
      "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
      "Slackでチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
    ],
  ] as const)(
    "%s: a turn that left the workspace's tools unused says why at its end; one that did not says nothing",
    (locale, shared, requester, unconfirmed) => {
      const at = (minute: number) => `2026-12-19T01:0${minute}:00.000Z`;
      const { rows } = record({
        locale,
        turns: [
          turn("1", at(1), { workspace_tools_skipped: "shared_channel" }),
          turn("2", at(3), { workspace_tools_skipped: "requester" }),
          turn("3", at(5), {
            workspace_tools_skipped: "unconfirmed",
            ended_at: at(6),
          }),
          turn("4", at(8)),
        ],
      });
      const said = rows.map((row) => row.what);
      expect(said.length).toBe(7);
      expect([said[1], said[3], said[5]]).toEqual([
        unconfirmed,
        requester,
        shared,
      ]);
    },
  );

  test("a turn that left them unused for another turn's requester says so in the words Slack uses", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const { rows } = record({
        locale,
        turns: [
          turn("1", "2026-12-19T01:01:00.000Z", {
            workspace_tools_skipped: "earlier_requester",
          }),
        ],
      });
      expect(rows.map((row) => row.what)).toContain(
        SLACK_NOTICE_MESSAGES[locale].workspaceToolsEarlierRequester,
      );
    }
  });

  test("a reminder the engine set stays in the chat and adds no row", () => {
    const { rows } = record({
      events: [
        frame("e1", "2026-12-19T01:01:00.000Z", {
          event: "assistant",
          data: { type: "assistant", text: "고쳤습니다" },
        }),
        {
          ...frame("e2", "2026-12-19T01:02:00.000Z", {
            event: "system",
            data: {
              type: "system",
              after_turn: true,
              subtype: "wakeup_set",
              at: "2026-12-19T02:00:00.000Z",
            },
          }),
          attemptId: "a1",
        },
      ],
    });
    expect(rows.map((row) => row.what)).toEqual(["답함"]);
  });

  test("a waiting question is tagged as one and reads its prompt", () => {
    const { rows } = record({
      requests: [
        request({
          kind: "question",
          questions: [{ prompt: "어느 브랜치에 올릴까요?" }],
        }),
      ],
    });
    expect(rows[0]?.tag).toBe("질문");
    expect(rows[0]?.what).toBe("질문어느 브랜치에 올릴까요?");
  });

  test("a waiting approval reads its summary's target, else the input's, else the tool", () => {
    const target = (patch: Record<string, unknown>) => {
      const { view, rows } = record({ requests: [request(patch)] });
      view.unmount();
      return rows[0]?.what.replace(/^승인/, "");
    };
    expect(target({ summary: { target: "git push origin main" } })).toBe(
      "git push origin main",
    );
    expect(target({ input: { command: "rm -rf build" } })).toBe("rm -rf build");
    expect(target({})).toBe("Bash");
  });

  test("a waiting request says how many whole minutes it has waited, never fewer than none", () => {
    const waited = (created_at: string) => {
      const { view, rows } = record({ requests: [request({ created_at })] });
      view.unmount();
      return rows[0]?.under;
    };
    // 12.5 minutes before NOW.
    expect(waited("2026-12-19T02:47:30.000Z")).toBe("기다리는 중· 12분째");
    // A clock ahead of ours.
    expect(waited("2026-12-19T03:02:00.000Z")).toBe("기다리는 중· 0분째");
  });

  test("a closed session ends with its title, or the word session, at when the stream said it stopped", () => {
    const ended = (
      patch: Partial<SessionDetail>,
      events = [] as SessionEventFrame[],
    ) => {
      const { view, rows } = record({
        session: session({
          admission_state: "closed",
          status: "stopped",
          ...patch,
        }),
        events,
      });
      view.unmount();
      return rows[0];
    };
    const titled = ended({}, [
      frame(
        "s1",
        "2026-12-19T01:20:00.000Z",
        { event: "status", data: { phase: "stopped" } },
        null,
      ),
    ]);
    expect(titled?.tag).toBe("세션");
    expect(titled?.what).toBe("세션결제 웹훅 고치기");
    expect(titled?.under).toBe(
      `끝남· ${formatClockTime("2026-12-19T01:20:00.000Z", "ko")}`,
    );
    const untitled = ended({ title: null });
    expect(untitled?.what).toBe("세션세션");
  });

  test("of rows at the same time, the later one is first", () => {
    const at = "2026-12-19T01:00:00.000Z";
    const { rows } = record({
      turns: [turn("1", at)],
      events: [
        frame("e1", at, {
          event: "assistant",
          data: { type: "assistant", text: "고쳤습니다" },
        }),
      ],
    });
    expect(rows.map((row) => row.what)).toEqual(["답함", "세션 시작"]);
  });

  test("each day is headed once: today by name, another day by its date", () => {
    const turns = [
      turn("1", "2026-12-17T01:00:00.000Z"),
      turn("2", "2026-12-17T02:00:00.000Z"),
      turn("3", "2026-12-19T01:00:00.000Z"),
    ];
    expect(record({ turns }).rows.map((row) => row.heading)).toEqual([
      "오늘",
      "12월 17일",
      null,
    ]);
    expect(
      record({ turns, locale: "en" }).rows.map((row) => row.heading),
    ).toEqual(["Today", "December 17", null]);
  });

  test("a record with nothing in it says so", () => {
    const { view, rows } = record({});
    expect(rows).toEqual([]);
    expect(view.container.textContent).toContain("아직 기록이 없습니다.");
  });
});

describe("when a session finished", () => {
  test("a closed session finished unless it failed; an open one did not", () => {
    expect(
      sessionFinished(
        session({ admission_state: "closed", status: "stopped" }),
      ),
    ).toBe(true);
    expect(
      sessionFinished(session({ admission_state: "closed", status: "failed" })),
    ).toBe(false);
    expect(
      sessionFinished(session({ admission_state: "active", status: "idle" })),
    ).toBe(false);
  });

  test("it ended at the last stopped or failed status, else its last event, else its last change", () => {
    const status = (id: string, at: string, phase: string) =>
      frame(
        id,
        at,
        { event: "status", data: { phase } } as SessionEventFrame["payload"],
        null,
      );
    const base = session({
      last_event_at: "2026-12-19T02:00:00.000Z",
      updated_at: "2026-12-19T02:30:00.000Z",
    });
    expect(
      sessionEndedAt(base, [
        status("1", "2026-12-19T01:00:00.000Z", "stopped"),
        status("2", "2026-12-19T01:10:00.000Z", "failed"),
        status("3", "2026-12-19T01:20:00.000Z", "running"),
      ]),
    ).toBe("2026-12-19T01:10:00.000Z");
    expect(
      sessionEndedAt(base, [
        status("1", "2026-12-19T01:00:00.000Z", "running"),
      ]),
    ).toBe("2026-12-19T02:00:00.000Z");
    expect(
      sessionEndedAt(session({ updated_at: "2026-12-19T02:30:00.000Z" }), []),
    ).toBe("2026-12-19T02:30:00.000Z");
  });
});

describe("a failed turn in the chat", () => {
  const chat = (turns: TurnSummary[], events: SessionEventFrame[]) =>
    inProvider(
      <SessionChat
        events={events}
        state="open"
        turns={turns}
        agentName="배포 지기"
      />,
    ).container;

  test("a turn whose source was deleted keeps its placeholder, not the failed line", () => {
    const view = chat(
      [
        turn("1", "2026-12-19T01:00:00.000Z", {
          source_deleted_at: "2026-12-19T01:30:00.000Z",
        }),
      ],
      [
        frame("e1", "2026-12-19T01:01:00.000Z", {
          event: "error",
          data: { message: "비밀", code: "X" },
        }),
      ],
    );
    expect(view.querySelector("[data-slot=session-turn-failed]")).toBeNull();
    expect(view.textContent).not.toContain("비밀");
  });

  test("a turn over the workspace quota keeps its own message, not the failed line", () => {
    const view = chat(
      [
        turn("1", "2026-12-19T01:00:00.000Z", {
          status: "failed",
          terminal_reason: "workspace_quota_exceeded",
        }),
      ],
      [],
    );
    expect(view.querySelector("[data-slot=session-turn-failed]")).toBeNull();
    expect(
      view.querySelector("[data-slot=chat-message][data-side=other]"),
    ).not.toBeNull();
  });
});

describe("a step row", () => {
  test("a step with no time yet has no time element", () => {
    const view = inProvider(
      <SessionStepList
        session={session()}
        steps={{
          steps: [
            {
              turn: turn("1", "2026-12-19T01:00:00.000Z", {
                status: "queued",
                started_at: null,
                ended_at: null,
              }),
              number: 1,
              state: "queued",
              requests: [],
              toolCalls: 0,
              toolCallsPartial: false,
            },
            {
              turn: turn("2", "2026-12-19T01:05:00.000Z"),
              number: 2,
              state: "done",
              requests: [],
              toolCalls: 0,
              toolCallsPartial: false,
            },
          ],
          focus: null,
          current: false,
        }}
      />,
    ).container;
    const rows = [...view.querySelectorAll("li[data-state]")];
    expect(rows[0]?.querySelector("time")).toBeNull();
    expect(rows[1]?.querySelector("time")?.getAttribute("dateTime")).toBe(
      "2026-12-19T01:05:00.000Z",
    );
  });
});
