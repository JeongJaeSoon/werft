import { describe, expect, test } from "bun:test";
import {
  REQUEST_BODY_MAX_BYTES,
  type Routine,
  type RoutineDetail,
} from "@werft-ai/contracts";
import { type RoutineService, SessionServiceError } from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerRoutineRoutes } from "./routines.ts";

const createApiApp = recordRouteErrors("routes/agents/routines.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ROUTINE = crypto.randomUUID();
const BINDING = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };

const ROUTINE_VIEW: Routine = {
  id: ROUTINE,
  agent_id: AGENT,
  name: "daily report",
  instructions: "sum up yesterday's failures",
  schedule: { kind: "daily", time: "10:00" },
  time_zone: "Asia/Seoul",
  channel_id: "C1",
  thread_ts: null,
  run_token_max: null,
  kind: "task",
  sources: null,
  state: "on",
  paused_reason: null,
  next_run_at: "2026-12-15T01:00:00.000Z",
  consecutive_misses: 0,
  created_by_user_id: null,
  created_at: "2026-12-14T00:00:00.000Z",
  revision: 1,
};

const refused =
  (code: "FORBIDDEN" | "NOT_FOUND" | "REVISION_CONFLICT") => async () => {
    throw new SessionServiceError(code, "refused");
  };

const app = (service: Partial<RoutineService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerRoutineRoutes(router, service as RoutineService),
  });

