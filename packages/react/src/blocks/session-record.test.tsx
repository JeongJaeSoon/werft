import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createApiClient } from "@werft-ai/client";
import type {
  PendingRequest,
  SessionDetail,
  TurnSummary,
} from "@werft-ai/contracts";
import { setupDom } from "@werft-ai/ui/test-support/dom";
import { act, type ReactNode } from "react";
import type { SessionEventFrame } from "../sessions.ts";

const { render } = await setupDom();
// After setupDom: these load @werft-ai/ui, whose Radix decides at import time
// whether a DOM exists.
const { WerftProvider } = await import("../provider.tsx");
const { SessionRecord } = await import("./session-record.tsx");
const { SessionChat, sessionEndedAt } = await import("./session-chat.tsx");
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
    what:
      row.querySelector("[data-slot=session-record-what]")?.textContent ?? "",
    under:
      row.querySelector("[data-slot=session-record-under]")?.textContent ?? "",
    status: row.querySelector("[data-status]")?.textContent ?? null,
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
    expect(rows.map((row) => row.what)).toEqual(["닿지 못했습니다", "답함"]);
    expect(rows[0]?.tag).toBe("세션");
    expect(rows[0]?.status).toBe("실패");
    expect(rows[1]?.under.startsWith("배포 지기 · ")).toBe(true);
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

  test.each([
    [
      "earlier_requester",
      [
        "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 워크스페이스에 연결된 도구를 쓰지 않았습니다",
        "A guest or someone who could not be confirmed took part in this work, so tools connected to the workspace were not used",
        "この作業にゲストまたは確認できない人が加わったため、ワークスペースに接続されたツールは使いませんでした",
      ],
    ],
    [
      "agent_turn",
      [
        "이 작업에 게스트이거나 확인되지 않은 사람이 참여해, 에이전트가 스스로 이어 간 턴에서는 워크스페이스에 연결된 도구를 쓰지 않았습니다. 구성원이 글을 쓰면 이어서 할 수 있습니다",
        "A guest or someone who could not be confirmed took part in this work, so tools connected to the workspace were not used in the turn the agent carried on by itself. It can go on once a member writes",
        "この作業にゲストまたは確認できない人が加わったため、エージェントが自分で続けたターンでは、ワークスペースに接続されたツールは使いませんでした。メンバーが書き込むと続けられます",
      ],
    ],
  ] as const)(
    "a turn that left them unused for %s says so",
    (skipped, said) => {
      for (const [at, locale] of (["ko", "en", "ja"] as const).entries()) {
        const { rows } = record({
          locale,
          turns: [
            turn("1", "2026-12-19T01:01:00.000Z", {
              workspace_tools_skipped: skipped,
            }),
          ],
        });
        expect(rows.map((row) => row.what)).toContain(said[at] as string);
      }
    },
  );

  test.each([
    [
      "ko",
      "mail: 개인 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다",
      "docs: 에이전트 계정으로 했습니다",
    ],
    [
      "en",
      "mail: your own account needs signing in to again, so this was done on the agent's account",
      "docs: done on the agent's account",
    ],
    [
      "ja",
      "mail: 個人のアカウントに再ログインが必要なため、エージェントのアカウントで行いました",
      "docs: エージェントのアカウントで行いました",
    ],
  ] as const)(
    "%s: a turn says which server it called on another account than the person's own",
    (locale, signIn, none) => {
      const { rows } = record({
        locale,
        turns: [
          turn("1", "2026-12-19T01:01:00.000Z", {
            own_accounts_unused: [
              { server: "docs", reason: "not_connected", used: "agent" },
              { server: "mail", reason: "sign_in_again", used: "agent" },
            ],
          }),
        ],
      });
      const said = rows.map((row) => row.what);
      expect(said).toContain(signIn);
      expect(said).toContain(none);
    },
  );

  const DUE = "2026-12-19T04:00:00.000Z";
  const wakeup = (
    id: string,
    at: string,
    subtype: "wakeup_set" | "wakeup_fired" | "wakeup_dropped",
    due = DUE,
  ) => ({
    ...frame(id, at, {
      event: "system",
      data: {
        type: "system",
        after_turn: true,
        subtype,
        at: due,
        ...(subtype === "wakeup_dropped" ? { reason: "turned_off" } : {}),
      },
    }),
    attemptId: "a1",
  });
  const pending = (state: "next" | "stopped") =>
    session({
      wakeup: {
        state,
        at: DUE,
        set_at: "2026-12-19T01:02:00.000Z",
        asked_by: { user_id: "u1", display_name: "김도현" },
      },
    } as Partial<SessionDetail>);
  const clock = (at: string) => formatClockTime(at, "ko");

  test("a watch still set says when it is checked next and who asked", () => {
    const { rows } = record({
      session: pending("next"),
      events: [wakeup("e1", "2026-12-19T01:02:00.000Z", "wakeup_set")],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tag).toBe("지켜보기");
    expect(rows[0]?.status).toBe("지켜보는 중");
    expect(rows[0]?.under).toBe(` · 다음 확인 ${clock(DUE)} · 김도현`);
  });

  test("a watch the events no longer hold stands at the time it was set", () => {
    const { rows } = record({
      session: pending("next"),
      events: [
        frame("e1", "2026-12-19T01:03:00.000Z", {
          event: "assistant",
          data: { type: "assistant", text: "고쳤습니다" },
        }),
      ],
    });
    expect(rows.map((row) => row.tag)).toEqual([null, "지켜보기"]);
  });

  test("a watch that is not going on reads paused, one that fired ended", () => {
    const state = (events: SessionEventFrame[], current?: SessionDetail) => {
      const { view, rows } = record({
        ...(current ? { session: current } : {}),
        events,
      });
      view.unmount();
      const watch = rows.find((row) => row.tag === "지켜보기");
      return [watch?.status, watch?.under];
    };
    const set = wakeup("e1", "2026-12-19T01:02:00.000Z", "wakeup_set");
    expect(
      state([set, wakeup("e2", "2026-12-19T01:30:00.000Z", "wakeup_fired")]),
    ).toEqual(["끝남", ` · ${clock("2026-12-19T01:30:00.000Z")}`]);
    expect(
      state([set, wakeup("e2", "2026-12-19T01:30:00.000Z", "wakeup_dropped")]),
    ).toEqual(["멈춤", ` · ${clock("2026-12-19T01:30:00.000Z")}`]);
    expect(state([set], pending("stopped"))).toEqual([
      "멈춤",
      ` · ${clock(DUE)} · 김도현`,
    ]);
    // A set notice the session no longer counts: paused, with no time.
    expect(state([set])).toEqual(["멈춤", ""]);
  });

  test("a past watch does not borrow who asked for the one still set", () => {
    const { rows } = record({
      session: pending("next"),
      events: [
        wakeup(
          "e1",
          "2026-12-19T00:10:00.000Z",
          "wakeup_set",
          "2026-12-19T00:30:00.000Z",
        ),
        wakeup(
          "f1",
          "2026-12-19T00:31:00.000Z",
          "wakeup_fired",
          "2026-12-19T00:30:00.000Z",
        ),
        wakeup("e2", "2026-12-19T01:02:00.000Z", "wakeup_set"),
      ],
    });
    expect(rows.map((row) => row.under.includes("김도현"))).toEqual([
      true,
      false,
    ]);
  });

  const set = (id: string, at: string, due: string) =>
    wakeup(id, at, "wakeup_set", due);
  const EARLIER = "2026-12-19T03:00:00.000Z";

  test("a watch another took the place of is not shown, before and after that one fired", () => {
    const events = [
      set("e1", "2026-12-19T00:10:00.000Z", EARLIER),
      set("e2", "2026-12-19T01:02:00.000Z", DUE),
    ];
    const set_ = record({ session: pending("next"), events });
    expect(set_.rows.map((row) => row.status)).toEqual(["지켜보는 중"]);
    set_.view.unmount();

    const fired = record({
      events: [
        ...events,
        wakeup("e3", "2026-12-19T04:00:00.000Z", "wakeup_fired"),
      ],
    });
    expect(fired.rows.map((row) => row.status)).toEqual(["끝남"]);
  });

  test("a watch that fired stays beside the one set after it", () => {
    const { rows } = record({
      session: pending("next"),
      events: [
        set("e1", "2026-12-19T00:10:00.000Z", EARLIER),
        wakeup("e2", "2026-12-19T00:40:00.000Z", "wakeup_fired", EARLIER),
        set("e3", "2026-12-19T01:02:00.000Z", DUE),
      ],
    });
    expect(rows.map((row) => row.status)).toEqual(["지켜보는 중", "끝남"]);
  });

  test("a watch the agent stopped goes only when the next is for the same thing", () => {
    const call = (id: string, at: string, input: Record<string, unknown>) => ({
      ...frame(id, at, {
        event: "assistant",
        data: {
          type: "assistant",
          tool_call: { id, name: "ScheduleWakeup", input },
        },
      }),
      attemptId: "a1",
    });
    const after = (prompt: string) => {
      const { view, rows } = record({
        session: pending("next"),
        events: [
          call("c1", "2026-12-19T00:09:00.000Z", { prompt: "CI를 본다" }),
          set("e1", "2026-12-19T00:10:00.000Z", EARLIER),
          call("c2", "2026-12-19T01:00:00.000Z", { stop: true }),
          call("c3", "2026-12-19T01:01:00.000Z", { prompt }),
          set("e2", "2026-12-19T01:02:00.000Z", DUE),
        ],
      });
      view.unmount();
      return rows
        .filter((row) => row.tag === "지켜보기")
        .map((row) => row.status);
    };
    expect(after("CI를 본다")).toEqual(["지켜보는 중"]);
    expect(after("배포를 본다")).toEqual(["지켜보는 중", "멈춤"]);
  });

  test("a watch is kept when nothing shows the same engine replaced it", () => {
    const later = set("e3", "2026-12-19T01:02:00.000Z", DUE);
    const first = set("e1", "2026-12-19T00:10:00.000Z", EARLIER);
    const kept = (events: SessionEventFrame[]) => {
      const { view, rows } = record({ session: pending("next"), events });
      view.unmount();
      return rows.map((row) => row.status);
    };
    // Stopped by a person, or with the worker's end.
    expect(
      kept([
        first,
        wakeup("e2", "2026-12-19T00:40:00.000Z", "wakeup_dropped", EARLIER),
        later,
      ]),
    ).toEqual(["지켜보는 중", "멈춤"]);
    // Set by another worker's engine, with nothing told of this one.
    expect(kept([first, { ...later, attemptId: "a2" }])).toEqual([
      "지켜보는 중",
      "멈춤",
    ]);
    // No engine is known to have set either.
    expect(
      kept([
        { ...first, attemptId: null },
        { ...later, attemptId: null },
      ]),
    ).toEqual(["지켜보는 중", "멈춤"]);
  });

  test("a watch with nothing to open is no button", () => {
    const { view } = record({
      session: pending("next"),
      events: [wakeup("e1", "2026-12-19T01:02:00.000Z", "wakeup_set")],
    });
    expect(view.container.querySelector("button")).toBeNull();
  });

  test("who and when are cut to one line only where the line opens to show them", () => {
    const clamped = (props: Parameters<typeof record>[0]) => {
      const { view } = record(props);
      const who = view.container.querySelector(
        "[data-slot=session-record-under]",
      ) as HTMLElement;
      view.unmount();
      return who.className.includes("line-clamp-1");
    };
    expect(clamped({ requests: [request({})] })).toBe(true);
    expect(
      clamped({
        session: pending("next"),
        events: [wakeup("e1", "2026-12-19T01:02:00.000Z", "wakeup_set")],
      }),
    ).toBe(false);
  });

  test("an opened line repeats who and when only if they did not fit", () => {
    const opened = (cut: boolean) => {
      const { view } = record({ requests: [request({})] });
      const button = view.container.querySelector("button") as HTMLElement;
      const who = button.querySelector(
        "[data-slot=session-record-under]",
      ) as HTMLElement;
      if (cut) Object.defineProperty(who, "scrollHeight", { get: () => 36 });
      act(() => button.click());
      const again = view.container.querySelector("button + p");
      view.unmount();
      return again?.textContent ?? null;
    };
    expect(opened(false)).toBeNull();
    expect(opened(true)).toBe("12분째");
  });

  test("an answer to a wakeup is a reminder, not a reply", () => {
    const { rows } = record({
      events: [
        wakeup("e1", "2026-12-19T01:02:00.000Z", "wakeup_set"),
        wakeup("e2", "2026-12-19T01:30:00.000Z", "wakeup_fired"),
        {
          ...frame("e3", "2026-12-19T01:31:00.000Z", {
            event: "assistant",
            data: { type: "assistant", text: "배포를 확인할 시간입니다" },
          }),
          attemptId: "a1",
        },
      ],
    });
    expect(rows.map((row) => [row.tag, row.status])).toEqual([
      ["리마인드", "보냄"],
      ["지켜보기", "끝남"],
    ]);
    expect(rows[0]?.what).toBe("배포를 확인할 시간입니다");
  });

  test("a routine's turn is a routine line; the agent's own is nobody's message", () => {
    const by = (kind: string, routine: TurnSummary["routine"]) => {
      const { view, rows } = record({
        turns: [
          turn("1", "2026-12-19T01:00:00.000Z", {
            requester: { kind, id: "x" } as TurnSummary["requester"],
            created_by: null,
            routine,
          }),
          turn("2", "2026-12-19T01:05:00.000Z"),
        ],
      });
      view.unmount();
      return rows.map((row) => [row.tag, row.what, row.status]);
    };
    const later = [null, "메시지", null];
    expect(by("routine", { id: "r", name: "주간 요약" })[1]).toEqual([
      "루틴",
      "“주간 요약”",
      "시작함",
    ]);
    expect(by("routine", { deleted: true })).toEqual([
      later,
      ["루틴", "삭제된 루틴", "시작함"],
    ]);
    expect(by("routine", { withheld: true })[1]).toEqual([
      "루틴",
      "",
      "시작함",
    ]);
    expect(by("agent", null)).toEqual([[null, "세션 시작", null]]);
  });

  test("a long line stays on one until it is opened", () => {
    const { view } = record({ requests: [request({})] });
    const button = view.container.querySelector("button") as HTMLElement;
    const what = () =>
      button.querySelector("[data-slot=session-record-what]")?.className;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(what()).toContain("truncate");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(what()).not.toContain("truncate");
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
    expect(rows[0]?.what).toBe("어느 브랜치에 올릴까요?");
  });

  test("a waiting approval reads its summary's target, else the input's, else the tool", () => {
    const target = (patch: Record<string, unknown>) => {
      const { view, rows } = record({ requests: [request(patch)] });
      view.unmount();
      return rows[0]?.what;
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
      return [rows[0]?.status, rows[0]?.under];
    };
    // 12.5 minutes before NOW.
    expect(waited("2026-12-19T02:47:30.000Z")).toEqual([
      "기다리는 중",
      " · 12분째",
    ]);
    // A clock ahead of ours.
    expect(waited("2026-12-19T03:02:00.000Z")).toEqual([
      "기다리는 중",
      " · 0분째",
    ]);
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
    expect(titled?.what).toBe("결제 웹훅 고치기");
    expect(titled?.status).toBe("끝남");
    expect(titled?.under).toBe(
      ` · ${formatClockTime("2026-12-19T01:20:00.000Z", "ko")}`,
    );
    const untitled = ended({ title: null });
    expect(untitled?.what).toBe("세션");
    // A closed task says when it closed, not when the stream stopped.
    const task = ended({
      task: { closed_at: "2026-12-19T02:05:00.000Z" },
    } as Partial<SessionDetail>);
    expect(task?.under).toBe(
      ` · ${formatClockTime("2026-12-19T02:05:00.000Z", "ko")}`,
    );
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

  test("each group is headed once: today, this week, then the month", () => {
    const turns = [
      turn("1", "2025-12-20T01:00:00.000Z"),
      turn("2", "2026-11-20T01:00:00.000Z"),
      // The Monday of NOW's week, and the Sunday before it.
      turn("3", "2026-12-13T12:00:00.000Z"),
      turn("4", "2026-12-14T12:00:00.000Z"),
      turn("5", "2026-12-17T12:00:00.000Z"),
      turn("6", "2026-12-19T01:00:00.000Z"),
    ];
    const korean = record({ turns });
    // Today's line gives the time alone; an earlier day's gives the date too.
    expect(korean.rows.map((row) => row.under.split(" · ").at(-1))).toEqual(
      [...turns]
        .reverse()
        .map((each, index) =>
          formatClockTime(each.created_at, "ko", index > 0),
        ),
    );
    expect(korean.rows.map((row) => row.heading)).toEqual([
      "오늘",
      "이번 주",
      null,
      "12월",
      "11월",
      "2025년 12월",
    ]);
    expect(
      record({ turns, locale: "en" }).rows.map((row) => row.heading),
    ).toEqual([
      "Today",
      "This week",
      null,
      "December",
      "November",
      "December 2025",
    ]);
  });

  test("a record with nothing in it says so", () => {
    const { view, rows } = record({});
    expect(rows).toEqual([]);
    expect(view.container.textContent).toContain("아직 기록이 없습니다.");
  });
});

describe("when a session finished", () => {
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
