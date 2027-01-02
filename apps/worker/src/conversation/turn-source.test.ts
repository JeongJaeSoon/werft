import { describe, expect, test } from "bun:test";
import {
  type ConversationRuntimeTurn,
  conversationRuntimeIdSchema,
  conversationRuntimeTurnSchema,
} from "@werft-ai/contracts";
import {
  agentError,
  READS_ERROR_TYPE_HEADER,
} from "@werft-ai/contracts/agent-error";
import { isRetryable } from "@werft-ai/runtime-core";
import { type FetchLike, HttpConversationTurnSource } from "./turn-source.ts";

const BEARER = crypto.randomUUID();
const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());

const turn: ConversationRuntimeTurn = conversationRuntimeTurnSchema.parse({
  turn_id: crypto.randomUUID(),
  lease_id: crypto.randomUUID(),
  lease_expires_at: "2026-11-24T00:02:30.000Z",
  scope: {
    workspace_id: crypto.randomUUID(),
    agent_id: crypto.randomUUID(),
    conversation_id: crypto.randomUUID(),
    topic_id: crypto.randomUUID(),
  },
  model: "claude-haiku-5",
  provider: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
  },
  call: { max_tokens: 1_024 },
  input: { id: crypto.randomUUID(), text: "hello" },
  fresh_input: { id: crypto.randomUUID(), text: "hello" },
});

function source(answer: (path: string, body: unknown) => Response) {
  const calls: Array<{
    url: string;
    authorization: string | null;
    body: unknown;
  }> = [];
  const sent: Headers[] = [];
  const fetch: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init.body));
    sent.push(new Headers(init.headers));
    calls.push({
      url,
      authorization: new Headers(init.headers).get("authorization"),
      body,
    });
    return answer(new URL(url).pathname, body);
  };
  return {
    calls,
    sent,
    source: new HttpConversationTurnSource({
      baseUrl: "http://api:3000/",
      token: BEARER,
      runtimeId,
      waitMs: 20_000,
      requestTimeoutMs: 30_000,
      turnsAtOnce: 30,
      fetch,
    }),
  };
}

const live = new AbortController().signal;
const WAIT = {
  action: "wait",
  for: "pr_checks",
  pull_request_number: 12,
  note: "say how the checks went",
} as const;
const problem = (status: number, code: string, retryable = false) =>
  Response.json(
    {
      error: {
        code,
        message: "said by the server",
        retryable,
        request_id: "req-1",
        details: null,
      },
    },
    { status },
  );

/** What a call's failure was, or null when it did not fail. */
async function failureOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call;
    return null;
  } catch (error) {
    return error;
  }
}

