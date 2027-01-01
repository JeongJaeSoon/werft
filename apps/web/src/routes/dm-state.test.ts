import { describe, expect, test } from "bun:test";
import { ApiError } from "@werft-ai/client";
import {
  DM_NOT_STARTED_REASON_VALUES,
  DM_TASK_REFUSED_VALUES,
  DM_TURN_END_REASON_VALUES,
  type DmTurn,
  dmTurnSchema,
} from "@werft-ai/contracts";
import { ko } from "../i18n/ko.ts";
import {
  dmOn,
  END_REASON,
  endedKey,
  NOT_STARTED,
  notStartedKey,
  outcomeOf,
  QUEUED_NOTICE_MS,
  queuedLineDueIn,
  refetchWhileOpen,
  sendFailure,
  taskRefusedKey,
  waitLine,
} from "./dm-state.ts";

const AT = "2026-12-09T05:00:00.000Z";
const T0 = Date.parse(AT);

function turn(over: Partial<DmTurn> = {}): DmTurn {
  return dmTurnSchema.parse({
    id: crypto.randomUUID(),
    attempt: 1,
    state: "ended",
    waiting: null,
    started_at: AT,
    ended_at: AT,
    decision: "reply",
    end_reason: "decided",
    answer: "답",
    ...over,
  });
}

const waiting = (over: Partial<DmTurn> = {}) =>
  turn({
    state: "waiting",
    waiting: { since: AT, reason: "queued" },
    ended_at: null,
    decision: null,
    end_reason: null,
    answer: null,
    ...over,
  });

