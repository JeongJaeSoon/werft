import { describe, expect, test } from "bun:test";

import type { SessionEventFrame } from "./sessions.ts";
import { NO_WORK_STEPS, workStepsAfter } from "./work-steps.ts";

let id = 0;
const frame = (
  event: "tool_use" | "tool_result",
  data: Record<string, unknown>,
  over: Partial<SessionEventFrame> = {},
) =>
  ({
    id: String(++id),
    turnId: "1",
    payload: { event, data },
    ...over,
  }) as SessionEventFrame;
const call = (
  name: string,
  input: unknown,
  over: Partial<SessionEventFrame> & { helper?: string } = {},
) => {
  const { helper, ...rest } = over;
  const callId = `call-${++id}`;
  return {
    callId,
    frame: frame(
      "tool_use",
      {
        tool_call: { id: callId, name, input },
        ...(helper ? { parent_tool_use_id: helper } : {}),
      },
      rest,
    ),
  };
};
const read = (...frames: SessionEventFrame[]) =>
  frames.reduce(workStepsAfter, NO_WORK_STEPS).steps;
const shown = (...frames: SessionEventFrame[]) =>
  read(...frames).map(({ text, state }) => `${state} ${text}`);

const todos = (...states: string[]) => ({
  todos: states.map((status, index) => ({ content: `일 ${index}`, status })),
});
const create = (subject: string, number: number, error = false) => {
  const made = call("TaskCreate", { subject });
  return [
    made.frame,
    frame("tool_result", {
      tool_result: {
        tool_call_id: made.callId,
        is_error: error,
        text: `Task #${number} created successfully: ${subject}`,
      },
    }),
  ];
};
const update = (taskId: string, over: Record<string, unknown>) =>
  call("TaskUpdate", { taskId, ...over }).frame;

describe("에이전트가 쓰는 할 일 목록", () => {
  test("통째로 쓴 목록은 마지막에 쓴 것이 지금의 목록이다", () => {
    expect(
      shown(
        call("TodoWrite", todos("in_progress", "pending", "pending")).frame,
        call("TodoWrite", todos("completed", "in_progress")).frame,
      ),
    ).toEqual(["completed 일 0", "in_progress 일 1"]);
  });

  test("한 줄씩 쓴 목록은 번호로 바뀌고 지워지며, 만들지 못한 줄은 없다", () => {
    expect(
      shown(
        ...create("로그 읽기", 1),
        ...create("고치기", 2),
        ...create("버릴 일", 3),
        ...create("만들지 못한 일", 4, true),
        update("1", { status: "completed" }),
        update("2", { status: "in_progress", subject: "시험 고치기" }),
        update("3", { status: "deleted" }),
      ),
    ).toEqual(["completed 로그 읽기", "in_progress 시험 고치기"]);
  });

  test("모두 끝낸 뒤에 쓴 줄은 새 목록을 시작한다", () => {
    expect(
      shown(
        ...create("지난 일", 1),
        update("1", { status: "completed" }),
        ...create("새 일", 2),
        ...create("그다음 일", 3),
      ),
    ).toEqual(["pending 새 일", "pending 그다음 일"]);
  });

  test("진행 글의 단계는 받아들여진 마지막 것이 지금의 목록이다", () => {
    const written = (error: boolean, input: Record<string, unknown>) => {
      const made = call("mcp__werft__update_progress", input);
      return [
        made.frame,
        frame("tool_result", {
          tool_result: {
            tool_call_id: made.callId,
            is_error: error,
            text: "",
          },
        }),
      ];
    };
    const noted = (error: boolean, ...states: string[]) =>
      written(error, {
        steps: states.map((state, n) => ({ title: `단계 ${n}`, state })),
      });
    expect(
      shown(
        ...noted(false, "now", "left", "left"),
        ...noted(false, "done", "now", "left"),
        ...noted(true, "done", "done", "done"),
        // An engine started before an upgrade still writes a note this way.
        ...written(false, { now: "PR 열기" }),
      ),
    ).toEqual(["completed 단계 0", "in_progress 단계 1", "pending 단계 2"]);
  });

  test("도우미의 목록과 가린 글은 넣지 않는다", () => {
    expect(
      shown(
        call("TodoWrite", todos("pending"), { helper: "call-x" }).frame,
        call("TodoWrite", todos("pending"), {
          sourceDeletedAt: "2026-12-28T05:00:00.000Z",
        }).frame,
      ),
    ).toEqual([]);
  });

  test("줄마다 그 글을 쓴 턴을 함께 둔다", () => {
    const later = call("TodoWrite", todos("pending"), { turnId: "7" }).frame;
    expect(read(later)[0]?.turnId).toBe("7");
  });
});
