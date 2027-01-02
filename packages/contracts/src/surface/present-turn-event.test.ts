import { describe, expect, test } from "bun:test";
import {
  APPROVAL_CHECKPOINT_FAILURE_VALUES,
  readStoredEvent,
  repositoryRestoreFailedEventDataSchema,
  SESSION_EVENT_NAMES,
  type SessionEventName,
  STATUS_EVENT_PHASE_VALUES,
  sseEventSchema,
} from "../api/event.ts";
import * as contracts from "../index.ts";
import {
  presentTurnEvent,
  type TurnEventPresentation,
} from "./present-turn-event.ts";

const AT = "2026-10-21T02:54:00.000Z";

// One readable payload per event name; status gets one per phase below.
const PAYLOADS: Record<SessionEventName, unknown[]> = {
  system: [
    { type: "system", engine_event: { name: "init", category: "started" } },
    {
      type: "system",
      engine_event: { name: "vcs_state_changed", category: "workspace" },
    },
    {
      type: "system",
      engine_event: { name: "compact_boundary", category: "other" },
    },
    {
      type: "system",
      engine_event: { name: "thinking_tokens", category: "thinking" },
    },
    {
      type: "system",
      engine_event: { name: "command_lifecycle", category: "internal" },
    },
    { type: "system" },
    // The platform's own: named by their subtype, never folded.
    { type: "system", subtype: "context_gap_detected" },
    { type: "system", subtype: "thinking_tokens" },
  ],
  assistant: [
    { type: "assistant", text: "Listing files" },
    { type: "assistant", text: "x".repeat(300) },
    { type: "assistant", thinking: "Read it first." },
    { type: "assistant", thinking: "" },
    { type: "assistant" },
    // The engine's own message is never read.
    {
      type: "assistant",
      message: { content: [{ type: "text", text: "not shown" }] },
    },
  ],
  tool_use: [
    {
      type: "assistant",
      tool_call: {
        id: "tu_1",
        name: "Bash",
        input: { command: "rm -rf build", description: "Clean" },
      },
    },
    {
      type: "assistant",
      tool_call: {
        id: "tu_2",
        name: "Bash",
        input: { command: `echo ${"x".repeat(200)}\nsecond` },
      },
    },
    {
      type: "assistant",
      tool_call: { id: "tu_3", name: "TodoWrite", input: {} },
    },
  ],
  tool_result: [
    { tool_result: { tool_call_id: "tu_1", is_error: false, text: "a.txt" } },
    {
      tool_result: {
        tool_call_id: "tu_1",
        is_error: true,
        text: "make: *** No rule\nline 2\nline 3",
      },
    },
    { tool_result: { tool_call_id: "tu_1", is_error: null, text: "" } },
    "plain text result",
  ],
  question: [
    {
      request_id: "req_1",
      tool_use_id: "tu_1",
      kind: "permission",
      tool: "Edit",
      input: { file_path: "/repo/a.ts" },
    },
    {
      request_id: "req_1",
      tool_use_id: "tu_1",
      kind: "question",
      tool: "AskUserQuestion",
      input: { questions: [{ question: "Which branch?" }, { question: "?" }] },
    },
    {
      request_id: "req_1",
      tool_use_id: "tu_1",
      kind: "question",
      tool: "AskUserQuestion",
      input: {
        questions: [
          {
            question_id: "q_1",
            prompt: "Deploy where first?",
            options: [{ option_id: "o_1", label: "Staging" }],
            multi_select: false,
            allow_free_text: false,
          },
        ],
      },
    },
    {
      request_id: "req_1",
      tool_use_id: "tu_1",
      kind: "question",
      input: { path: "/repo" },
    },
    {
      request_id: "req_1",
      tool_use_id: "tu_1",
      kind: "question",
      input: {},
    },
  ],
  result: [
    {
      type: "result",
      subtype: "success",
      turn: {
        outcome: "success",
        is_error: false,
        terminal_reason: "completed",
        tokens: 150,
      },
    },
    {
      type: "result",
      subtype: "error_max_turns",
      turn: {
        outcome: "error_max_turns",
        is_error: true,
        terminal_reason: null,
        tokens: null,
      },
    },
  ],
  status: STATUS_EVENT_PHASE_VALUES.map((phase) => ({ phase })),
  error: [{ message: "engine crashed", code: "ENGINE" }],
};

// Every fixture is a frame the public SSE contract accepts, unwrapped the way
// a reader holds it.
const FIXTURES = SESSION_EVENT_NAMES.flatMap((name) =>
  PAYLOADS[name].map((data, index) => {
    const frame = sseEventSchema.parse({
      id: `${name}_${index}`,
      event: name,
      data: {
        schema_version: 1,
        session_id: "6f1c2b5e-8a4d-4c3f-9e2a-1b7d5c9e0a42",
        turn_id: "turn_1",
        attempt_id: null,
        occurred_at: AT,
        data,
      },
    });
    return { id: frame.id, event: frame.event, data: frame.data.data };
  }),
);

