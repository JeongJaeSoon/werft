import { describe, expect, test } from "bun:test";
import type { PendingRequest, TurnSummary } from "@werft-ai/contracts";
import type { TimestampLocale } from "@werft-ai/ui";
import { defaultMessages } from "../messages/index.ts";
import type { SessionEventFrame } from "../sessions.ts";
import {
  type ReadSessionRecordInput,
  type RecordRow,
  readSessionRecord,
} from "./session-record.ts";
import type { SessionStep, SessionStepState } from "./session-steps.ts";
import type { BlockText } from "./text.ts";

// 12:00 on Sunday 20 December 2026 in Seoul; the week began on Monday the 14th.
const NOW = Date.parse("2026-12-20T03:00:00.000Z");
const AT = (iso: string) => `2026-${iso}:00.000Z`;

const textFor =
  (locale: TimestampLocale): BlockText =>
  (key, vars = {}) =>
    defaultMessages[locale][key].replace(/\{(\w+)\}/g, (whole, name: string) =>
      Object.hasOwn(vars, name) ? String(vars[name]) : whole,
    );

function turn(turn_id: string, extra: Partial<TurnSummary> = {}): TurnSummary {
  return {
    turn_id,
    session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
    status: "completed",
    message: "go",
    channel: "web",
    created_by: null,
    requester: null,
    slack_permalink: null,
    source_deleted_at: null,
    terminal_reason: null,
    prepended_turn_id: null,
    checkpoint_revision: null,
    context: null,
    timing: null,
    created_at: AT("12-20T01:00"),
    started_at: AT("12-20T01:00"),
    ended_at: null,
    ...extra,
  };
}

function step(
  number: number,
  read: TurnSummary,
  extra: Partial<SessionStep> = {},
  state: SessionStepState = "done",
): SessionStep {
  return {
    turn: read,
    number,
    state,
    requests: [],
    toolCalls: 0,
    toolCallsPartial: false,
    ...extra,
  };
}

const session = (
  extra: Partial<ReadSessionRecordInput["session"]> = {},
): ReadSessionRecordInput["session"] => ({
  id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
  title: "Weekly report",
  title_deleted_at: null,
  status: "idle",
  task: null,
  wakeup: null,
  ...extra,
});

let sequence = 0;
function system(
  subtype: string,
  at: string,
  occurredAt: string,
  turnId: string | null = "t1",
): SessionEventFrame {
  sequence += 1;
  return {
    id: `evt-${sequence}`,
    occurredAt,
    turnId,
    attemptId: null,
    payload: { event: "system", data: { type: "system", subtype, at } },
  };
}

function said(text: string, turnId: string | null = "t1"): SessionEventFrame {
  sequence += 1;
  return {
    id: `evt-${sequence}`,
    occurredAt: AT("12-20T02:30"),
    turnId,
    attemptId: null,
    payload: { event: "assistant", data: { type: "assistant", text } },
  };
}

function read(
  steps: readonly SessionStep[],
  extra: Partial<ReadSessionRecordInput> = {},
  locale: TimestampLocale = "ko",
) {
  return readSessionRecord({
    session: session(),
    steps: { steps, focus: null, current: false },
    events: [],
    agentName: "Werft",
    now: NOW,
    locale,
    t: textFor(locale),
    ...extra,
  });
}

const rowsOf = (record: ReturnType<typeof read>): RecordRow[] =>
  record.groups.flatMap((group) => [...group.rows]);

const SET = AT("12-20T06:00");

describe("the dot of each system row", () => {
  const permission = {
    kind: "permission",
    request_id: "r1",
    turn_id: "t1",
    attempt_id: "a1",
    created_at: AT("12-20T02:55"),
    expires_at: "2099-01-01T00:00:00.000Z",
    tool: "Bash",
    input: {},
  } satisfies PendingRequest;
  const set = system("wakeup_set", SET, AT("12-20T02:00"));

  // Only what a person still has to look at gets a colour.
  test.each([
    {
      name: "a watch still set",
      steps: [],
      extra: {
        events: [set],
        session: session({ wakeup: { state: "next", at: SET } }),
      },
      expected: { dot: "run", label: "지켜보는 중" },
    },
    {
      name: "a request waiting",
      steps: [step(1, turn("t1"), { requests: [permission] }, "approval")],
      extra: {},
      expected: { dot: "wait", label: "기다리는 중" },
    },
    {
      name: "a turn that failed",
      steps: [step(1, turn("t1", { status: "failed" }), {}, "failed")],
      extra: {},
      expected: { dot: "failed", label: "실패" },
    },
    {
      name: "a reminder sent",
      steps: [],
      extra: { events: [system("wakeup_fired", SET, AT("12-20T02:10"))] },
      expected: { dot: "idle", label: "보냄" },
    },
    {
      name: "a watch that ended",
      steps: [],
      extra: {
        events: [set, system("wakeup_fired", SET, AT("12-20T02:10"))],
      },
      expected: { dot: "idle", label: "끝남" },
    },
    {
      name: "a watch that stopped",
      steps: [],
      extra: {
        events: [set, system("wakeup_dropped", SET, AT("12-20T02:10"))],
      },
      expected: { dot: "idle", label: "멈춤" },
    },
    {
      name: "a routine that started",
      steps: [
        step(
          1,
          turn("t1", {
            requester: {
              kind: "routine",
              id: "r",
              auth_method: null,
              carried: false,
            },
          }),
        ),
      ],
      extra: {},
      expected: { dot: "idle", label: "시작함" },
    },
    {
      name: "a session that ended",
      steps: [],
      extra: { session: session({ status: "stopped" }) },
      expected: { dot: "idle", label: "끝남" },
    },
  ] as const)("$name", ({ steps, extra, expected }) => {
    const statuses = rowsOf(read(steps, extra)).flatMap((row) =>
      row.tag && row.status ? [row.status] : [],
    );
    expect(statuses).toContainEqual(expected);
  });
});