const send = (
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => ({
  method,
  headers: { ...owner, "Content-Type": "application/json", ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const createBody = (overrides: Record<string, unknown> = {}) => ({
  name: "daily report",
  instructions: "sum up yesterday's failures",
  schedule: { kind: "daily", time: "10:00" },
  time_zone: "Asia/Seoul",
  binding_id: BINDING,
  ...overrides,
});

const editBody = () => ({
  name: "weekly report",
  instructions: "sum up the week",
  schedule: { kind: "daily", time: "11:00" },
  time_zone: "UTC",
  revision: 2,
});

const errorOf = async (response: Response) =>
  [
    response.status,
    ((await response.json()) as { error: { code: string } }).error.code,
  ] as const;

describe("POST /v1/agents/{id}/routines", () => {
  const path = `/v1/agents/${AGENT}/routines`;

  test("hands the service the agent, the key and the body; made is 201, replayed 200", async () => {
    const seen: [string, string, unknown][] = [];
    const made = (created: boolean) =>
      app({
        create: async (_caller, agentId, input) => {
          seen.push([agentId, input.idempotencyKey, input.body]);
          return {
            created,
            response: { routine: ROUTINE_VIEW, receipt_id: RECEIPT },
          };
        },
      });
    const key = { "Idempotency-Key": "make-1" };
    const first = await made(true).request(
      path,
      send("POST", createBody(), key),
    );
    const again = await made(false).request(
      path,
      send("POST", createBody(), key),
    );
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(await again.json()).toEqual({
      routine: ROUTINE_VIEW,
      receipt_id: RECEIPT,
    });
    expect(seen[0]).toEqual([
      AGENT,
      "make-1",
      {
        ...createBody(),
        thread_ts: null,
        run_token_max: null,
        kind: "task",
        sources: null,
      },
    ]);
  });

  test("a look-around body reaches the service with its places; before it, a place of no known kind, with a field of another kind or none of its own, an empty list or blank instructions is 400, and instructions past 32 KiB 413, as for a task routine", async () => {
    const asked: unknown[] = [];
    const routes = app({
      create: async (_caller, _agentId, input) => {
        asked.push([input.body.kind, input.body.sources]);
        return {
          created: true,
          response: { routine: ROUTINE_VIEW, receipt_id: RECEIPT },
        };
      },
    });
    const server = crypto.randomUUID();
    const watching = (sources: unknown, more: Record<string, unknown> = {}) =>
      createBody({ kind: "look_around", sources, ...more });
    const statuses: number[] = [];
    for (const body of [
      watching([
        { kind: "code", repository_id: "repo-a" },
        { kind: "connector", server_id: server },
        { kind: "past_tasks" },
      ]),
      watching([{ kind: "slack_channel" }]),
      watching([{ kind: "code", server_id: server }]),
      watching([{ kind: "code", repository_id: "repo-a", server_id: server }]),
      watching([
        { kind: "connector", server_id: server, repository_id: "repo-a" },
      ]),
      watching([{ kind: "issues" }]),
      watching([{ kind: "connector", server_id: "tracker" }]),
      watching([{ kind: "past_tasks", repository_id: "repo-a" }]),
      watching([{ kind: "ci", repository_id: "" }]),
      watching([]),
      createBody({ kind: "watch" }),
      watching([{ kind: "past_tasks" }], { instructions: " \n\t" }),
      watching([{ kind: "past_tasks" }], {
        instructions: "x".repeat(32 * 1024 + 1),
      }),
      watching([{ kind: "past_tasks" }], {
        instructions: "x".repeat(32 * 1024),
      }),
    ]) {
      const response = await routes.request(
        path,
        send("POST", body, { "Idempotency-Key": crypto.randomUUID() }),
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([
      201, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 400, 413, 201,
    ]);
    expect(asked).toEqual([
      [
        "look_around",
        [
          { kind: "code", repository_id: "repo-a" },
          { kind: "connector", server_id: server },
          { kind: "past_tasks" },
        ],
      ],
      ["look_around", [{ kind: "past_tasks" }]],
    ]);
  });

  test("a run token maximum not a whole number above zero, or a thread not a Slack time, is 400 before the service", async () => {
    const asked: unknown[] = [];
    const routes = app({
      create: async (_caller, _agentId, input) => {
        asked.push(input.body.run_token_max);
        return {
          created: true,
          response: { routine: ROUTINE_VIEW, receipt_id: RECEIPT },
        };
      },
    });
    const statuses: number[] = [];
    for (const overrides of [
      { run_token_max: 0 },
      { run_token_max: -1 },
      { run_token_max: 1.5 },
      { run_token_max: "100" },
      { thread_ts: "yesterday" },
      { thread_ts: "1700000000" },
      { schedule: { kind: "daily", time: "25:00" } },
      { run_token_max: null },
      { run_token_max: 5000, thread_ts: "1700000000.000100" },
    ]) {
      const response = await routes.request(
        path,
        send("POST", createBody(overrides), {
          "Idempotency-Key": crypto.randomUUID(),
        }),
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 400, 201, 201]);
    expect(asked).toEqual([null, 5000]);
  });

  test("no Idempotency-Key is 400; the service's refusals keep their status and code", async () => {
    const noKey = await app({}).request(path, send("POST", createBody()));
    const seen = [await errorOf(noKey)];
    for (const error of [
      new SessionServiceError("FORBIDDEN", "refused"),
      new SessionServiceError("NOT_FOUND", "refused"),
      new SessionServiceError("IDEMPOTENCY_CONFLICT", "refused"),
    ]) {
      const response = await app({
        create: async () => {
          throw error;
        },
      }).request(path, send("POST", createBody(), { "Idempotency-Key": "k" }));
      seen.push(await errorOf(response));
    }
    expect(seen).toEqual([
      [400, "BAD_REQUEST"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [409, "IDEMPOTENCY_CONFLICT"],
    ]);
  });
});

describe("the other routine routes", () => {
  test("list and preview hand the service the agent; refusals keep their status", async () => {
    const counts = { on_count: 3, runs_within_day: 7 };
    const previewed: unknown[] = [];
    const routes = app({
      list: async (_caller, agentId) => ({
        ...counts,
        items: agentId === AGENT ? [ROUTINE_VIEW] : [],
      }),
      preview: async (_caller, agentId, body) => {
        previewed.push([agentId, body.binding_id]);
        return counts;
      },
    });
    const listed = await routes.request(
      `/v1/agents/${AGENT}/routines`,
      send("GET"),
    );
    const preview = await routes.request(
      `/v1/agents/${AGENT}/routines/preview`,
      send("POST", {
        schedule: { kind: "daily", time: "10:00" },
        time_zone: "Asia/Seoul",
        binding_id: BINDING,
      }),
    );
    expect([listed.status, preview.status]).toEqual([200, 200]);
    expect([await listed.json(), await preview.json()]).toEqual([
      { ...counts, items: [ROUTINE_VIEW] },
      counts,
    ]);
    expect(previewed).toEqual([[AGENT, BINDING]]);

    const refusedList = await app({ list: refused("FORBIDDEN") }).request(
      `/v1/agents/${AGENT}/routines`,
      send("GET"),
    );
    expect(await errorOf(refusedList)).toEqual([403, "FORBIDDEN"]);
  });

  test("a routine's detail passes its page; a routine id not a uuid is 404", async () => {
    const pages: unknown[] = [];
    const detail: RoutineDetail = {
      routine: ROUTINE_VIEW,
      runs: [],
      next_cursor: null,
    };
    const routes = app({
      get: async (_caller, routineId, query) => {
        pages.push([routineId, query.limit]);
        return detail;
      },
    });
    const read = await routes.request(
      `/v1/routines/${ROUTINE}?limit=5`,
      send("GET"),
    );
    const badId = await routes.request("/v1/routines/not-a-uuid", send("GET"));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(detail);
    expect(await errorOf(badId)).toEqual([404, "NOT_FOUND"]);
    expect(pages).toEqual([[ROUTINE, 5]]);
  });

  test("a routine's detail answers a skipped run of every reason; a reason this release does not know fails the response", async () => {
    const run = (reason: string) => ({
      id: crypto.randomUUID(),
      scheduled_at: "2026-12-15T01:00:00.000Z",
      state: "skipped",
      reason,
      missed_count: reason === "server_down" ? 2 : 0,
      session_id: null,
      tokens_used: null,
      ended_at: "2026-12-15T01:00:01.000Z",
      github_write_blocked_at: null,
    });
    const detailOf = (reasons: string[]) =>
      app({
        get: async () =>
          ({
            routine: ROUTINE_VIEW,
            runs: reasons.map(run),
            next_cursor: null,
          }) as RoutineDetail,
      }).request(`/v1/routines/${ROUTINE}`, send("GET"));
    const reasons = [
      "previous_run_open",
      "server_down",
      "failed",
      "agent_stopped",
      "no_agent_manager",
      "place_unreachable",
      "thread_work_stopped",
      "budget_refused",
      "membership_unconfirmed",
      "sharing_unconfirmed",
      "unchanged",
      "source_unreadable",
      "awaited_input",
      "source_deleted",
    ];
    const read = await detailOf(reasons);
    expect(read.status).toBe(200);
    expect(
      ((await read.json()) as RoutineDetail).runs.map((r) => r.reason),
    ).toEqual(reasons as never);
    expect((await detailOf(["a_later_reason"])).status).toBe(500);
  });

  test("pause, resume and delete answer the service's result, and its refusals keep their status", async () => {
    const moved = { routine: ROUTINE_VIEW, receipt_id: null };
    const routes = app({
      pause: async () => moved,
      resume: async () => moved,
      remove: async () => ({ receipt_id: RECEIPT }),
    });
    const answers = [
      await routes.request(`/v1/routines/${ROUTINE}/pause`, send("POST")),
      await routes.request(`/v1/routines/${ROUTINE}/resume`, send("POST")),
      await routes.request(`/v1/routines/${ROUTINE}`, send("DELETE")),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await Promise.all(answers.map((r) => r.json()))).toEqual([
      moved,
      moved,
      { receipt_id: RECEIPT },
    ]);

    const refusals = app({
      pause: refused("FORBIDDEN"),
      resume: refused("FORBIDDEN"),
      remove: refused("NOT_FOUND"),
    });
    expect([
      await errorOf(
        await refusals.request(`/v1/routines/${ROUTINE}/pause`, send("POST")),
      ),
      await errorOf(
        await refusals.request(`/v1/routines/${ROUTINE}/resume`, send("POST")),
      ),
      await errorOf(
        await refusals.request(`/v1/routines/${ROUTINE}`, send("DELETE")),
      ),
    ]).toEqual([
      [403, "FORBIDDEN"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
    ]);
    // The agent's managing team changed as it was turned on.
    expect(
      await errorOf(
        await app({ resume: refused("REVISION_CONFLICT") }).request(
          `/v1/routines/${ROUTINE}/resume`,
          send("POST"),
        ),
      ),
    ).toEqual([409, "REVISION_CONFLICT"]);
  });

  test("saving the instructions passes them as they were sent, and answers whether it still waits", async () => {
    const saves: unknown[] = [];
    const saved = {
      routine: { ...ROUTINE_VIEW, held_reason: null },
      receipt_id: RECEIPT,
    };
    const routes = app({
      saveInstructions: async (_caller, routineId, body) => {
        saves.push([routineId, body]);
        return saved;
      },
    });
    const path = `/v1/routines/${ROUTINE}/instructions`;
    const body = { instructions: "  sum up\nthe week " };
    const response = await routes.request(path, send("PUT", body));
    expect([response.status, await response.json()]).toEqual([200, saved]);
    for (const wrong of [{}, { instructions: "" }, { ...body, name: "x" }]) {
      expect((await routes.request(path, send("PUT", wrong))).status).toBe(400);
    }
    expect(saves).toEqual([[ROUTINE, body]]);
  });

  test("an edit is whole and names the revision it was read at; a run now takes no body", async () => {
    const edits: unknown[] = [];
    const saved = { routine: ROUTINE_VIEW, receipt_id: RECEIPT };
    const opened = { run_id: crypto.randomUUID(), receipt_id: RECEIPT };
    const routes = app({
      edit: async (_caller, routineId, body) => {
        edits.push([routineId, body]);
        return saved;
      },
      runNow: async () => opened,
    });
    const path = `/v1/routines/${ROUTINE}`;
    const response = await routes.request(path, send("PUT", editBody()));
    expect([response.status, await response.json()]).toEqual([200, saved]);
    for (const left of Object.keys(editBody())) {
      const { [left as "name"]: _, ...rest } = editBody();
      expect((await routes.request(path, send("PUT", rest))).status).toBe(400);
    }
    for (const kept of [{ binding_id: BINDING }, { run_token_max: 5 }]) {
      expect(
        (await routes.request(path, send("PUT", { ...editBody(), ...kept })))
          .status,
      ).toBe(400);
    }
    expect(edits).toEqual([[ROUTINE, editBody()]]);
    const run = await routes.request(`${path}/run`, send("POST"));
    expect([run.status, await run.json()]).toEqual([201, opened]);
  });

  test("a save over another's, a run that may not open and one of an ended routine keep their status, code and reason", async () => {
    const answer = async (
      method: keyof RoutineService,
      path: string,
      body: unknown,
      code: ConstructorParameters<typeof SessionServiceError>[0],
      reason: string,
    ) => {
      const response = await app({
        [method]: async () => {
          throw new SessionServiceError(code, "refused", undefined, {
            reason_code: reason,
          });
        },
      }).request(
        `/v1/routines/${ROUTINE}${path}`,
        send(method === "runNow" ? "POST" : "PUT", body),
      );
      const { error } = (await response.json()) as {
        error: { code: string; details: { reason_code: string } };
      };
      return [response.status, error.code, error.details.reason_code];
    };
    const words = { instructions: "x", revision: 1 };
    expect([
      await answer(
        "edit",
        "",
        editBody(),
        "REVISION_CONFLICT",
        "routine_changed",
      ),
      await answer(
        "saveInstructions",
        "/instructions",
        words,
        "REVISION_CONFLICT",
        "routine_changed",
      ),
      await answer(
        "runNow",
        "/run",
        undefined,
        "AGENT_NOT_RUNNABLE",
        "budget_zero",
      ),
      await answer("runNow", "/run", undefined, "BAD_REQUEST", "no_run_left"),
    ]).toEqual([
      [409, "REVISION_CONFLICT", "routine_changed"],
      [409, "REVISION_CONFLICT", "routine_changed"],
      [409, "AGENT_NOT_RUNNABLE", "budget_zero"],
      [400, "BAD_REQUEST", "no_run_left"],
    ]);
  });

  test("turning on a one-time routine whose time is past is 400 with its reason code", async () => {
    const response = await app({
      resume: async () => {
        throw new SessionServiceError("BAD_REQUEST", "past", undefined, {
          reason_code: "no_run_left",
        });
      },
    }).request(`/v1/routines/${ROUTINE}/resume`, send("POST"));
    const body = (await response.json()) as {
      error: { code: string; details?: { reason_code?: string } };
    };
    expect([response.status, body.error.code, body.error.details]).toEqual([
      400,
      "BAD_REQUEST",
      { reason_code: "no_run_left" },
    ]);
  });

  test("a private channel's refusal is 403 with its reason code, a Slack that cannot say 503, with its reason code when it is who shares the channel", async () => {
    const answer = async (error: SessionServiceError) => {
      const response = await app({
        create: async () => {
          throw error;
        },
      }).request(
        `/v1/agents/${AGENT}/routines`,
        send("POST", createBody(), { "Idempotency-Key": "make-1" }),
      );
      const body = (await response.json()) as {
        error: { code: string; details?: unknown };
      };
      return [response.status, body.error.code, body.error.details];
    };
    expect([
      await answer(
        new SessionServiceError("FORBIDDEN", "not in it", undefined, {
          reason_code: "not_channel_member",
        }),
      ),
      await answer(
        new SessionServiceError("BACKEND_UNAVAILABLE", "no answer", {
          afterSeconds: 1,
        }),
      ),
      await answer(
        new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "sharing not told",
          { afterSeconds: 1 },
          { reason_code: "sharing_unconfirmed" },
        ),
      ),
    ]).toEqual([
      [403, "FORBIDDEN", { reason_code: "not_channel_member" }],
      [503, "BACKEND_UNAVAILABLE", null],
      [503, "BACKEND_UNAVAILABLE", { reason_code: "sharing_unconfirmed" }],
    ]);
  });

  test("turning on again from outside a private channel is 403 with its reason code, also for a manager", async () => {
    const response = await app({
      resume: async () => {
        throw new SessionServiceError("FORBIDDEN", "not in it", undefined, {
          reason_code: "not_channel_member",
        });
      },
    }).request(`/v1/routines/${ROUTINE}/resume`, send("POST"));
    const body = (await response.json()) as {
      error: { code: string; details?: unknown };
    };
    expect([response.status, body.error.code, body.error.details]).toEqual([
      403,
      "FORBIDDEN",
      { reason_code: "not_channel_member" },
    ]);
  });

  test("every route keeps a refusal and a routine not found as 403 and 404", async () => {
    const preview = {
      schedule: { kind: "daily", time: "10:00" },
      time_zone: "Asia/Seoul",
      binding_id: BINDING,
    };
    const calls: [keyof RoutineService, string, string, unknown?][] = [
      ["list", "GET", `/v1/agents/${AGENT}/routines`],
      ["preview", "POST", `/v1/agents/${AGENT}/routines/preview`, preview],
      ["create", "POST", `/v1/agents/${AGENT}/routines`, createBody()],
      ["get", "GET", `/v1/routines/${ROUTINE}`],
      ["pause", "POST", `/v1/routines/${ROUTINE}/pause`],
      ["resume", "POST", `/v1/routines/${ROUTINE}/resume`],
      [
        "setChannels",
        "PUT",
        `/v1/routines/${ROUTINE}/channels`,
        { channel_ids: ["C0WATCHED"] },
      ],
      [
        "saveInstructions",
        "PUT",
        `/v1/routines/${ROUTINE}/instructions`,
        { instructions: "sum up" },
      ],
      ["edit", "PUT", `/v1/routines/${ROUTINE}`, editBody()],
      ["runNow", "POST", `/v1/routines/${ROUTINE}/run`],
      ["remove", "DELETE", `/v1/routines/${ROUTINE}`],
    ];
    const seen: string[] = [];
    for (const [name, method, path, body] of calls) {
      for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
        const response = await app({ [name]: refused(code) }).request(
          path,
          send(method, body, { "Idempotency-Key": crypto.randomUUID() }),
        );
        const [status] = await errorOf(response);
        seen.push(`${name} ${status}`);
      }
    }
    expect(seen).toEqual(
      calls.flatMap(([name]) => [`${name} 403`, `${name} 404`]),
    );
  });

  test("a change of the channels the service refuses as made on another list is 409 with its reason", async () => {
    const change = { add_channel_ids: ["C0WATCHED"], remove_channel_ids: [] };
    const asked: unknown[] = [];
    const response = await app({
      setChannels: async (_caller, _id, body) => {
        asked.push(body);
        throw new SessionServiceError("REVISION_CONFLICT", "read", undefined, {
          reason_code: "list_changed",
        });
      },
    }).request(`/v1/routines/${ROUTINE}/channels`, send("PUT", change));
    expect(asked).toEqual([change]);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: "REVISION_CONFLICT",
        details: { reason_code: "list_changed" },
      },
    });
  });

  test("a body that is not a preview or a choice of channels, a page size out of range, or a body too large is refused before the service", async () => {
    const routes = app({});
    const pad = "x".repeat(REQUEST_BODY_MAX_BYTES);
    const statuses = [
      await routes.request(
        `/v1/agents/${AGENT}/routines/preview`,
        send("POST", { time_zone: "Asia/Seoul", binding_id: BINDING }),
      ),
      await routes.request(`/v1/routines/${ROUTINE}?limit=0`, send("GET")),
      await routes.request(
        `/v1/agents/${AGENT}/routines/preview`,
        send("POST", { pad }),
      ),
      await routes.request(
        `/v1/agents/${AGENT}/routines`,
        send("POST", createBody({ instructions: pad }), {
          "Idempotency-Key": crypto.randomUUID(),
        }),
      ),
      await routes.request(`/v1/routines/${ROUTINE}/channels`, send("PUT", {})),
      await routes.request(
        `/v1/routines/${ROUTINE}/channels`,
        send("PUT", { pad }),
      ),
      await routes.request(
        `/v1/routines/${ROUTINE}/instructions`,
        send("PUT", { instructions: pad }),
      ),
      await routes.request(
        `/v1/routines/${ROUTINE}`,
        send("PUT", { ...editBody(), instructions: pad }),
      ),
    ].map((r) => r.status);
    expect(statuses).toEqual([400, 400, 413, 413, 400, 413, 413, 413]);
  });
});
