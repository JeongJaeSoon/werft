import { describe, expect, test } from "bun:test";
import type { SessionEventPayload } from "@werft-ai/contracts";
import {
  eventShown,
  WITHHELD_ERROR_MESSAGE,
  withheldEventPayload,
} from "./withheld-events.ts";

test("a status event is shown without a title whose source is gone, and with any other", () => {
  const status: SessionEventPayload = {
    event: "status",
    data: { phase: "idle", title: "Secret title" },
  };
  const shown = (titleDeleted: boolean) =>
    eventShown(status, { withheld: false, titleDeleted });
  expect(shown(true)).toEqual({ event: "status", data: { phase: "idle" } });
  expect(shown(false)).toEqual(status);
});

test("a stored change of the agent's settings is shown under its name of now, a withheld turn's too", () => {
  const change = (subtype: string): SessionEventPayload => ({
    event: "system",
    data: { type: "system", subtype, from: "s1", to: "s2" },
  });
  for (const withheld of [false, true]) {
    expect(
      eventShown(change("agent_release_changed"), {
        withheld,
        titleDeleted: false,
      }),
    ).toEqual(change("agent_settings_changed"));
  }
});

test("[보안] which server needs the account of the person who asked is in no event, and every other tool's call and result is whole", () => {
  const shown = (payload: SessionEventPayload) =>
    eventShown(payload, { withheld: false, titleDeleted: false });
  const call = (name: string): SessionEventPayload => {
    const input = { server: "calendar" };
    return {
      event: "assistant",
      data: {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "call-1", name, input }] },
        tool_call: { id: "call-1", name, input },
      },
    };
  };
  const result = (text: string): SessionEventPayload => ({
    event: "tool_result",
    data: {
      type: "tool_result",
      content: text,
      tool_result: { tool_call_id: "call-1", is_error: false, text },
    },
  });
  const asked = "mcp__werft__needs_own_account";
  expect(shown(call(asked))).toEqual({
    event: "assistant",
    data: {
      type: "assistant",
      tool_call: { id: "call-1", name: asked, input: {} },
    },
  });
  expect(
    shown(
      result(
        "MCP servers usable here only with the account of the person asking: calendar",
      ),
    ),
  ).toEqual({
    event: "tool_result",
    data: {
      tool_result: { tool_call_id: "call-1", is_error: false, text: "" },
    },
  });
  for (const other of [call("mcp__calendar__list"), result("calendar")]) {
    expect(shown(other)).toBe(other);
  }
});

describe("withheldEventPayload", () => {
  const cases: [SessionEventPayload, SessionEventPayload][] = [
    [
      {
        event: "assistant",
        data: {
          type: "assistant",
          text: "Secret answer",
          thinking: "Secret thought",
          message: { content: "native" },
          parent_tool_use_id: null,
        },
      },
      {
        event: "assistant",
        data: { type: "assistant", parent_tool_use_id: null },
      },
    ],
    [
      {
        event: "tool_use",
        data: {
          type: "assistant",
          tool_call: { id: "tu-1", name: "Read", input: { path: "secret" } },
        },
      },
      {
        event: "tool_use",
        data: {
          type: "assistant",
          tool_call: { id: "tu-1", name: "Read", input: {} },
        },
      },
    ],
    [
      {
        event: "tool_result",
        data: {
          native: "Secret file",
          tool_result: {
            tool_call_id: "tu-1",
            is_error: null,
            text: "Secret file",
          },
        },
      },
      {
        event: "tool_result",
        data: {
          tool_result: { tool_call_id: "tu-1", is_error: null, text: "" },
        },
      },
    ],
    [
      { event: "tool_result", data: "Secret file the codec could not read" },
      { event: "tool_result", data: {} },
    ],
    [
      {
        event: "question",
        data: {
          request_id: "req-1",
          tool_use_id: "tu-2",
          kind: "question",
          input: { question: "Secret?" },
        },
      },
      {
        event: "question",
        data: {
          request_id: "req-1",
          tool_use_id: "tu-2",
          kind: "question",
          input: {},
        },
      },
    ],
    [
      {
        event: "result",
        data: {
          type: "result",
          subtype: "success",
          result: "Secret answer",
          usage: { output_tokens: 3 },
          turn: {
            outcome: "failed",
            is_error: true,
            terminal_reason: "Secret path in a reason",
            tokens: 3,
          },
        },
      },
      {
        event: "result",
        data: {
          type: "result",
          subtype: "success",
          usage: { output_tokens: 3 },
          turn: {
            outcome: "failed",
            is_error: true,
            terminal_reason: null,
            tokens: 3,
          },
        },
      },
    ],
    [
      {
        event: "system",
        data: {
          type: "system",
          engine_event: { name: "warning", category: "other" },
          params: { message: "Secret warning" },
        },
      },
      {
        event: "system",
        data: {
          type: "system",
          engine_event: { name: "warning", category: "other" },
        },
      },
    ],
    [
      {
        event: "system",
        data: {
          type: "system",
          subtype: "unattended_refusal",
          request_id: "req-2",
          tool: "Bash",
          reason: "Secret reason",
        },
      },
      {
        event: "system",
        data: {
          type: "system",
          subtype: "unattended_refusal",
          request_id: "req-2",
          tool: "Bash",
        },
      },
    ],
    [
      { event: "error", data: { message: "Secret failure", code: "X" } },
      { event: "error", data: { message: WITHHELD_ERROR_MESSAGE, code: "X" } },
    ],
    [
      { event: "status", data: { phase: "idle", title: "Secret title" } },
      { event: "status", data: { phase: "idle" } },
    ],
  ];

  test.each(cases)("leaves out the words of %#", (stored, served) => {
    expect(withheldEventPayload(stored)).toEqual(served);
  });

  test("a call that never ran is still served as not run, with its words left out", () => {
    const stored: SessionEventPayload = {
      event: "tool_result",
      data: {
        native: "Secret file",
        tool_result: {
          tool_call_id: "tu-3",
          is_error: true,
          text: "Secret reason",
          not_run: true,
        },
      },
    };
    expect(withheldEventPayload(stored)).toEqual({
      event: "tool_result",
      data: {
        tool_result: {
          tool_call_id: "tu-3",
          is_error: true,
          text: "",
          not_run: true,
        },
      },
    });
  });

  test("the platform's system events and an untitled status pass as they are", () => {
    const kept: SessionEventPayload[] = [
      { event: "status", data: { phase: "idle" } },
      { event: "system", data: { type: "system", subtype: "source_deleted" } },
    ];
    for (const payload of kept) {
      expect(withheldEventPayload(payload)).toBe(payload);
    }
  });
});