describe("the order and the days", () => {
  test("the newest stands on top, and each row of the same moment keeps its own order reversed", () => {
    const record = read([
      step(
        1,
        turn("t1", {
          created_at: AT("12-20T01:00"),
          ended_at: AT("12-20T01:30"),
        }),
      ),
      step(
        2,
        turn("t2", {
          created_at: AT("12-20T02:00"),
          ended_at: AT("12-20T02:20"),
        }),
      ),
    ]);
    expect(rowsOf(record).map((row) => row.key)).toEqual([
      "t2:replied",
      "t2:message",
      "t1:replied",
      "t1:message",
    ]);
  });

  test("a row falls under today, this week (Monday to yesterday) or its month", () => {
    const at = (created_at: string) =>
      step(1, turn(`t-${created_at}`, { created_at, status: "running" }));
    const record = read([
      at(AT("12-13T14:59")), // Sunday 23:59 in Seoul: last week
      at(AT("12-13T15:00")), // Monday 00:00
      at(AT("12-19T14:59")), // Saturday 23:59
      at(AT("12-19T15:00")), // today 00:00
      at(AT("11-30T01:00")),
      at("2025-12-30T01:00:00.000Z"),
    ]);
    expect(
      record.groups.map((group) => [group.label, group.rows.length]),
    ).toEqual([
      ["오늘", 1],
      ["이번 주", 2],
      ["12월", 1],
      ["11월", 1],
      ["2025년 12월", 1],
    ]);
  });

  test("a month names its year only when it is not this year's", () => {
    const record = read(
      [
        step(1, turn("a", { created_at: "2026-11-30T01:00:00.000Z" })),
        step(2, turn("b", { created_at: "2025-11-30T01:00:00.000Z" })),
      ],
      {},
      "en",
    );
    expect(record.groups.map((group) => group.label)).toEqual([
      "November",
      "November 2025",
    ]);
  });

  test("a watch the window lost and a close stand on top, today", () => {
    const record = read(
      [step(1, turn("t1", { created_at: AT("12-20T02:59") }))],
      {
        session: session({
          status: "stopped",
          wakeup: { state: "next", at: AT("12-20T09:00") },
        }),
      },
    );
    expect(rowsOf(record).map((row) => row.key)).toEqual([
      "closed",
      "wakeup",
      "t1:message",
    ]);
    expect(record.groups).toHaveLength(1);
  });
});