describe("presentTurnEvent", () => {
  test("is exported from the package", () => {
    expect(contracts.presentTurnEvent).toBe(presentTurnEvent);
  });

  test("every event name × status phase gets a label", () => {
    for (const name of SESSION_EVENT_NAMES) {
      for (const phase of STATUS_EVENT_PHASE_VALUES) {
        const presented = presentTurnEvent({ event: name, data: { phase } });
        expect(presented.label.key).toBeString();
        expect(presented.label.key).not.toBe("");
      }
    }
    for (const phase of STATUS_EVENT_PHASE_VALUES) {
      const presented = presentTurnEvent({ event: "status", data: { phase } });
      expect(presented.label).toEqual({ key: "session.event.kind.status" });
      expect(presented.summary).toEqual([
        {
          key:
            phase === "interrupting" || phase === "engine_stopped"
              ? `session.event.phase.${phase}`
              : `sessions.status.${phase === "failed" ? "needs_look" : phase}`,
        },
      ]);
    }
  });

  test("a question says what it asks, in the worker's shape and the SDK's", () => {
    const asked = FIXTURES.filter(
      (fixture) =>
        fixture.event === "question" &&
        (fixture.data as { tool?: string }).tool === "AskUserQuestion",
    ).map((fixture) => presentTurnEvent(fixture).summary);
    expect(asked).toEqual([
      [{ text: "Which branch? / ?" }],
      [{ text: "Deploy where first?" }],
    ]);
  });

  test("a turn that ended in an error is not called complete", () => {
    const said = (is_error: boolean) =>
      presentTurnEvent({
        event: "result",
        data: {
          type: "result",
          subtype: "success",
          turn: {
            outcome: "success",
            is_error,
            terminal_reason: is_error ? "api_error" : "completed",
            tokens: null,
          },
        },
      }).summary;
    expect(said(true)).toEqual([{ key: "session.event.result.failed" }]);
    expect(said(false)).toEqual([{ key: "session.event.result.success" }]);
  });

  test("an event it cannot read gets the generic label and does not throw", () => {
    const generic: TurnEventPresentation = {
      label: { key: "sessions.status.running" },
      summary: [],
    };
    const unreadable: { event: string; data?: unknown }[] = [
      { event: "heartbeat", data: {} },
      { event: "", data: null },
      { event: "status" },
      { event: "status", data: { phase: "warming_up" } },
      { event: "status", data: { phase: 3 } },
      { event: "status", data: [] },
      { event: "error", data: { message: { nested: true } } },
      { event: "result", data: { type: "result" } },
      { event: "assistant", data: "text" },
      { event: "question", data: 42 },
      { event: "system", data: null },
    ];
    for (const event of unreadable) {
      expect(presentTurnEvent(event)).toEqual(generic);
    }
    const throwing = [
      null,
      {
        event: "status",
        get data(): unknown {
          throw new Error("getter");
        },
      },
      JSON.parse('{"event":"system","data":{"subtype":{"toString":null}}}'),
    ];
    for (const event of throwing) {
      expect(presentTurnEvent(event)).toEqual(generic);
    }
    const hostile = {
      event: "assistant",
      data: { text: { toString: null }, tool_call: [], thinking: 1 },
    };
    expect(() => presentTurnEvent(hostile)).not.toThrow();
  });

  test("a reply keeps its whole Markdown in reply while summary stays clipped", () => {
    const long = `**bold** ${"x".repeat(300)}\n\n- item`;
    const presented = presentTurnEvent({
      event: "assistant",
      data: { type: "assistant", text: `  ${long}  ` },
    });
    expect(presented.reply).toBe(long);
    expect(presented.summary).toEqual([{ text: `${long.slice(0, 200)}…` }]);
    for (const quiet of [
      { type: "assistant", thinking: "Read it first." },
      { type: "assistant", tool_call: { id: "c1", name: "Bash", input: {} } },
    ]) {
      expect(
        presentTurnEvent({ event: "assistant", data: quiet }).reply,
      ).toBeUndefined();
    }
  });

  test("returns keys and event text, never wording of its own", () => {
    expect(
      presentTurnEvent(
        { event: "tool_result", data: PAYLOADS.tool_result[1] },
        { toolName: "Bash" },
      ),
    ).toEqual({
      label: { key: "session.event.kind.toolResult" },
      summary: [
        { key: "session.event.toolResult", params: { tool: "Bash" } },
        { key: "session.event.toolResult.error" },
        { text: "make: *** No rule" },
        { key: "session.event.toolResult.lines", params: { count: 3 } },
      ],
      error: true,
    });
    expect(
      presentTurnEvent({ event: "system", data: PAYLOADS.system[3] }),
    ).toMatchObject({ fold: "thinking_tick" });
    expect(
      presentTurnEvent({ event: "system", data: PAYLOADS.system[4] }),
    ).toMatchObject({ fold: "debug" });
  });

  test("a status that gave up for want of room says so, and whether the session went back to paused", () => {
    const given = (admission_state: string) =>
      presentTurnEvent({
        event: "status",
        data: { phase: "idle", code: "NO_CAPACITY", admission_state },
      });
    expect(given("active")).toEqual({
      label: { key: "session.event.kind.status" },
      summary: [{ key: "session.event.noCapacity" }],
      error: true,
    });
    expect(given("paused").summary).toEqual([
      { key: "session.event.noCapacityPaused" },
    ]);
  });

  test("a status that says the worker lost its lease reads as the cut-off turn, not as a phase", () => {
    expect(
      presentTurnEvent({
        event: "status",
        data: {
          phase: "idle",
          code: "WORKER_OWNERSHIP_LOST",
          admission_state: "active",
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.status" },
      summary: [{ key: "session.event.workerOwnershipLost" }],
      error: true,
    });
  });

  test("the same code reads by the turn's reason: a worker that went away is not told as a lost connection", () => {
    const summary = (terminal_reason: string | undefined) =>
      presentTurnEvent({
        event: "status",
        data: {
          phase: "idle",
          code: "WORKER_OWNERSHIP_LOST",
          admission_state: "active",
          ...(terminal_reason === undefined ? {} : { terminal_reason }),
        },
      }).summary;
    expect(summary("worker_gone")).toEqual([
      { key: "session.event.workerGone" },
    ]);
    expect(summary("worker_ownership_lost")).toEqual([
      { key: "session.event.workerOwnershipLost" },
    ]);
  });

  test("a cut-off turn run again by itself says so, its last run says the retries ended, and one that had answered that its work was not saved", () => {
    const summary = (retry: string | undefined) =>
      presentTurnEvent({
        event: "status",
        data: {
          phase: "idle",
          code: "WORKER_OWNERSHIP_LOST",
          admission_state: "active",
          terminal_reason: "worker_gone",
          ...(retry === undefined ? {} : { retry }),
        },
      }).summary;
    expect(summary("again")).toEqual([
      { key: "session.event.cutTurnRetrying" },
    ]);
    expect(summary("gave_up")).toEqual([
      { key: "session.event.cutTurnGaveUp" },
    ]);
    expect(summary("answered")).toEqual([
      { key: "session.event.answeredUnsaved" },
    ]);
    expect(summary(undefined)).toEqual([{ key: "session.event.workerGone" }]);
  });

  test("a stored status failure whose code this build no longer words still reads as a failure, by its code", () => {
    expect(
      presentTurnEvent({
        event: "status",
        data: {
          phase: "idle",
          code: "CODEX_SANDBOX_NOT_INSTALLED",
          admission_state: "active",
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.status" },
      summary: [{ text: "CODEX_SANDBOX_NOT_INSTALLED" }],
      error: true,
    });
  });

  test("a budget account's refusal says whose account by key; a refusal without an owner keeps its text", () => {
    const refused = (budget_owner?: string) => ({
      code: contracts.BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
      message: "refused",
      ...(budget_owner === undefined ? {} : { budget_owner }),
    });
    for (const [owner, key] of [
      ["user", "session.event.error.budgetAccountUser"],
      ["team", "session.event.error.budgetAccountTeam"],
      ["agent", "session.event.error.budgetAccountAgent"],
    ] as const) {
      expect(
        presentTurnEvent({ event: "error", data: refused(owner) }),
      ).toEqual({
        label: { key: "session.event.kind.error" },
        summary: [{ key }],
        error: true,
      });
    }
    // No owner, or one no account kind names (an object's own key either).
    for (const owner of [undefined, "workspace", "toString"]) {
      expect(
        presentTurnEvent({ event: "error", data: refused(owner) }).summary,
      ).toEqual([{ text: "refused" }]);
    }
    // A budget of 0 lifts when it is set, so no month is named.
    expect(
      presentTurnEvent({
        event: "error",
        data: { ...refused("agent"), budget_zero: "true" },
      }),
    ).toEqual({
      label: { key: "session.event.kind.error" },
      summary: [{ key: "session.event.error.agentBudgetZero" }],
      error: true,
    });
  });

  test("a budget account's refusal names the budget time zone it was cut in; UTC, or none an older image kept, keeps the UTC key", () => {
    const refused = (
      budget_owner: "user" | "team",
      budget_time_zone?: string,
    ) => ({
      code: contracts.BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
      message: "refused",
      budget_owner,
      ...(budget_time_zone === undefined ? {} : { budget_time_zone }),
    });
    expect(
      presentTurnEvent({ event: "error", data: refused("user", "Asia/Seoul") })
        .summary,
    ).toEqual([
      {
        key: "session.event.error.budgetAccountUserZoned",
        params: { zone: "Asia/Seoul" },
      },
    ]);
    expect(
      presentTurnEvent({
        event: "error",
        data: refused("team", "America/New_York"),
      }).summary,
    ).toEqual([
      {
        key: "session.event.error.budgetAccountTeamZoned",
        params: { zone: "America/New_York" },
      },
    ]);
    for (const data of [refused("team", "UTC"), refused("team")]) {
      expect(presentTurnEvent({ event: "error", data }).summary).toEqual([
        { key: "session.event.error.budgetAccountTeam" },
      ]);
    }
  });

  test("a budget account's refusal kept with the day it lifts on names that day and its zone, UTC too", () => {
    const refused = (
      budget_owner: "user" | "team" | "agent",
      budget_time_zone: string,
    ) => ({
      code: contracts.BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
      message: "refused",
      budget_owner,
      budget_time_zone,
      budget_lifts_on: "2027-02-01",
    });
    expect(
      presentTurnEvent({ event: "error", data: refused("agent", "Asia/Seoul") })
        .summary,
    ).toEqual([
      {
        key: "session.event.error.budgetAccountAgentDated",
        params: { date: "2027-02-01", zone: "Asia/Seoul" },
      },
    ]);
    expect(
      presentTurnEvent({ event: "error", data: refused("user", "UTC") })
        .summary,
    ).toEqual([
      {
        key: "session.event.error.budgetAccountUserDated",
        params: { date: "2027-02-01", zone: "UTC" },
      },
    ]);
    expect(
      presentTurnEvent({
        event: "error",
        data: refused("team", "Pacific/Pago_Pago"),
      }).summary,
    ).toEqual([
      {
        key: "session.event.error.budgetAccountTeamDated",
        params: { date: "2027-02-01", zone: "Pacific/Pago_Pago" },
      },
    ]);
  });

  test("a budget account's refusal only the call's reserve made names its cost and what was left, and no amount where one is withheld or was not kept; one with neither reads as the limit reached", () => {
    const refused = (kept: Record<string, unknown> = {}) => ({
      code: contracts.BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
      message: "refused",
      budget_owner: "team",
      ...kept,
    });
    expect(
      presentTurnEvent({
        event: "error",
        data: refused({
          budget_short: "true",
          reserve_cost_usd: "2.867200",
          budget_left_usd: "0.994000",
        }),
      }),
    ).toEqual({
      label: { key: "session.event.kind.error" },
      summary: [
        {
          key: "session.event.error.budgetReserve",
          params: { cost: "$2.87", left: "$0.99" },
        },
      ],
      error: true,
    });
    // Held by other work: said so, with no amount though both were kept.
    expect(
      presentTurnEvent({
        event: "error",
        data: refused({
          budget_short: "true",
          budget_held: "true",
          reserve_cost_usd: "2.867200",
          budget_left_usd: "0.994000",
        }),
      }).summary,
    ).toEqual([{ key: "session.event.error.budgetHeld" }]);
    // Withheld from who may not see the budget; an older image kept the cost
    // alone.
    for (const data of [
      refused({ budget_short: "true" }),
      refused({ reserve_cost_usd: "2.867200" }),
    ]) {
      expect(presentTurnEvent({ event: "error", data })).toEqual({
        label: { key: "session.event.kind.error" },
        summary: [{ key: "session.event.error.budgetShort" }],
        error: true,
      });
    }
    // The month's zone and the day it lifts on, where they were kept.
    for (const [kept, summary] of [
      [
        { budget_time_zone: "Asia/Seoul" },
        {
          key: "session.event.error.budgetShortZoned",
          params: { zone: "Asia/Seoul" },
        },
      ],
      [
        { budget_time_zone: "UTC", budget_lifts_on: "2027-02-01" },
        {
          key: "session.event.error.budgetShortDated",
          params: { date: "2027-02-01", zone: "UTC" },
        },
      ],
    ] as const) {
      expect(
        presentTurnEvent({
          event: "error",
          data: refused({ budget_short: "true", ...kept }),
        }).summary,
      ).toEqual([summary]);
    }
    // No cost kept, or one that reads as no amount: the limit's line.
    for (const data of [
      refused(),
      refused({ reserve_cost_usd: "2.87 USD" }),
      refused({ reserve_cost_usd: 2.87 }),
    ]) {
      expect(presentTurnEvent({ event: "error", data }).summary).toEqual([
        { key: "session.event.error.budgetAccountTeam" },
      ]);
    }
  });

  test("a session's own limit's refusal names the limit by key; an unknown one keeps its text", () => {
    const refused = (session_limit: string) => ({
      code: contracts.BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
      message: "refused",
      session_limit,
    });
    for (const [limit, key] of [
      ["spend", "session.event.error.sessionSpend"],
      ["unknown_price_tokens", "session.event.error.sessionUnknownPriceTokens"],
    ] as const) {
      expect(
        presentTurnEvent({ event: "error", data: refused(limit) }),
      ).toEqual({
        label: { key: "session.event.kind.error" },
        summary: [{ key }],
        error: true,
      });
    }
    expect(
      presentTurnEvent({ event: "error", data: refused("later") }).summary,
    ).toEqual([{ text: "refused" }]);
  });

  test("an attempt cut for a removed model says so by key, other errors keep their text", () => {
    const cut = {
      code: contracts.MODEL_NOT_ALLOWED_EVENT_CODE,
      message: "cut",
      model: "claude-old",
    };
    expect(presentTurnEvent({ event: "error", data: cut })).toEqual({
      label: { key: "session.event.kind.error" },
      summary: [
        {
          key: "session.event.error.modelNotAllowed",
          params: { model: "claude-old" },
        },
      ],
      error: true,
    });
    // A connection that is gone has its own sentence, with the
    // model; an event from before the field reads as a removed model.
    expect(
      presentTurnEvent({
        event: "error",
        data: { ...cut, cause: "connection_removed" },
      }),
    ).toMatchObject({
      summary: [
        {
          key: "session.event.error.modelConnectionRemoved",
          params: { model: "claude-old" },
        },
      ],
    });
    // Without the model there is no sentence to build: the stored text shows.
    expect(
      presentTurnEvent({
        event: "error",
        data: { code: cut.code, message: "cut" },
      }),
    ).toMatchObject({ summary: [{ text: "cut" }], error: true });
  });

  test("a session stopped for a removed model names the model and the connection it left", () => {
    const stopped = {
      code: contracts.MODEL_NOT_ALLOWED_EVENT_CODE,
      message: "stopped",
      model: "claude-old",
      cause: "model_removed",
      connection_id: "anthropic-main",
    };
    expect(presentTurnEvent({ event: "error", data: stopped })).toEqual({
      label: { key: "session.event.kind.error" },
      summary: [
        {
          key: "session.event.error.modelRemoved",
          params: { model: "claude-old", connection: "anthropic-main" },
        },
      ],
      error: true,
    });
    // A connection that is gone keeps its own sentence, named or not.
    expect(
      presentTurnEvent({
        event: "error",
        data: { ...stopped, cause: "connection_removed" },
      }),
    ).toMatchObject({
      summary: [{ key: "session.event.error.modelConnectionRemoved" }],
    });
  });

  test("a request no one may answer says so, by the place it was asked", () => {
    const refused = (place: string) =>
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "no_approver",
          request_id: "toolu_1",
          place,
        },
      });
    expect(refused("private_channel")).toMatchObject({
      summary: [{ key: "session.event.noApproverChannel" }],
      error: true,
    });
    for (const place of ["scheduled", "public_channel", "console", "api"]) {
      expect(refused(place)).toMatchObject({
        summary: [{ key: "session.event.noApprover" }],
      });
    }
    // An engine's own system event of that name is not the refusal.
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "no_approver" },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ text: "no_approver" }],
    });
  });

  test("a request a routine's work was refused says what it was, with the check's reason where it gave one, and is no error", () => {
    const refused = (more: Record<string, unknown>) =>
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "unattended_refusal", ...more },
      });
    const asked = { request_id: "toolu_1" };
    const shown = [
      refused(asked),
      refused({ ...asked, tool: "Bash" }),
      refused({ ...asked, tool: "Bash", reason: "writes outside" }),
    ];
    expect(shown.map((event) => event?.summary)).toEqual([
      [{ key: "session.event.unattendedRefusal" }],
      [
        {
          key: "session.event.unattendedRefusal.tool",
          params: { tool: "Bash" },
        },
      ],
      [
        {
          key: "session.event.unattendedRefusal.toolWhy",
          params: { tool: "Bash", reason: "writes outside" },
        },
      ],
    ]);
    expect(shown.some((event) => event?.error === true)).toBe(false);
    // An engine's own system event of that name is not the refusal.
    expect(refused({})).toMatchObject({
      summary: [{ text: "unattended_refusal" }],
    });
  });

  test("a server whose tools a turn goes without is named with why, and a reason this build does not know is shown as it came", () => {
    const left = (reason: string) =>
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "mcp_server_left_out",
          server: "tracker",
          reason,
        },
      })?.summary;
    for (const why of ["no_answer", "account", "not_allowed"] as const) {
      expect(left(why)).toEqual([
        {
          key: `session.event.mcpServerLeftOut.${why}`,
          params: { server: "tracker" },
        },
      ]);
    }
    expect(left("later")).toEqual([{ text: "mcp_server_left_out" }]);
  });

  test("a request that came into a look-around session says the session no longer only reads", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "look_around_interjected",
          routine_id: crypto.randomUUID(),
          requester_kind: "user",
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.lookAroundInterjected" }],
    });
  });

  test("a turn that parked or whose parked requests lapsed says so; a lost wait and an engine's own event of that name do not", () => {
    const waited = (stage: string) =>
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "input_wait",
          stage,
          request_ids: ["toolu_1"],
        },
      });
    expect(waited("parked")).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.inputWaitParked" }],
    });
    expect(waited("expired")).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.inputWaitExpired" }],
    });
    expect(waited("lost")).toMatchObject({ summary: [{ text: "input_wait" }] });
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "input_wait", stage: "parked" },
      }),
    ).toMatchObject({ summary: [{ text: "input_wait" }] });
  });

  test("requests that lapsed while the park holds the session say they still take an answer; those that count as declined, and those their turn ended on, say so", () => {
    const lapsed = (stage: string) =>
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "input_wait",
          stage,
          request_ids: ["toolu_1"],
        },
      }).summary;
    expect(lapsed("held")).toEqual([{ key: "session.event.inputWaitHeld" }]);
    expect(lapsed("ended")).toEqual([{ key: "session.event.inputWaitEnded" }]);
    expect(lapsed("unused")).toEqual([
      { key: "session.event.inputWaitUnused" },
    ]);
    expect(lapsed("expired")).toEqual([
      { key: "session.event.inputWaitExpired" },
    ]);
  });

  test("paths a restore left out are named, those of an unsafe shape dropped, with the count of all", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_paths_not_restored",
          restored_revision: 2,
          paths: ["dist/", "$(curl evil)", "node_modules/"],
          count: 4,
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.workspacePathsNotRestored",
          params: { paths: "dist/, node_modules/", count: "4" },
        },
      ],
    });
    // One name is still a list, with the count of all beside it.
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_paths_not_restored",
          restored_revision: 2,
          paths: ["dist/"],
          count: 1,
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.workspacePathsNotRestored",
          params: { paths: "dist/", count: "1" },
        },
      ],
    });
    // No name may be shown: one line with only the count, not the raw key.
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_paths_not_restored",
          restored_revision: 2,
          paths: ["$(curl evil)"],
          count: 2,
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.workspacePathsNotRestoredUnnamed",
          params: { count: "2" },
        },
      ],
    });
    // An engine's own system event of that name, carrying no list, is not it.
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "workspace_paths_not_restored" },
      }),
    ).toMatchObject({ summary: [{ text: "workspace_paths_not_restored" }] });
  });

  test("a restore onto a replaced base says how much it merged and left behind", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_base_missing",
          restored_revision: 2,
          conflicts: 3,
          kept: 1,
          commits: 4,
          branches: 5,
          stashes: 6,
        },
      }).summary,
    ).toEqual([
      {
        key: "session.event.workspaceBaseMissing",
        params: {
          conflicts: "3",
          kept: "1",
          commits: "4",
          branches: "5",
          stashes: "6",
        },
      },
    ]);
  });

  test.each([
    [
      { branches: ["a", "b"], count: 2 },
      {
        key: "session.event.mergedBranchesLost",
        params: { names: "a, b" },
      },
    ],
    [
      { branches: ["a", "b", "c", "d"], count: 5 },
      {
        key: "session.event.mergedBranchesLost.more",
        params: { names: "a, b, c", more: 2 },
      },
    ],
    // A name that is not one to show is counted, never written.
    [
      { branches: ["a\nb"], count: 1 },
      {
        key: "session.event.mergedBranchesLost.unnamed",
        params: { count: 1 },
      },
    ],
    [{ branches: "a", count: "many" }, undefined],
    [undefined, undefined],
  ])(
    "a restore names the merged branches the remote lost: %p",
    (lost, said) => {
      const { summary } = presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "workspace_base_missing", lost },
      });
      expect(summary[1]).toEqual(said as (typeof summary)[number]);
    },
  );

  test("a session moved to the next model of its series names both models", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "model_migrated",
          from: "claude-old",
          to: "claude-new",
        },
      }),
    ).toMatchObject({
      summary: [
        {
          key: "session.event.modelMigrated",
          params: { from: "claude-old", to: "claude-new" },
        },
      ],
    });
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "model_migrated", from: "claude-old" },
      }),
    ).toMatchObject({ summary: [{ text: "model_migrated" }] });
  });

  test("a session pinned to its agent's new release says its settings changed, without the release ids", () => {
    const moved = {
      type: "system",
      subtype: "agent_settings_changed",
      from: "sha256:earlier",
      to: "sha256:active",
    };
    for (const ids of [{}, { from: null, to: null }]) {
      const data = { ...moved, ...ids };
      expect(presentTurnEvent({ event: "system", data }).summary).toEqual([
        { key: "session.event.agentSettingsChanged" },
      ]);
    }
    expect(
      presentTurnEvent({ event: "system", data: { ...moved, only: "mcp" } })
        .summary,
    ).toEqual([{ key: "session.event.mcpToolsChanged" }]);
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          ...moved,
          from_model: "claude-sonnet-5",
          to_model: "claude-opus-5",
        },
      }).summary,
    ).toEqual([
      {
        key: "session.event.agentSettingsChangedModel",
        params: { from: "claude-sonnet-5", to: "claude-opus-5" },
      },
    ]);
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "agent_settings_changed" },
      }),
    ).toMatchObject({ summary: [{ text: "agent_settings_changed" }] });
  });

  test("a launch moved off a retracted worker image names both images", () => {
    const moved = {
      type: "system",
      subtype: "worker_image_replaced",
      from: "sha256:retracted",
      to: "sha256:fixed",
      reason: "retracted",
    };
    expect(presentTurnEvent({ event: "system", data: moved })).toMatchObject({
      summary: [
        {
          key: "session.event.workerImageReplaced",
          params: { from: "sha256:retracted", to: "sha256:fixed" },
        },
      ],
    });
    // A reason this reader does not know reads as its bare subtype.
    expect(
      presentTurnEvent({
        event: "system",
        data: { ...moved, reason: "rebuilt" },
      }),
    ).toMatchObject({ summary: [{ text: "worker_image_replaced" }] });
  });

  test("a repository launch explains the decision with names only", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "repository_environment",
          reason: "docker_blocked",
          repositories: ["web", "docs"],
        },
      }),
    ).toMatchObject({
      summary: [
        {
          key: "session.event.configBlocked",
          params: { repositories: "web, docs" },
        },
      ],
    });
  });

  test("the repository's tool versions say what runs, and why where it is the image's", () => {
    const of = { tool: "node", file: ".nvmrc", asked: "22" };
    const kept = { ...of, kind: "kept", because: "too_new" };
    const shown = (...outcomes: unknown[]) =>
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "tool_versions", outcomes },
      }).summary;
    expect(
      shown(
        { ...of, kind: "used", version: "22.20.0", from: "installed" },
        { ...kept, version: "26.15.1" },
        { ...kept, version: null },
        { ...of, kind: "skipped", because: "not_listed" },
      ),
    ).toEqual([
      {
        key: "session.event.toolUsed",
        params: { tool: "node", version: "22.20.0", file: ".nvmrc" },
      },
      {
        key: "session.event.toolKept.too_new",
        params: { name: "node 22", file: ".nvmrc" },
      },
      {
        key: "session.event.toolImageRuns",
        params: { tool: "node", version: "26.15.1" },
      },
      {
        key: "session.event.toolKept.too_new",
        params: { name: "node 22", file: ".nvmrc" },
      },
      { key: "session.event.toolNone", params: { tool: "node" } },
      {
        key: "session.event.toolSkipped.not_listed",
        params: { name: "node 22", file: ".nvmrc" },
      },
    ]);
    const skipped = { ...of, kind: "skipped", because: "not_listed" };
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "tool_versions",
          outcomes: [skipped],
          more: 3,
        },
      }).summary.at(-1),
    ).toEqual({ key: "session.event.toolMore", params: { count: "3" } });
    // A worker ahead of this reader may give a reason it has no words for.
    expect(
      shown({ ...kept, version: null, because: "later" }, null, "x"),
    ).toEqual([{ text: "tool_versions" }]);
  });

  test("a session lowered from the highest level to standard says so without naming a runtime", () => {
    const lowered = {
      type: "system",
      subtype: "isolation_lowered",
      from: "highest",
      to: "standard",
      reason: "highest_unavailable",
    };
    expect(presentTurnEvent({ event: "system", data: lowered })).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.isolationLowered" }],
    });
    // A step or reason this reader does not know reads as its bare subtype.
    expect(
      presentTurnEvent({
        event: "system",
        data: { ...lowered, to: "reduced" },
      }),
    ).toMatchObject({ summary: [{ text: "isolation_lowered" }] });
    expect(
      presentTurnEvent({
        event: "system",
        data: { ...lowered, reason: "other" },
      }),
    ).toMatchObject({ summary: [{ text: "isolation_lowered" }] });
  });

  test("a session held after repeated server shutdowns says why on its timeline", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: { type: "system", subtype: "turn_drain_held" },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.drainHeld" }],
    });
  });

  test("a session that starts on a new workspace says its last one is gone", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_started_over",
          attempt_id: "att-1",
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.workspaceStartedOver" }],
    });
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "workspace_started_over",
          attempt_id: "att-1",
          checkpoint_damaged: true,
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.workspaceStartedOver.damaged" }],
    });
  });

  test("work a worker left unsaved says why it went, and whether there is a save", () => {
    const key = "session.event.unsavedWorkDropped";
    for (const [left_for, named] of [
      // An event older than the field, and a reason this build does not know.
      [undefined, key],
      ["of_a_later_release", key],
      ["saves_failing", key],
      ["session_limit", `${key}.sessionLimit`],
      ["model_removed", `${key}.modelRemoved`],
      ["worker_replaced", `${key}.workerReplaced`],
      ["server_stopped", `${key}.serverStopped`],
      ["emergency_stopped", `${key}.emergencyStopped`],
    ]) {
      const said = (saved_at: string | null, repository?: boolean) =>
        presentTurnEvent({
          event: "system",
          data: {
            type: "system",
            subtype: "unsaved_work_dropped",
            saved_at,
            reason: "publish_failed",
            left_for,
            repository,
          },
        }).summary;
      // An event older than `repository` is of a session that had one.
      for (const repository of [undefined, true]) {
        expect(said(AT, repository)).toEqual([
          { key: named, params: { savedAt: AT } },
        ] as never);
        expect(said(null, repository)).toEqual([
          { key: `${named}.neverSaved` },
        ] as never);
      }
      expect(said(AT, false)).toEqual([
        { key: `${named}.noRepository`, params: { savedAt: AT } },
      ] as never);
      expect(said(null, false)).toEqual([
        { key: `${named}.neverSaved.noRepository` },
      ] as never);
    }
  });

  test("the result of a call that never ran is no failure", () => {
    expect(
      presentTurnEvent(
        {
          event: "tool_result",
          data: {
            tool_result: {
              tool_call_id: "tu-1",
              is_error: true,
              not_run: true,
              text: "",
            },
          },
        },
        { toolName: "Bash" },
      ),
    ).toMatchObject({
      summary: [
        { key: "session.event.toolResult", params: { tool: "Bash" } },
        { key: "session.event.toolResult.notRun" },
      ],
      error: false,
    });
  });

  test("a pull request found later is named by its number", () => {
    const { summary } = presentTurnEvent({
      event: "system",
      data: {
        type: "system",
        subtype: "pull_request_found",
        number: 8,
        url: "https://github.com/acme/app/pull/8",
      },
    });
    expect(summary).toEqual([
      { key: "session.event.pullRequestFound", params: { number: "8" } },
    ] as never);
  });

  test("a restore that went back to an earlier checkpoint says what was lost", () => {
    const fallback = {
      type: "system",
      subtype: "checkpoint_restore_fallback",
      attempt_id: "att-1",
      pointer_revision: 3,
      restored_revision: 2,
      skipped: [{ revision: 3, reason: "manifest object is missing" }],
    };
    expect(presentTurnEvent({ event: "system", data: fallback })).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [{ key: "session.event.checkpointRestoreFallback" }],
    });
    // Without the revision it restored, it is not the server's record.
    const { restored_revision: _, ...bare } = fallback;
    expect(presentTurnEvent({ event: "system", data: bare })).toMatchObject({
      summary: [{ text: "checkpoint_restore_fallback" }],
    });
  });

  test("an approval wait left without its checkpoint says why", () => {
    for (const reason of APPROVAL_CHECKPOINT_FAILURE_VALUES) {
      expect(
        presentTurnEvent({
          event: "system",
          data: {
            type: "system",
            subtype: "approval_checkpoint_failed",
            request_id: "req_1",
            reason,
          },
        }),
      ).toEqual({
        label: { key: "session.event.kind.system" },
        summary: [{ key: `session.event.approvalCheckpointFailed.${reason}` }],
      });
    }
    // A reason this build does not know falls back to the subtype.
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "approval_checkpoint_failed",
          request_id: "req_1",
          reason: "something_new",
        },
      }),
    ).toMatchObject({ summary: [{ text: "approval_checkpoint_failed" }] });
  });

  test("background work an idle worker stopped is named by command, and nothing else of the event is shown", () => {
    expect(
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "background_tasks_stopped",
          commands: ["sleep", "npm run dev --token=abc", "node"],
          after_turn: true,
        },
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.backgroundTasksStopped",
          params: { commands: "sleep, node" },
        },
      ],
    });
  });

  // What a web that knows none of the wakeup notices does with them: the
  // stored row reads, and it shows as a system line named by its subtype.
  test.each([
    ["wakeup_set", { at: "2027-01-15T08:00:00.000Z" }],
    ["wakeup_dropped", { at: "2027-01-15T08:00:00.000Z", reason: "idle_exit" }],
    ["wakeup_fired", { at: "2027-01-15T08:00:00.000Z" }],
  ])(
    "a %s notice reads and shows by its name to a reader that does not know it",
    (subtype, fields) => {
      const data = { type: "system", subtype, ...fields, after_turn: true };
      const stored = readStoredEvent("system", data);

      expect(stored.readable).toBe(true);
      expect(presentTurnEvent(stored.payload)).toEqual({
        label: { key: "session.event.kind.system" },
        summary: [{ text: subtype }],
      });
    },
  );

  test("background work stopped to give the slot to a waiting person says so, still naming only the checked commands", () => {
    const stopped = (reason: unknown, stored: object = {}) =>
      presentTurnEvent({
        event: "system",
        data: {
          type: "system",
          subtype: "background_tasks_stopped",
          commands: ["npm", "npm run dev --token=[REDACTED]", "tsc"],
          reason,
          ...stored,
        },
      });
    // A worker of an older release gave that reason for a person's stop.
    expect(stopped("seat_handover", { stopped_by_person: true })).toEqual(
      stopped("turn_interrupted"),
    );
    expect(stopped("seat_handover")).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.backgroundTasksStopped.seatHandover",
          params: { commands: "npm, tsc" },
        },
      ],
    });
    expect(stopped("worker_change")?.summary).toEqual([
      {
        key: "session.event.backgroundTasksStopped.workerChange",
        params: { commands: "npm, tsc" },
      },
    ]);
    expect(stopped("turn_interrupted")?.summary).toEqual([
      {
        key: "session.event.backgroundTasksStopped.turnInterrupt",
        params: { commands: "npm, tsc" },
      },
    ]);
    expect(stopped("session_paused")?.summary).toEqual([
      {
        key: "session.event.backgroundTasksStopped.sessionPause",
        params: { commands: "npm, tsc" },
      },
    ]);
    // Whoever asked for the work may not any more: no reason is given.
    for (const unexplained of [
      stopped("asker_gone"),
      stopped("worker_change", { stop_unexplained: true }),
      stopped("session_paused", { stop_unexplained: true }),
    ]) {
      expect(unexplained?.summary).toEqual([
        {
          key: "session.event.backgroundTasksStopped.unexplained",
          params: { commands: "npm, tsc" },
        },
      ]);
    }
    // A reason it does not know is read as the idle grace's stop.
    expect(stopped("something_new")?.summary).toEqual([
      {
        key: "session.event.backgroundTasksStopped",
        params: { commands: "npm, tsc" },
      },
    ]);
  });

  test("an attached repository not fetched again at its commit names both", () => {
    const commit = "a".repeat(40);
    expect(
      presentTurnEvent({
        event: "system",
        data: repositoryRestoreFailedEventDataSchema.parse({
          type: "system",
          subtype: "repository_restore_failed",
          repository_id: "docs",
          commit,
        }),
      }),
    ).toEqual({
      label: { key: "session.event.kind.system" },
      summary: [
        {
          key: "session.event.repositoryRestoreFailed",
          params: { repository: "docs", commit: commit.slice(0, 12) },
        },
      ],
    });
  });
});

