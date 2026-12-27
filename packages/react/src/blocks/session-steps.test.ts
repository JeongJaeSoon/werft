import { describe, expect, test } from "bun:test";
import type {
  PendingRequest,
  SessionEventPayload,
  TurnSummary,
} from "@werft-ai/contracts";
import {
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/contracts";
import { sessionsEn, sessionsJa, sessionsKo } from "../messages/sessions.ts";
import type { SessionEventFrame } from "../sessions.ts";
import {
  readSessionSteps,
  readsDisagree,
  sessionTime,
} from "./session-steps.ts";

const AT = "2026-11-26T01:00:00.000Z";
const LATER = "2099-01-01T00:00:00.000Z";

function turn(
  turn_id: string,
  status: TurnSummary["status"],
  extra: Partial<TurnSummary> = {},
): TurnSummary {
  return {
    turn_id,
    session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
    status,
    message: `instruction ${turn_id}`,
    channel: "web",
    created_by: null,
    requester: null,
    routine: null,
    slack_permalink: null,
    slack_channel: null,
    source_deleted_at: null,
    terminal_reason: null,
    error_code: null,
    prepended_turn_id: null,
    checkpoint_revision: null,
    context: null,
    timing: null,
    created_at: AT,
    started_at: AT,
    ended_at: null,
    ...extra,
  };
}

function permission(turn_id: string, request_id: string): PendingRequest {
  return {
    kind: "permission",
    request_id,
    turn_id,
    attempt_id: "att_1",
    created_at: AT,
    expires_at: LATER,
    tool: "Bash",
    input: {},
  };
}

function question(turn_id: string): PendingRequest {
  return {
    kind: "question",
    request_id: `q_${turn_id}`,
    turn_id,
    attempt_id: "att_1",
    created_at: AT,
    expires_at: LATER,
    questions: [
      {
        question_id: "q1",
        prompt: "Which?",
        options: [],
        multi_select: false,
        allow_free_text: true,
      },
    ],
  };
}

function call(id: string, turnId: string, callId: string): SessionEventFrame {
  return {
    id,
    occurredAt: AT,
    turnId,
    attemptId: null,
    payload: {
      event: "tool_use",
      data: {
        type: "assistant",
        tool_call: { id: callId, name: "Bash", input: {} },
      },
    } as SessionEventPayload,
  };
}

type Input = Parameters<typeof readSessionSteps>[0];

const read = ({
  session,
  ...overrides
}: Partial<Omit<Input, "session">> & {
  readonly session?: Partial<Input["session"]>;
} = {}) =>
  readSessionSteps({
    session: {
      current_turn_id: null,
      status: "idle",
      pending_request_count: 0,
      ...session,
    },
    turns: [],
    requests: [],
    events: [],
    windowFull: false,
    now: Date.parse(AT),
    listCurrent: false,
    turnsCurrent: false,
    ...overrides,
  });

describe("readSessionSteps", () => {
  test("numbers every turn and focuses the one the session runs", () => {
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [
        turn("1", "completed", { ended_at: AT }),
        turn("2", "running"),
        turn("3", "queued", { started_at: null }),
      ],
    });
    expect(steps.steps.map((step) => [step.number, step.state])).toEqual([
      [1, "done"],
      [2, "running"],
      [3, "queued"],
    ]);
    expect(steps.focus).toBe(1);
    expect(steps.current).toBe(true);
  });

  test("a turn holding a permission request waits on approval, a question on an answer", () => {
    const steps = read({
      session: {
        current_turn_id: "2",
        status: "needs_input",
        pending_request_count: 3,
      },
      turns: [turn("1", "needs_input"), turn("2", "needs_input")],
      requests: [question("1"), question("2"), permission("2", "req_2")],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "answer",
      "approval",
    ]);
    expect(steps.steps[1]?.requests.map((r) => r.request_id)).toEqual([
      "q_2",
      "req_2",
    ]);
  });

  test("a turn read as needs_input waits only while the request list holds its request", () => {
    const steps = read({
      session: { current_turn_id: "1", status: "running" },
      turns: [turn("1", "needs_input")],
    });
    expect(steps.steps[0]?.state).toBe("running");
  });

  test("a needs_input turn the list has not caught up with waits while the session counts open requests", () => {
    const steps = read({
      session: {
        current_turn_id: "1",
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "needs_input")],
    });
    expect(steps.steps[0]?.state).toBe("answer");
  });

  test("a request past its expiry no longer holds its turn, nor does the session's earlier count", () => {
    const steps = read({
      session: {
        current_turn_id: "1",
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "needs_input")],
      requests: [{ ...permission("1", "req_1"), expires_at: AT }],
      now: Date.parse(AT) + 1,
    });
    expect(steps.steps[0]?.state).toBe("running");
    expect(steps.steps[0]?.requests).toEqual([]);
  });

  test("a list read after the session is the truth: an older count does not bring the wait back", () => {
    const steps = read({
      session: {
        current_turn_id: "1",
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "needs_input")],
      requests: [],
      listCurrent: true,
    });
    expect(steps.steps[0]?.state).toBe("running");
  });

  test("an older list's requests go when a newer session read counts none open", () => {
    const steps = read({
      session: {
        current_turn_id: "1",
        status: "running",
        pending_request_count: 0,
      },
      turns: [turn("1", "running")],
      requests: [permission("1", "req_1")],
      listCurrent: false,
    });
    expect(steps.steps[0]?.state).toBe("running");
    expect(steps.steps[0]?.requests).toEqual([]);
  });

  test("the session's count holds only its current turn, not an earlier one the turns read lags on", () => {
    const steps = read({
      session: {
        current_turn_id: "2",
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "needs_input"), turn("2", "needs_input")],
      requests: [],
      listCurrent: false,
    });
    // Turn 1 has ended since the turns were read; the session runs turn 2.
    expect(steps.steps.map((step) => step.state)).toEqual([
      "unknown",
      "answer",
    ]);
    expect(steps.focus).toBe(1);
  });

  test("outdated requests leave no focus on an ended turn", () => {
    const steps = read({
      session: {
        current_turn_id: null,
        status: "idle",
        pending_request_count: 0,
      },
      turns: [turn("1", "interrupted", { ended_at: AT })],
      requests: [permission("1", "req_1")],
      listCurrent: false,
    });
    expect(steps.steps[0]?.state).toBe("stopped");
    expect(steps.focus).toBeNull();
    expect(steps.current).toBe(false);
  });

  test("a turn already ended is not current, though a session read before its end names it", () => {
    const steps = read({
      session: {
        current_turn_id: "1",
        status: "running",
        pending_request_count: 0,
      },
      turns: [turn("1", "completed", { ended_at: AT })],
    });
    expect(steps.focus).toBeNull();
    expect(steps.current).toBe(false);
  });

  test("a parked turn that ended on its requests waits on approval, focused but not current, its time fixed", () => {
    const ended = new Date(Date.parse(AT) + 2 * 60_000).toISOString();
    const steps = read({
      session: {
        current_turn_id: null,
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "interrupted", { ended_at: ended })],
      requests: [{ ...permission("1", "req_1"), state: "parked" }],
    });
    expect(steps.steps[0]?.state).toBe("approval");
    expect(steps.focus).toBe(0);
    expect(steps.current).toBe(false);
    // Nothing runs, so only the finished turns' time counts.
    expect(sessionTime({ turn_time_ms: 2 * 60_000 }, steps, Date.now())).toBe(
      2 * 60_000,
    );
  });

  test("an open turn in a turns read older than the session, which no longer runs it, has ended", () => {
    const steps = read({
      session: { current_turn_id: null, status: "idle" },
      turns: [turn("1", "running"), turn("2", "needs_input")],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(steps.focus).toBeNull();
  });

  test("a turns read newer than the session keeps a turn it started running", () => {
    const steps = read({
      session: { current_turn_id: "1", status: "running" },
      turns: [turn("1", "completed", { ended_at: AT }), turn("2", "running")],
      turnsCurrent: true,
    });
    expect(steps.steps[1]?.state).toBe("running");
  });

  test("a turns read newer than the session makes the turn it shows running current, time and all", () => {
    const at = (ms: number) => new Date(Date.parse(AT) + ms).toISOString();
    const steps = read({
      session: { current_turn_id: "1", status: "running" },
      turns: [
        turn("1", "completed", { ended_at: at(60_000) }),
        turn("2", "running", { started_at: at(60_000) }),
      ],
      turnsCurrent: true,
    });
    expect(steps.focus).toBe(1);
    expect(steps.current).toBe(true);
    expect(
      sessionTime({ turn_time_ms: 0 }, steps, Date.parse(AT) + 3 * 60_000),
    ).toBe(3 * 60_000);
  });

  test("with no running turn, the one holding requests is focused but not current", () => {
    const steps = read({
      session: {
        current_turn_id: null,
        status: "needs_input",
        pending_request_count: 1,
      },
      turns: [turn("1", "completed", { ended_at: AT }), turn("2", "running")],
      requests: [permission("2", "req_2")],
    });
    expect(steps.focus).toBe(1);
    expect(steps.current).toBe(false);
  });

  test("an idle session's last turn a lost worker cut off is focused", () => {
    const steps = read({
      turns: [
        turn("1", "completed", { ended_at: AT }),
        turn("2", "failed", {
          ended_at: AT,
          terminal_reason: TURN_WORKER_OWNERSHIP_LOST_REASON,
        }),
      ],
    });
    expect(steps.steps[1]?.state).toBe("cut_off");
    expect(steps.focus).toBe(1);
    expect(steps.current).toBe(false);
  });

  test("an idle session's turn an emergency stop cut off is focused past the input it cancelled", () => {
    const steps = read({
      turns: [
        turn("1", "failed", {
          ended_at: AT,
          terminal_reason: TURN_EMERGENCY_STOPPED_REASON,
        }),
        turn("2", "cancelled", { ended_at: AT }),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "cut_off",
      "stopped",
    ]);
    expect(steps.focus).toBe(0);
    expect(steps.current).toBe(false);
  });

  test("a turn that stopped because it ran long reads as gone on, not as stopped or failed, and the turn that carries it on is the current one", () => {
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [
        turn("1", "interrupted", {
          ended_at: AT,
          terminal_reason: "ran_long",
        }),
        turn("2", "running"),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "went_on",
      "running",
    ]);
    expect(steps.focus).toBe(1);
    expect(sessionsKo["session.steps.state.went_on"]).toBe(
      "시간이 길어 이어 감",
    );
    expect(sessionsEn["session.steps.state.went_on"]).toBe(
      "Carried on after a long run",
    );
    expect(sessionsJa["session.steps.state.went_on"]).toBe("長時間のため継続");
  });

  test("a turn stopped because its worker was told to stop reads as moved on, not as stopped or failed", () => {
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [
        turn("1", "interrupted", {
          ended_at: AT,
          terminal_reason: "worker_drained",
        }),
        turn("2", "running"),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "moved_on",
      "running",
    ]);
    expect(steps.focus).toBe(1);
    expect(sessionsKo["session.steps.state.moved_on"]).toBe(
      "서버가 내려가 다른 서버에서 이어 감",
    );
    expect(sessionsEn["session.steps.state.moved_on"]).toBe(
      "Carried on elsewhere as its server shut down",
    );
    expect(sessionsJa["session.steps.state.moved_on"]).toBe(
      "サーバー停止のため別のサーバーで継続",
    );
  });

  test("a drained turn nothing carried on reads as stopped", () => {
    const steps = read({
      turns: [
        turn("1", "interrupted", {
          ended_at: AT,
          terminal_reason: "worker_drained",
        }),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual(["stopped"]);
  });

  test("a turn stopped to give its slot up, or by a person, still reads as stopped", () => {
    const steps = read({
      turns: [
        turn("1", "interrupted", {
          ended_at: AT,
          terminal_reason: "slot_yielded",
        }),
        turn("2", "interrupted", { ended_at: AT }),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "stopped",
      "stopped",
    ]);
  });

  test("a session resting on finished work focuses nothing", () => {
    const steps = read({
      turns: [
        turn("1", "completed", { ended_at: AT }),
        turn("2", "failed", { ended_at: AT, terminal_reason: "error" }),
        turn("3", "interrupted", { ended_at: AT }),
        turn("4", "outcome_unknown", { ended_at: AT }),
      ],
    });
    expect(steps.steps.map((step) => step.state)).toEqual([
      "done",
      "failed",
      "stopped",
      "unknown",
    ]);
    expect(steps.focus).toBeNull();
  });

  test("counts each turn's distinct tool calls, and says when the window may have cut them", () => {
    const events = [
      call("e1", "1", "c1"),
      call("e2", "1", "c1"),
      call("e3", "1", "c2"),
      call("e4", "2", "c3"),
    ];
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [turn("1", "completed", { ended_at: AT }), turn("2", "running")],
      events,
      windowFull: true,
    });
    expect(
      steps.steps.map((step) => [step.toolCalls, step.toolCallsPartial]),
    ).toEqual([
      [2, true],
      [1, false],
    ]);
  });

  test("a window opening on an event with no turn still marks the oldest turn's count partial", () => {
    const control: SessionEventFrame = {
      id: "e0",
      occurredAt: AT,
      turnId: null,
      attemptId: null,
      payload: {
        event: "status",
        data: { phase: "running" },
      } as SessionEventPayload,
    };
    const steps = read({
      session: { current_turn_id: "1", status: "running" },
      turns: [turn("1", "running")],
      events: [control, call("e1", "1", "c1")],
      windowFull: true,
    });
    expect(steps.steps[0]?.toolCallsPartial).toBe(true);
  });
});

describe("deleted sources", () => {
  test("an event marking a turn's source deleted withholds its instruction, though the turns read predates it", () => {
    const frame: SessionEventFrame = {
      ...call("e1", "1", "c1"),
      sourceDeletedAt: AT,
    };
    const steps = read({
      session: { current_turn_id: "1", status: "running" },
      turns: [turn("1", "running")],
      events: [frame],
    });
    expect(steps.steps[0]?.turn.message).toBe("");
    expect(steps.steps[0]?.turn.source_deleted_at).toBe(AT);
  });
});

describe("readsDisagree", () => {
  const on = (current_turn_id: string | null, queued_turn_count = 0) => ({
    current_turn_id,
    queued_turn_count,
  });

  test("agrees when the session's current turn is the open one and the queues match", () => {
    expect(
      readsDisagree(on("2", 1), [
        turn("1", "completed"),
        turn("2", "running"),
        turn("3", "queued", { started_at: null }),
      ]),
    ).toBe(false);
    expect(readsDisagree(on(null), [turn("1", "completed")])).toBe(false);
  });

  test("disagrees when the turns show another turn running, or the session's one ended", () => {
    expect(readsDisagree(on(null), [turn("1", "running")])).toBe(true);
    expect(
      readsDisagree(on("1"), [turn("1", "completed"), turn("2", "running")]),
    ).toBe(true);
    expect(readsDisagree(on("2"), [turn("1", "completed")])).toBe(true);
  });

  test("disagrees when the session counts a queued turn the turns read lacks", () => {
    expect(readsDisagree(on("1", 1), [turn("1", "running")])).toBe(true);
  });
});

describe("sessionTime", () => {
  const MINUTE = 60_000;
  const at = (ms: number) => new Date(Date.parse(AT) + ms).toISOString();

  test("adds the running turn's time so far to the finished turns'", () => {
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [
        turn("1", "completed", { ended_at: at(MINUTE) }),
        turn("2", "running", { started_at: at(MINUTE) }),
      ],
    });
    const now = Date.parse(AT) + 6 * MINUTE;
    expect(sessionTime({ turn_time_ms: MINUTE }, steps, now)).toBe(6 * MINUTE);
  });

  test("does not run back when the turns read sees a turn end before the session read counts it", () => {
    const steps = read({
      session: { current_turn_id: "2", status: "running" },
      turns: [
        turn("1", "completed", { ended_at: at(MINUTE) }),
        turn("2", "completed", {
          started_at: at(MINUTE),
          ended_at: at(6 * MINUTE),
        }),
      ],
    });
    expect(steps.current).toBe(false);
    const now = Date.parse(AT) + 6 * MINUTE;
    expect(sessionTime({ turn_time_ms: MINUTE }, steps, now)).toBe(6 * MINUTE);
  });

  test("a session read newer than the turns read fixes an ended turn's time, before and after the turns catch up", () => {
    const session = {
      current_turn_id: null,
      status: "idle",
      turn_time_ms: 5 * MINUTE,
    } as const;
    const now = Date.parse(AT) + 6 * MINUTE;
    const before = read({ session, turns: [turn("1", "running")] });
    expect(before.steps[0]?.state).toBe("unknown");
    expect(sessionTime(session, before, now)).toBe(5 * MINUTE);
    const after = read({
      session,
      turns: [turn("1", "completed", { ended_at: at(5 * MINUTE) })],
    });
    expect(sessionTime(session, after, now)).toBe(5 * MINUTE);
  });

  test("counts only the finished turns when none runs", () => {
    expect(sessionTime({ turn_time_ms: 60_000 }, read(), Date.now())).toBe(
      60_000,
    );
  });
});