describe("what a watch says", () => {
  const set = () => system("wakeup_set", SET, AT("12-18T01:00"));
  const watch = (extra: Partial<ReadSessionRecordInput>) =>
    rowsOf(read([], extra)).find((row) => row.kind === "watch");

  test("one only set is watching, with its next check", () => {
    const row = watch({
      events: [set()],
      session: session({ wakeup: { state: "next", at: SET } }),
    });
    expect(row?.status).toEqual({ dot: "run", label: "지켜보는 중" });
    expect(row?.meta).toEqual(["다음 확인 오늘 15:00"]);
    expect(row?.title).toBeUndefined();
  });

  test("the watch names who asked, apart from the rest of its line", () => {
    const row = watch({
      events: [set()],
      session: session({
        wakeup: { state: "next", at: SET, asked_by: { display_name: "정서윤" } },
      }),
    });
    expect(row?.by).toBe("정서윤");
    expect(row?.meta).toEqual(["다음 확인 오늘 15:00"]);
  });

  test("a watch with no person asked names none", () => {
    const row = watch({
      events: [set()],
      session: session({
        wakeup: { state: "next", at: SET, asked_by: null },
      }),
    });
    expect(row?.by).toBeUndefined();
  });

  test("one that fired ended, on the day it fired", () => {
    const row = watch({
      events: [set(), system("wakeup_fired", SET, AT("12-19T06:00"))],
    });
    expect(row?.status).toEqual({ dot: "idle", label: "끝남" });
    expect(row?.meta).toEqual(["12월 19일"]);
  });

  test("a fire of another time does not end it", () => {
    const row = watch({
      events: [
        set(),
        system("wakeup_fired", AT("12-19T07:00"), AT("12-19T07:00")),
      ],
    });
    expect(row?.status?.label).not.toBe("끝남");
  });

  test("one dropped stopped", () => {
    const row = watch({
      events: [set(), system("wakeup_dropped", SET, AT("12-19T06:00"))],
    });
    expect(row?.status).toEqual({ dot: "idle", label: "멈춤" });
    expect(row?.meta).toEqual(["12월 19일"]);
  });

  test("a wakeup the window has no set for stands once, on top", () => {
    const record = read([], {
      session: session({
        wakeup: {
          state: "paused",
          at: SET,
          asked_by: { display_name: "정서윤" },
        },
      }),
    });
    const [row, ...rest] = rowsOf(record);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      key: "wakeup",
      kind: "watch",
      status: { dot: "idle", label: "멈춤" },
      meta: ["오늘 15:00"],
      by: "정서윤",
    });
  });
});

describe("a reminder", () => {
  test("says what the agent said after it woke, in that turn and in the window", () => {
    const rows = rowsOf(
      read([], {
        events: [
          system("wakeup_fired", SET, AT("12-20T02:10")),
          said("elsewhere", "other"),
          said("Deploy window moved to Friday."),
        ],
      }),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "reminder",
      tag: "리마인드",
      title: "Deploy window moved to Friday.",
      meta: ["오늘 11:10"],
    });
  });

  test("has no body when nothing was said after it", () => {
    const [row] = rowsOf(
      read([], { events: [system("wakeup_fired", SET, AT("12-20T02:10"))] }),
    );
    expect(row?.title).toBeUndefined();
  });
});

describe("a value the server does not send", () => {
  test("leaves out its piece and the dot before it", () => {
    const rows = rowsOf(
      read(
        [
          step(
            1,
            turn("t1", { status: "failed", ended_at: null }),
            {},
            "failed",
          ),
          step(
            2,
            turn("t2", { created_by: null, created_at: AT("12-20T02:00") }),
            {
              toolCalls: 3,
            },
          ),
        ],
        { agentName: undefined },
      ),
    );
    const failed = rows.find((row) => row.key === "t1:failed");
    expect(failed?.title).toBeUndefined();
    expect(failed?.meta).toEqual([]);
    expect(rows.find((row) => row.key === "t2:message")?.meta).toEqual([
      "오늘 11:00",
    ]);
    expect(rows.find((row) => row.key === "t2:tools")?.meta).toEqual([
      "오늘 10:00",
    ]);
  });

  test("a close has neither a time nor a person", () => {
    const [row] = rowsOf(read([], { session: session({ status: "stopped" }) }));
    expect(row).toMatchObject({
      kind: "ended",
      title: "Weekly report",
      status: { label: "끝남" },
      meta: [],
    });
  });

  test("a close without a title reads its short id, as the head does", () => {
    const [row] = rowsOf(
      read([], { session: session({ status: "stopped", title: null }) }),
    );
    expect(row?.title).toBe("0f8b6a52");
  });
});

describe("whose turn it is", () => {
  const requester = (kind: string) => ({
    kind,
    id: "x",
    auth_method: null,
    carried: false,
  });

  test("a routine's or the agent's own turn is no person's message", () => {
    const keys = rowsOf(
      read([
        step(1, turn("r", { requester: requester("routine") })),
        step(2, turn("a", { requester: requester("agent") })),
        step(3, turn("u", { requester: requester("user") })),
      ]),
    ).map((row) => row.key);
    expect(keys).toContain("r:routine");
    expect(keys).not.toContain("r:message");
    expect(keys).not.toContain("a:message");
    expect(keys).toContain("u:message");
  });

  test("a person's row says who, from where and when; the first starts the session", () => {
    const rows = rowsOf(
      read([
        step(
          1,
          turn("t1", {
            channel: "slack",
            created_by: {
              user_id: "u1",
              display_name: "정서윤",
            } as TurnSummary["created_by"],
          }),
        ),
        step(2, turn("t2")),
      ]),
    );
    expect(rows.find((row) => row.key === "t1:message")).toMatchObject({
      kind: "message",
      title: "세션 시작",
      meta: ["정서윤", "Slack", "오늘 10:00"],
    });
    expect(rows.find((row) => row.key === "t2:message")?.title).toBe("메시지");
  });
});