test("a repository's command events say which repository and what came of them", () => {
  const said = (subtype: string, outcome?: string) =>
    presentTurnEvent({
      event: "system",
      data: { type: "system", subtype, repository: "docs", outcome },
    }).summary;
  const params = { repository: "docs" };
  expect(said("repository_commands")).toEqual([
    { key: "session.event.commandsGiven", params },
  ]);
  for (const outcome of [
    "succeeded",
    "refused",
    "command_failed",
    "no_result",
  ] as const) {
    expect(said("repository_command_result", outcome)).toEqual([
      { key: `session.event.commandResult.${outcome}`, params },
    ]);
  }
  expect(
    presentTurnEvent({
      event: "system",
      data: {
        type: "system",
        subtype: "repository_command_result",
        repository: "docs",
        outcome: "refused",
        reason: "it deletes files",
      },
    }).summary,
  ).toEqual([
    {
      key: "session.event.commandResult.refused.reason",
      params: { repository: "docs", reason: "it deletes files" },
    },
  ]);
  // Another line about the repository is not read as a result.
  expect(said("repository_commands_stopped", "succeeded")).toEqual([
    { key: "session.event.commandsStopped", params },
  ]);
  // An outcome this build does not know gets no line of its own.
  expect(
    JSON.stringify(said("repository_command_result", "exploded")),
  ).not.toContain('"repository"');
});