describe("웹 DM 상태 읽기", () => {
  test("개인 대화는 서버가 false라고 할 때만 꺼짐이고, 칸이 없으면 켜짐이다", () => {
    expect(dmOn({ dm_enabled: true })).toBe(true);
    expect(dmOn({ dm_enabled: false })).toBe(false);
    expect(dmOn({})).toBe(true);
    expect(dmOn(undefined)).toBe(true);
  });

  test("열린 턴이 있을 때만 다시 읽는다", () => {
    expect(refetchWhileOpen(true)).toBe(3_000);
    expect(refetchWhileOpen(false)).toBe(false);
  });

  test("다시 읽기가 실패하면 Retry-After를 30초에서 5분 사이로만 따른다", () => {
    const failed = (retryAfterMs?: number) =>
      new ApiError(429, "RATE_LIMITED", "slow down", { retryAfterMs });
    expect(refetchWhileOpen(true, new Error("network"))).toBe(30_000);
    expect(refetchWhileOpen(true, failed())).toBe(30_000);
    expect(refetchWhileOpen(true, failed(1_000))).toBe(30_000);
    expect(refetchWhileOpen(true, failed(60_000))).toBe(60_000);
    expect(refetchWhileOpen(true, failed(3_600_000))).toBe(300_000);
    expect(refetchWhileOpen(false, failed(60_000))).toBe(false);
  });

  test("보내기 실패는 다시 보낼 것, 꺼짐, 다시 보내도 같은 답 셋으로 가른다", () => {
    const api = (status: number, code: string, details: unknown = null) =>
      new ApiError(status, code as never, "x", { details });
    expect(sendFailure(new TypeError("fetch failed"))).toBe("retry");
    expect(sendFailure(api(0, "NETWORK_ERROR"))).toBe("retry");
    expect(sendFailure(api(408, "REQUEST_TIMEOUT"))).toBe("retry");
    expect(sendFailure(api(429, "RATE_LIMITED"))).toBe("retry");
    expect(sendFailure(api(500, "INTERNAL"))).toBe("retry");
    expect(sendFailure(api(503, "BACKEND_UNAVAILABLE"))).toBe("retry");
    expect(
      sendFailure(api(409, "AGENT_NOT_RUNNABLE", { reason_code: "dm_off" })),
    ).toBe("dmOff");
    expect(
      sendFailure(
        api(409, "AGENT_NOT_RUNNABLE", { reason_code: "agent_inactive" }),
      ),
    ).toBe("refused");
    expect(sendFailure(api(400, "BAD_REQUEST"))).toBe("refused");
    expect(sendFailure(api(409, "IDEMPOTENCY_CONFLICT"))).toBe("refused");
    expect(
      sendFailure(api(403, "FORBIDDEN", { reason_code: "agent_private" })),
    ).toBe("refused");
    expect(sendFailure(api(404, "NOT_FOUND"))).toBe("refused");
  });

  test("이 화면이 모르는 까닭은 일반 문구로 읽는다", () => {
    expect(endedKey("budget")).toBe("dm.ended.budget");
    expect(endedKey("a_newer_reason")).toBe("dm.ended.failed");
    expect(endedKey("toString")).toBe("dm.ended.failed");
    expect(notStartedKey("dm_off")).toBe("dm.notStarted.dmOff");
    expect(notStartedKey("a_newer_reason")).toBe("dm.notStarted.unknown");
    expect(notStartedKey("constructor")).toBe("dm.notStarted.unknown");
  });

  test("글이 어떻게 끝났는지는 마지막 턴의 결정으로 정한다", () => {
    const of = (over: Partial<DmTurn>) =>
      outcomeOf({ turns: [turn(over)], not_started: null }).kind;
    expect(of({ decision: "no_reply", answer: null })).toBe("noReply");
    for (const decision of ["route_to_task", "spawn_task"] as const) {
      expect(of({ decision, answer: null })).toBe("handedToTask");
    }
    const refused = { decision: "spawn_task", answer: null } as const;
    expect(of({ ...refused, task_refused: "budget" })).toBe("taskRefused");
    const task_draft = { text: "할 일", repository: null, state: "open" };
    expect(of({ ...refused, task_draft } as never)).toBe("draft");
  });

  test("일을 시작하지 못한 까닭마다 문구가 있고, 모르는 까닭은 일반 문구로 읽는다", () => {
    const keys = DM_TASK_REFUSED_VALUES.map(taskRefusedKey);
    expect(new Set(keys).size).toBe(DM_TASK_REFUSED_VALUES.length);
    for (const key of keys) expect(Object.hasOwn(ko, key)).toBe(true);
    expect(taskRefusedKey("a_newer_reason")).toBe("dm.taskRefused.failed");
    expect(taskRefusedKey("toString")).toBe("dm.taskRefused.failed");
  });

  test("끝난 까닭과 처리되지 않은 까닭은 값마다 있는 문구 키를 하나씩 가진다", () => {
    for (const reason of DM_TURN_END_REASON_VALUES) {
      if (reason === "decided") continue;
      expect(Object.hasOwn(ko, END_REASON[reason])).toBe(true);
    }
    for (const reason of DM_NOT_STARTED_REASON_VALUES) {
      expect(Object.hasOwn(ko, NOT_STARTED[reason])).toBe(true);
    }
    const keys = Object.values(END_REASON);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("앞 시도가 실패했어도 마지막 시도가 답했으면 실패로 보이지 않는다", () => {
    const failedFirst = turn({
      decision: null,
      end_reason: "not_taken",
      answer: null,
    });
    expect(
      outcomeOf({
        turns: [failedFirst, turn({ attempt: 2 })],
        not_started: null,
      }),
    ).toEqual({ kind: "reply", answer: "답" });
    expect(
      outcomeOf({
        turns: [failedFirst, waiting({ attempt: 2 })],
        not_started: null,
      }),
    ).toEqual({ kind: "answering", retrying: true, waitingSince: AT });
    expect(outcomeOf({ turns: [failedFirst], not_started: null })).toEqual({
      kind: "ended",
      reason: "not_taken",
    });
  });

  test("예산 끝남은 남은 예산이 모자라서일 때만 그렇다고 하고, 받은 금액만 든다. 아니거나 칸이 없는 옛 서버면 한도 도달이다", () => {
    const ended = (over: Partial<DmTurn>) =>
      outcomeOf({
        turns: [
          turn({ decision: null, answer: null, end_reason: "budget", ...over }),
        ],
        not_started: null,
      });
    expect(
      ended({
        budget_short: true,
        refusal_reserve_cost_usd: "2.871234",
        budget_left_usd: "0.990000",
        budget_line_percent: 100,
      }),
    ).toEqual({
      kind: "ended",
      reason: "budget",
      short: { cost: "2.871234", left: "0.990000", percent: 100 },
    });
    // Held by other work: neither too little nor used up.
    expect(
      ended({
        budget_short: true,
        budget_held: true,
        refusal_reserve_cost_usd: "2.871234",
        budget_left_usd: "0.990000",
      }),
    ).toEqual({ kind: "ended", reason: "budget", held: true });
    // Not told the amounts, and a server from before budget_short.
    expect(
      ended({
        budget_short: true,
        refusal_reserve_cost_usd: null,
        budget_left_usd: null,
      }),
    ).toEqual({
      kind: "ended",
      reason: "budget",
      short: { cost: null, left: null, percent: null },
    });
    expect(ended({ refusal_reserve_cost_usd: "2.871234" })).toEqual({
      kind: "ended",
      reason: "budget",
      short: { cost: "2.871234", left: null, percent: null },
    });
    expect(
      ended({ refusal_reserve_cost_usd: null, budget_left_usd: null }),
    ).toEqual({
      kind: "ended",
      reason: "budget",
    });
    expect(ended({})).toEqual({ kind: "ended", reason: "budget" });
    expect(
      ended({
        end_reason: "unknown_price_tokens",
        refusal_reserve_cost_usd: "2.871234",
      }),
    ).toEqual({ kind: "ended", reason: "unknown_price_tokens" });
  });

  test("턴이 없는 글은 처리되지 않은 까닭을 보인다", () => {
    expect(outcomeOf({ turns: [], not_started: { reason: "dm_off" } })).toEqual(
      { kind: "notStarted", reason: "dm_off" },
    );
    expect(outcomeOf({ turns: [], not_started: null })).toEqual({
      kind: "none",
    });
  });

  test("줄에서 10초를 넘게 기다리면 앞선 요청 줄이 나온다", () => {
    const outcome = outcomeOf({ turns: [waiting()], not_started: null });
    if (outcome.kind !== "answering") throw new Error(outcome.kind);
    expect(waitLine(outcome, T0 + QUEUED_NOTICE_MS - 1)).toBeNull();
    expect(waitLine(outcome, T0 + QUEUED_NOTICE_MS)).toBe("dm.wait.queued");
    expect(queuedLineDueIn(outcome, T0 + 4_000)).toBe(6_000);
    expect(queuedLineDueIn(outcome, T0 + QUEUED_NOTICE_MS)).toBeNull();
    const running = outcomeOf({
      turns: [
        turn({
          state: "running",
          ended_at: null,
          decision: null,
          end_reason: null,
          answer: null,
        }),
      ],
      not_started: null,
    });
    if (running.kind !== "answering") throw new Error(running.kind);
    expect(waitLine(running, T0 + 60_000)).toBeNull();
  });
});