describe("the requests that wait", () => {
  const base = {
    turn_id: "t1",
    attempt_id: "a1",
    created_at: AT("12-20T02:35"),
    expires_at: "2099-01-01T00:00:00.000Z",
  };
  const asking = (requests: PendingRequest[]) =>
    rowsOf(read([step(1, turn("t1"), { requests }, "approval")])).filter(
      (row) => row.status?.dot === "wait",
    );

  test("an approval says what it is for, and for how long it has waited", () => {
    const [row] = asking([
      {
        ...base,
        kind: "permission",
        request_id: "p1",
        tool: "Bash",
        input: {},
        summary: {
          verb: { key: "action.tool.runCommand" },
          target: "git push",
          excerpt: null,
        },
      } as PendingRequest,
    ]);
    expect(row).toMatchObject({
      kind: "approval",
      tag: "승인",
      status: { label: "기다리는 중" },
      meta: ["25분째"],
    });
    expect(row?.title).toBe("명령 실행 · git push");
  });

  test("an approval with no summary names its tool; a question reads its first prompt", () => {
    const rows = asking([
      {
        ...base,
        kind: "permission",
        request_id: "p1",
        tool: "Bash",
        input: {},
      },
      {
        ...base,
        kind: "question",
        request_id: "q1",
        questions: [
          {
            question_id: "a",
            prompt: "Which branch?",
            options: [],
            multi_select: false,
            allow_free_text: true,
          },
        ],
      },
    ]);
    expect(rows.map((row) => [row.kind, row.tag, row.title])).toEqual([
      ["question", "질문", "Which branch?"],
      ["approval", "승인", "Bash"],
    ]);
  });
});

describe("tool calls, replies and failures", () => {
  test("the tool calls say at least when the window may have dropped some", () => {
    const rows = rowsOf(
      read([
        step(1, turn("t1"), { toolCalls: 4, toolCallsPartial: true }),
        step(2, turn("t2"), { toolCalls: 2 }),
      ]),
    );
    expect(
      rows.filter((row) => row.kind === "tools").map((row) => row.title),
    ).toEqual(["도구 호출 2", "도구 호출 4+"]);
  });

  test("a cut-off turn says why when the reason has its own words", () => {
    const rows = rowsOf(
      read([
        step(
          1,
          turn("t1", {
            status: "failed",
            terminal_reason: "worker_gone",
            ended_at: AT("12-20T01:40"),
          }),
          {},
          "cut_off",
        ),
      ]),
    );
    expect(rows.find((row) => row.kind === "failed")).toMatchObject({
      tag: "세션",
      title: "하던 턴이 끊겼습니다.",
      status: { dot: "failed", label: "실패" },
      meta: ["오늘 10:40"],
    });
  });
});

describe("in each language", () => {
  const scene = (locale: TimestampLocale) =>
    rowsOf(
      read(
        [
          step(1, turn("t1", { ended_at: AT("12-20T01:30") }), {
            toolCalls: 2,
          }),
        ],
        {
          session: session({
            status: "stopped",
            wakeup: { state: "next", at: SET },
          }),
        },
        locale,
      ),
    ).map((row) => [row.tag, row.title, row.status?.label, ...row.meta]);

  test.each([
    [
      "ko",
      [
        ["세션", "Weekly report", "끝남"],
        ["지켜보기", undefined, "지켜보는 중", "다음 확인 오늘 15:00"],
        [undefined, "답함", undefined, "Werft", "오늘 10:30"],
        [undefined, "도구 호출 2", undefined, "Werft", "오늘 10:30"],
        [undefined, "세션 시작", undefined, "오늘 10:00"],
      ],
    ],
    [
      "en",
      [
        ["Session", "Weekly report", "Ended"],
        ["Watch", undefined, "Watching", "Next check Today 3:00 PM"],
        [undefined, "Replied", undefined, "Werft", "Today 10:30 AM"],
        [undefined, "Tool calls 2", undefined, "Werft", "Today 10:30 AM"],
        [undefined, "Session started", undefined, "Today 10:00 AM"],
      ],
    ],
    [
      "ja",
      [
        ["セッション", "Weekly report", "終了"],
        ["見守り", undefined, "見守り中", "次の確認 今日 15:00"],
        [undefined, "返信", undefined, "Werft", "今日 10:30"],
        [undefined, "ツール呼び出し 2", undefined, "Werft", "今日 10:30"],
        [undefined, "セッション開始", undefined, "今日 10:00"],
      ],
    ],
  ] as const)("%s", (locale, expected) => {
    expect(scene(locale)).toEqual(expected as never);
  });
});
