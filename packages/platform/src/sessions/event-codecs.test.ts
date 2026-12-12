import { describe, expect, test } from "bun:test";
import {
  presentTurnEvent,
  type SessionEventPayload,
  sessionEventPayloadSchema,
  withStoredNeutralFields,
  workerEventSchema,
} from "@werft-ai/contracts";
import type { EventCodec, RuntimeKind } from "@werft-ai/runtime-core";
import {
  createNeutralizer,
  createToolCallDescriber,
  neutralFieldsOf,
} from "./event-codecs.ts";

// A second engine with an event shape of its own, in the fields the contract
// keeps opaque (`message`, a result's or a tool result's own keys): its codec
// reads them, no consumer outside it does. It takes the one kind the contract
// names, since a result's neutral `runtime.kind` is checked against it.
const secondEngine: EventCodec = {
  kind: "claude_agent_sdk",
  describeToolCall: (call) =>
    call.name === "shell"
      ? {
          kind: "run",
          target: String((call.input as { command: string }).command),
        }
      : { kind: "other", target: null },
  withNeutralFields(event) {
    const data = event.data as Record<string, unknown>;
    const item = (data.item ?? data.message) as
      | Record<string, unknown>
      | undefined;
    if (item === undefined) return event;
    const added =
      event.event === "assistant"
        ? { text: item.said }
        : event.event === "tool_use"
          ? { tool_call: { id: item.call, name: item.tool, input: item.args } }
          : event.event === "tool_result"
            ? {
                tool_result: {
                  tool_call_id: item.call,
                  is_error: item.failed,
                  text: item.output,
                },
              }
            : event.event === "result"
              ? {
                  turn: {
                    outcome: item.outcome,
                    is_error: false,
                    terminal_reason: null,
                    tokens: item.tokens,
                  },
                  runtime: {
                    kind: "claude_agent_sdk",
                    session_ref: item.thread,
                  },
                }
              : {};
    return { ...event, data: { ...data, ...added } } as SessionEventPayload;
  },
};

const stream: SessionEventPayload[] = [
  {
    event: "assistant",
    data: { type: "assistant", message: { said: "Looking." } },
  },
  {
    event: "tool_use",
    data: {
      type: "assistant",
      message: { call: "c1", tool: "shell", args: { command: "ls" } },
    },
  },
  {
    event: "tool_result",
    data: {
      type: "tool_result",
      item: { call: "c1", failed: false, output: "README.md" },
    },
  },
  {
    event: "assistant",
    data: { type: "assistant", message: { said: "Done." } },
  },
  {
    event: "result",
    data: {
      type: "result",
      item: { outcome: "completed", tokens: 12, thread: "th_1" },
    },
  },
] as SessionEventPayload[];

describe("createToolCallDescriber", () => {
  const call = { id: "c1", name: "shell", input: { command: "ls -la" } };

  test("asks the codec the session's runtime kind names", () => {
    expect(
      createToolCallDescriber([secondEngine])("claude_agent_sdk", call),
    ).toEqual({ kind: "run", target: "ls -la" });
  });

  test("a runtime no installed codec reads tells every call as other, with no target", () => {
    const describe = createToolCallDescriber([secondEngine]);
    const other = "other_runtime" as string as RuntimeKind;
    for (const kind of [null, other, "pi_coding_agent" as const]) {
      expect(describe(kind, call)).toEqual({ kind: "other", target: null });
    }
    expect(createToolCallDescriber([])("claude_agent_sdk", call)).toEqual({
      kind: "other",
      target: null,
    });
  });
});

describe("createNeutralizer", () => {
  test("picks the codec the session spec's runtime kind names", () => {
    const unknown: Array<string | null> = [];
    const neutralize = createNeutralizer([secondEngine], {
      unknown: (id) => unknown.push(id),
    });
    const [said] = stream;
    expect(
      neutralize("claude_agent_sdk", said as SessionEventPayload).data,
    ).toMatchObject({ text: "Looking." });
    // No spec, or a kind with no codec (one only a newer contract names).
    const other = "other_runtime" as string as RuntimeKind;
    for (const kind of [null, other]) {
      expect(neutralize(kind, said as SessionEventPayload)).toBe(
        said as SessionEventPayload,
      );
    }
    expect(unknown).toEqual([null, "other_runtime"]);
  });

  test("fields the contract refuses are not added, with a warning", () => {
    const broken: EventCodec = {
      kind: "claude_agent_sdk",
      describeToolCall: () => ({ kind: "other", target: null }),
      withNeutralFields: (event) =>
        ({
          ...event,
          data: { ...event.data, tool_call: { id: 7 } },
        }) as SessionEventPayload,
    };
    const [said] = stream as [SessionEventPayload];
    const refused: string[] = [];
    const neutralize = createNeutralizer([broken], {
      refused: (kind, event) => refused.push(`${kind} ${event}`),
    });
    expect(neutralize("claude_agent_sdk", said)).toBe(said);
    expect(refused).toEqual(["claude_agent_sdk assistant"]);
  });

  test("a second engine's stream reads through the neutral fields alone", () => {
    const neutralize = createNeutralizer([secondEngine]);
    // As /append-events takes it, stores it (neutral fields beside the data)
    // and the event stream reads it back.
    const events = stream.map((sent, index) => {
      const {
        source_sequence: _,
        occurred_at: __,
        ...event
      } = workerEventSchema.parse({
        ...sent,
        source_sequence: index + 1,
        occurred_at: "2026-10-27T00:00:00.000Z",
      });
      const neutral = neutralFieldsOf(neutralize, "claude_agent_sdk", event);
      return sessionEventPayloadSchema.parse({
        event: event.event,
        data: withStoredNeutralFields(event.data, neutral),
      });
    });
    for (const event of events) {
      for (const engineField of ["session_id", "native_type"]) {
        expect(event.data).not.toHaveProperty(engineField);
      }
    }
    expect(events.map((event) => presentTurnEvent(event).summary)).toEqual([
      [{ text: "Looking." }],
      [{ text: "shell: ls" }],
      [
        { key: "session.event.toolResult.unknown" },
        { key: "session.event.toolResult.ok" },
        { text: "README.md" },
      ],
      [{ text: "Done." }],
      [
        { key: "session.event.result.other", params: { subtype: "completed" } },
        { key: "session.event.result.tokens", params: { count: 12 } },
      ],
    ]);
    expect(presentTurnEvent(events[4] as SessionEventPayload).error).not.toBe(
      true,
    );
  });
});