describe("HttpConversationTurnSource", () => {
  test("polls the next-turn route with its bearer and id, and returns the turn or none", async () => {
    let next: ConversationRuntimeTurn | null = turn;
    const { source: s, calls } = source(() => Response.json({ turn: next }));

    expect(await s.next(live)).toEqual(turn);
    next = null;
    expect(await s.next(live)).toBeNull();

    expect(calls[0]).toEqual({
      url: "http://api:3000/internal/conversation-runtime/next-turn",
      authorization: `Bearer ${BEARER}`,
      body: {
        runtime_id: runtimeId,
        wait_ms: 20_000,
        turns_at_once: 30,
        // By name, so the control host hands this runtime no tool it cannot
        // parse, and an older one, which names none, only the first four.
        known_decision_tools: [
          "reply",
          "route_to_task",
          "spawn_task",
          "no_reply",
          "propose_task",
          "propose_routine",
          "introduce",
          "report_channel",
        ],
        // By name too: a retry's earlier reads, and the repository read
        // tools of the agent's own turn, go only to a runtime that says it
        // takes them.
        takes: [
          "reads_first",
          "repository_read_tools",
          "follow_up_tools",
          "wait_tools",
          "scheduled_work_tools",
          "handoff_tools",
          "channel_read_tools",
          "tasks_read_files",
          "draft_unclear_tasks",
          "reply_calls_asker",
          "tasks_keep_times",
          "answer_expected",
          "instructions_notice",
          "instructions_bytes",
          "beats_at_once",
          "memory_folders",
          "telemetry",
          "engine_telemetry",
        ],
      },
    });
  });

  test("a refused or malformed poll throws, without the bearer or the answer's text", async () => {
    for (const answer of [
      () => problem(403, "FORBIDDEN"),
      () => new Response("upstream said no", { status: 502 }),
      () => Response.json({ turn: { turn_id: "not-a-turn" } }),
    ]) {
      const { source: s } = source(answer);
      let message = "";
      try {
        await s.next(live);
      } catch (error) {
        message = String(error);
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(BEARER);
      expect(message).not.toContain("said by the server");
      expect(message).not.toContain("upstream said no");
    }
  });

  test("reports a turn under its lease; a repeat the server already has is still recorded", async () => {
    const { source: s, calls } = source((_path, _body) =>
      Response.json({ recorded: false }),
    );
    const result = { outcome: "completed", text: "answer" } as const;

    expect(await s.report(turn, result)).toBe("recorded");

    expect(calls[0]).toEqual({
      url: "http://api:3000/internal/conversation-runtime/turn-result",
      authorization: `Bearer ${BEARER}`,
      body: {
        runtime_id: runtimeId,
        turn_id: turn.turn_id,
        lease_id: turn.lease_id,
        result,
      },
    });
  });

  test("the server's verdict on a report is final; an outage is thrown to be retried", async () => {
    const failed = { outcome: "failed", reason: "engine_failed" } as const;
    for (const [status, code] of [
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [409, "REQUEST_EXPIRED"],
      [409, "IDEMPOTENCY_CONFLICT"],
    ] as const) {
      const { source: s } = source(() => problem(status, code));
      expect(await s.report(turn, failed)).toBe("refused");
    }
    for (const status of [500, 502, 503]) {
      const { source: s } = source(() =>
        problem(status, "BACKEND_UNAVAILABLE", true),
      );
      await expect(s.report(turn, failed)).rejects.toThrow(String(status));
    }
  });

  test("a read tool call names the turn, its lease and the tool alone; the server's verdict on the turn is turn_not_held", async () => {
    const { calls, source: s } = source(() =>
      Response.json({ outcome: "read", text: "{}" }),
    );
    expect(await s.readTool(turn, { tool: "read_turns" }, live)).toEqual({
      outcome: "read",
      text: "{}",
    });
    expect(calls).toEqual([
      {
        url: "http://api:3000/internal/conversation-runtime/read-tool",
        authorization: expect.stringMatching(/^Bearer /),
        body: {
          runtime_id: runtimeId,
          turn_id: turn.turn_id,
          lease_id: turn.lease_id,
          tool: "read_turns",
        },
      },
    ]);
    for (const [status, code] of [
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [409, "REQUEST_EXPIRED"],
    ] as const) {
      const { source: refused } = source(() => problem(status, code));
      expect(
        await refused.readTool(turn, { tool: "read_thread" }, live),
      ).toEqual({
        outcome: "turn_not_held",
      });
    }
    const { source: down } = source(() =>
      problem(503, "BACKEND_UNAVAILABLE", true),
    );
    await expect(
      down.readTool(turn, { tool: "read_thread" }, live),
    ).rejects.toThrow("503");
    // An answer off the schema is not handed to the model.
    const { source: odd } = source(() =>
      Response.json({ outcome: "read", text: "x".repeat(20_000) }),
    );
    await expect(
      odd.readTool(turn, { tool: "read_thread" }, live),
    ).rejects.toThrow();
  });

  test("a repository read names the tool and carries its arguments, and its refusal is read as the control host gave it", async () => {
    let answer = (): Response =>
      Response.json({ outcome: "read", text: '{"read":"repository_file"}' });
    const { calls, source: s } = source(() => answer());
    const args = { repository: "billing", path: "src/retry.ts", from_line: 40 };
    expect(
      await s.readTool(turn, { tool: "read_repository_file", args }, live),
    ).toEqual({ outcome: "read", text: '{"read":"repository_file"}' });
    expect(calls.map((call) => call.body)).toEqual([
      {
        runtime_id: runtimeId,
        turn_id: turn.turn_id,
        lease_id: turn.lease_id,
        tool: "read_repository_file",
        args,
      },
    ]);
    answer = () =>
      Response.json({ outcome: "refused", reason: "private_repository" });
    expect(
      await s.readTool(turn, { tool: "read_repository_file", args }, live),
    ).toEqual({ outcome: "refused", reason: "private_repository" });
  });

  test("a wait tool call names the turn, its lease and its arguments, and its answer is read as the control host gave it", async () => {
    const answered = { outcome: "refused", reason: "dm_not_supported" };
    const { calls, source: s } = source(() => Response.json(answered));
    expect<unknown>(await s.waitTool(turn, WAIT, live)).toEqual(answered);
    expect(calls).toEqual([
      {
        url: "http://api:3000/internal/conversation-runtime/wait-tool",
        authorization: expect.stringMatching(/^Bearer /),
        body: {
          runtime_id: runtimeId,
          turn_id: turn.turn_id,
          lease_id: turn.lease_id,
          args: WAIT,
          local_until: true,
        },
      },
    ]);
  });

  test("a scheduled work tool call names the turn, its lease and its arguments, and its answer is read as the control host gave it", async () => {
    const answered = { outcome: "refused", reason: "a_later_reason" };
    const args = { action: "stop", id: crypto.randomUUID() } as const;
    const { calls, source: s } = source(() => Response.json(answered));
    expect<unknown>(await s.scheduledWorkTool(turn, args, live)).toEqual(
      answered,
    );
    expect(calls).toMatchObject([
      {
        url: "http://api:3000/internal/conversation-runtime/scheduled-work-tool",
        body: {
          runtime_id: runtimeId,
          turn_id: turn.turn_id,
          lease_id: turn.lease_id,
          args,
        },
      },
    ]);
  });

  test("a beat names the runtime and each lease alone and returns the turns lost; any refusal is thrown, never read as lost", async () => {
    const other = conversationRuntimeTurnSchema.parse({
      ...turn,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
    });
    const { calls, source: s } = source(() =>
      Response.json({ lost: [other.turn_id] }),
    );
    expect(await s.beat([turn, other], live)).toEqual([other.turn_id]);
    expect(calls).toEqual([
      {
        url: "http://api:3000/internal/conversation-runtime/heartbeat",
        authorization: expect.stringMatching(/^Bearer /),
        body: {
          runtime_id: runtimeId,
          leases: [
            { turn_id: turn.turn_id, lease_id: turn.lease_id },
            { turn_id: other.turn_id, lease_id: other.lease_id },
          ],
        },
      },
    ]);
    // An older control host has no such route; that is a missed beat.
    for (const status of [400, 403, 404, 503]) {
      const { source: refused } = source(() => problem(status, "X"));
      await expect(refused.beat([turn], live)).rejects.toThrow(String(status));
    }
    const { source: odd } = source(() => Response.json({ lost: "all" }));
    await expect(odd.beat([turn], live)).rejects.toThrow();
    const { source: bare } = source(() => Response.json({}));
    await expect(bare.beat([turn], live)).rejects.toThrow();
  });

  test("a beat answer with a field this runtime does not know is read for its lost turns alone", async () => {
    const { source: newer } = source(() =>
      Response.json({ lost: [turn.turn_id], next_beat_ms: 2_000 }),
    );
    expect(await newer.beat([turn], live)).toEqual([turn.turn_id]);
  });
});

// The table the session worker's gateway client reads an answer by: the
// server's own `retryable` when it sent one, else only 429 and 5xx.
describe("what the runtime asks the control host again", () => {
  const bodyless = (status: number) => () => new Response("", { status });

  test("an answer with no error body is asked again only at 429 and 5xx", async () => {
    const table = [
      [400, false],
      [401, false],
      [403, false],
      [404, false],
      [408, false],
      [409, false],
      [422, false],
      [429, true],
      [500, true],
      [502, true],
      [503, true],
      [504, true],
    ] as const;
    for (const [status, again] of table) {
      const { source: s } = source(bodyless(status));
      expect([status, isRetryable(await failureOf(s.next(live)))]).toEqual([
        status,
        again,
      ]);
    }
  });

  test("the server's own retryable wins over the status, and a lost ownership is never asked again", async () => {
    const table = [
      [400, "BAD_REQUEST", true, true],
      [503, "BACKEND_UNAVAILABLE", false, false],
      [401, "UNAUTHORIZED", true, false],
      [403, "FORBIDDEN", true, false],
      [409, "LEASE_EXPIRED", true, false],
    ] as const;
    for (const [status, code, said, again] of table) {
      const { source: s } = source(() => problem(status, code, said));
      expect([code, isRetryable(await failureOf(s.next(live)))]).toEqual([
        code,
        again,
      ]);
    }
  });

  test("a socket that never answered is asked again", async () => {
    const { source: s } = source(() => {
      throw new TypeError("connection reset");
    });
    expect(isRetryable(await failureOf(s.next(live)))).toBe(true);
    expect(
      isRetryable(
        await failureOf(
          s.report(turn, { outcome: "failed", reason: "engine_failed" }),
        ),
      ),
    ).toBe(true);
  });

  test("an error of a code and fields this runtime does not know keeps its code", async () => {
    const { source: s } = source(() =>
      Response.json(
        {
          error: {
            code: "storage_unavailable",
            message: "Werft's own storage did not answer.",
            next: "retry_later",
            retry_after: 5,
          },
        },
        { status: 503 },
      ),
    );
    const error = await failureOf(s.next(live));
    expect(error).toMatchObject({ status: 503, code: "storage_unavailable" });
    expect(isRetryable(error)).toBe(true);
  });

  test("a tool's call says that this runtime reads an error's `type`, and keeps it", async () => {
    const answered = {
      outcome: "refused",
      reason: "not_found",
      error: agentError("THREAD_NOT_READ"),
    } as const;
    const { source: s, sent } = source(() => Response.json(answered));
    expect(await s.readTool(turn, { tool: "read_turns" }, live)).toEqual(
      answered,
    );
    expect(answered.error.type).toBeString();
    expect(sent[0]?.get(READS_ERROR_TYPE_HEADER)).toBe("1");
  });

  test("a tool's refusal for a reason this runtime does not know is still that refusal", async () => {
    const { source: s } = source(() =>
      Response.json({
        outcome: "refused",
        reason: "budget_used_up",
        error: { code: "budget_used_up", next: "ask_person" },
      }),
    );
    const refused = { outcome: "refused", reason: "budget_used_up" } as const;
    expect(await s.readTool(turn, { tool: "read_turns" }, live)).toEqual(
      refused,
    );
    expect(
      await s.decisionTool(turn, { tool: "no_reply", reason: "quiet" }, live),
    ).toEqual(refused);
    expect(await s.waitTool(turn, WAIT, live)).toEqual(refused);
  });

  test("a tool's answer that is neither its own nor a refusal is still an error", async () => {
    const { source: s } = source(() => Response.json({ outcome: "later" }));
    expect(
      await failureOf(s.readTool(turn, { tool: "read_turns" }, live)),
    ).toBeInstanceOf(Error);
  });

  test("a report and every tool's call read an answer by the same table", async () => {
    const failed = { outcome: "failed", reason: "engine_failed" } as const;
    const calls = {
      report: (s: ReturnType<typeof source>["source"]) =>
        s.report(turn, failed),
      readTool: (s: ReturnType<typeof source>["source"]) =>
        s.readTool(turn, { tool: "read_turns" }, live),
      decisionTool: (s: ReturnType<typeof source>["source"]) =>
        s.decisionTool(turn, { tool: "no_reply", reason: "not for me" }, live),
      waitTool: (s: ReturnType<typeof source>["source"]) =>
        s.waitTool(turn, WAIT, live),
      scheduledWorkTool: (s: ReturnType<typeof source>["source"]) =>
        s.scheduledWorkTool(turn, { action: "list" }, live),
    };
    for (const [name, call] of Object.entries(calls)) {
      for (const [status, again] of [
        [400, false],
        [401, false],
        [429, true],
        [503, true],
      ] as const) {
        const { source: s } = source(bodyless(status));
        expect([name, status, isRetryable(await failureOf(call(s)))]).toEqual([
          name,
          status,
          again,
        ]);
      }
    }
  });
});
