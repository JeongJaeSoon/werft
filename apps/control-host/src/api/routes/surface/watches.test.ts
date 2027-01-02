import { describe, expect, test } from "bun:test";
import {
  type AgentId,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type SessionId,
  type WaitId,
} from "@werft-ai/contracts";
import {
  cancelWaitResponseSchema,
  type ListSessionRestartsResponse,
  listSessionRestartsResponseSchema,
  listWatchesResponseSchema,
  turnOnWaitResponseSchema,
  type WaitItem,
} from "@werft-ai/contracts/watches-api";
import {
  type AccountNoticeService,
  InvalidCursorError,
  type SessionRestartService,
  SessionServiceError,
  type WatchService,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import type { HiddenAgentRefs } from "../../agent-refs.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerWatchRoutes } from "./watches.ts";

const createApiApp = recordRouteErrors("routes/surface/watches.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const WAIT = crypto.randomUUID() as WaitId;
const { cookieFor, identity } = fakeWebSessions(WORKSPACE);

const ITEM: WaitItem = {
  id: WAIT,
  agent_id: AGENT as AgentId,
  session_id: crypto.randomUUID() as SessionId,
  state: "waiting",
  held_reason: null,
  connection_refused: false,
  end_reason: null,
  target: {
    kind: "pr_checks",
    repository: "acme/api",
    pull_request_number: 491,
    url: null,
  },
  asked_by: { kind: "slack_user" },
  created_at: "2026-12-14T00:00:00.000Z",
  expires_at: "2026-12-21T00:00:00.000Z",
  held_at: null,
  ended_at: null,
  slack_thread: null,
  note: null,
  events: [],
};

const unused = async () => {
  throw new Error("not called here");
};

/** Either list's own mark, told apart by the path it is at. */
type MarkSeen = (caller: unknown, of: string, id: string) => Promise<void>;

const app = (
  service: Partial<WatchService>,
  markSeen: MarkSeen = unused,
  restarts: Partial<SessionRestartService> = {},
  names: { hiddenAgentRefs?: HiddenAgentRefs } = {},
  accounts: Partial<Pick<AccountNoticeService, "answer">> = {},
) =>
  createApiApp({
    identity,
    ...names,
    registerRoutes: (router) =>
      registerWatchRoutes(
        router,
        { list: unused, cancel: unused, turnOn: unused, ...service },
        { markSeen: (caller, id) => markSeen(caller, "waits", id) },
        { list: unused, rearm: unused, ...restarts },
        { markSeen: (caller, id) => markSeen(caller, "session-endings", id) },
        { answer: unused, ...accounts },
      ),
  });

const signedIn = (csrf = true) => ({
  Cookie: cookieFor("owner"),
  ...(csrf ? { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE } : {}),
});

const REFUSALS = [
  ["FORBIDDEN", 403],
  ["NOT_FOUND", 404],
  ["BACKEND_UNAVAILABLE", 503],
] as const;

describe("GET /v1/watches", () => {
  test("answers the service's page for the query given: the open ones, 50 a page, unless it says", async () => {
    const asked: unknown[] = [];
    const page = {
      items: [{ type: "wait" as const, wait: ITEM }],
      next_cursor: "eyJ4IjoxfQ",
      open_count: 4,
      ended_count: 2,
    };
    const service = app({
      list: async (_caller, query) => {
        asked.push(query);
        return page;
      },
    });
    const response = await service.request(
      `/v1/watches?agent_id=${AGENT}&state=ended&limit=2&cursor=abc`,
      { headers: signedIn() },
    );
    expect(response.status).toBe(200);
    expect(listWatchesResponseSchema.parse(await response.json())).toEqual(
      page,
    );
    await service.request("/v1/watches", { headers: signedIn() });
    expect(asked).toEqual([
      { agent_id: AGENT, state: "ended", limit: 2, cursor: "abc" },
      { state: "open", limit: 50 },
    ]);
  });

  test("refuses a bad query, and keeps the service's refusals", async () => {
    for (const query of [
      "state=held",
      "limit=101",
      "agent_id=x",
      `agent_id=${AGENT}&session_id=${ITEM.session_id}`,
    ]) {
      const response = await app({}).request(`/v1/watches?${query}`, {
        headers: signedIn(),
      });
      expect(response.status).toBe(400);
    }
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      ...REFUSALS.map(
        ([code, status]) =>
          [new SessionServiceError(code, "refused"), status] as const,
      ),
    ] as const) {
      const response = await app({
        list: async () => {
          throw error;
        },
      }).request("/v1/watches", { headers: signedIn() });
      expect(response.status).toBe(status);
    }
  });
});

describe.each([["waits"], ["session-endings"]])(
  "POST /v1/%s/{id}/seen",
  (of) => {
    const post = (markSeen: MarkSeen, id: string, csrf = true) =>
      app({}, markSeen).request(`/v1/${of}/${id}/seen`, {
        method: "POST",
        headers: signedIn(csrf),
      });

    test("marks the one given with no body, and only with the CSRF header", async () => {
      const marked: string[] = [];
      const markSeen: MarkSeen = async (_caller, which, id) => {
        marked.push(`${which} ${id}`);
      };
      const response = await post(markSeen, WAIT);
      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
      expect((await post(markSeen, WAIT, false)).status).toBe(403);
      expect((await post(markSeen, "x")).status).toBe(404);
      expect(marked).toEqual([`${of} ${WAIT}`]);
    });

    test("keeps the service's refusals", async () => {
      for (const [code, status] of REFUSALS) {
        const response = await post(async () => {
          throw new SessionServiceError(code, "refused");
        }, WAIT);
        expect(response.status).toBe(status);
      }
    });
  },
);

describe("POST /v1/account-asks/{id}/answer", () => {
  const post = (
    accounts: Partial<Pick<AccountNoticeService, "answer">>,
    body: unknown,
    { id = WAIT as string, csrf = true } = {},
  ) =>
    app({}, unused, {}, {}, accounts).request(`/v1/account-asks/${id}/answer`, {
      method: "POST",
      headers: { ...signedIn(csrf), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("passes the answer on, only with the CSRF header and a body that is one", async () => {
    const asked: unknown[] = [];
    const accounts = {
      answer: async (_caller: unknown, ...answered: unknown[]) => {
        asked.push(answered);
      },
    };
    const response = await post(accounts, { choice: "use" });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(
      (await post(accounts, { choice: "use" }, { csrf: false })).status,
    ).toBe(403);
    expect((await post(accounts, { choice: "use" }, { id: "x" })).status).toBe(
      404,
    );
    // What Slack once offered, too, and is not offered here.
    for (const body of [
      {},
      { choice: "allow" },
      { choice: "use", remember: true },
    ]) {
      expect((await post(accounts, body)).status).toBe(400);
    }
    const large = { choice: "x".repeat(2 ** 21) };
    expect((await post(accounts, large)).status).toBe(413);
    expect(asked).toEqual([[WAIT, { choice: "use" }]]);
  });

  test("keeps the service's refusals", async () => {
    for (const [code, status] of [
      ...REFUSALS,
      ["REQUEST_EXPIRED", 409],
    ] as const) {
      const answer = async () => {
        throw new SessionServiceError(code, "refused");
      };
      expect((await post({ answer }, { choice: "decline" })).status).toBe(
        status,
      );
    }
  });
});

describe("a session's restarts", () => {
  const SESSION: string = crypto.randomUUID();
  const item = { type: "wait", id: WAIT } as const;
  const rearm = (
    restarts: Partial<SessionRestartService>,
    body: unknown,
    csrf = true,
  ) =>
    app({}, unused, restarts).request(`/v1/sessions/${SESSION}/rearm`, {
      method: "POST",
      headers: { ...signedIn(csrf), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("the list is the service's, of the session given", async () => {
    const listed: ListSessionRestartsResponse = {
      can_rearm: true,
      items: [
        {
          at: "2026-12-14T00:00:00.000Z",
          by: null,
          through_turn_id: "4",
          closed: false,
          stopped_turn: true,
          requests_cancelled: 1,
          items: [
            {
              type: "wait",
              id: WAIT,
              until: "2026-12-21T00:00:00.000Z",
              block: "past",
              target: {
                kind: "pr_checks",
                repository: "acme/api",
                pull_request_number: 491,
              },
            },
          ],
        },
      ],
    };
    const asked: string[] = [];
    const response = await app({}, unused, {
      list: async (_caller, id) => {
        asked.push(id);
        return listed;
      },
    }).request(`/v1/sessions/${SESSION}/restarts`, { headers: signedIn() });
    expect(response.status).toBe(200);
    expect(
      listSessionRestartsResponseSchema.parse(await response.json()),
    ).toEqual(listed);
    expect(asked).toEqual([SESSION]);
  });

  test("one item is armed again, only with the CSRF header and a body naming it", async () => {
    const asked: unknown[] = [];
    const restarts: Partial<SessionRestartService> = {
      rearm: async (_caller, ...named) => {
        asked.push(named);
        return { block: "rearmed", receipt_id: null };
      },
    };
    const response = await rearm(restarts, item);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      block: "rearmed",
      receipt_id: null,
    });
    expect((await rearm(restarts, item, false)).status).toBe(403);
    for (const body of [{}, { ...item, type: "turn" }, { ...item, id: "x" }]) {
      expect((await rearm(restarts, body)).status).toBe(400);
    }
    const large = { ...item, id: "x".repeat(2 ** 21) };
    expect((await rearm(restarts, large)).status).toBe(413);
    expect(asked).toEqual([[SESSION, item]]);
  });

  test("keeps the service's refusals", async () => {
    for (const [code, status] of [
      ...REFUSALS,
      ["SESSION_CLOSED", 409],
    ] as const) {
      const refuse = async () => {
        throw new SessionServiceError(code, "refused");
      };
      expect((await rearm({ rearm: refuse }, item)).status).toBe(status);
      if (code === "SESSION_CLOSED") continue;
      const read = await app({}, unused, { list: refuse }).request(
        `/v1/sessions/${SESSION}/restarts`,
        { headers: signedIn() },
      );
      expect(read.status).toBe(status);
    }
  });
});

describe.each([
  ["cancel", "cancel", cancelWaitResponseSchema],
  ["turn-on", "turnOn", turnOnWaitResponseSchema],
] as const)("POST /v1/waits/{wait_id}/%s", (path, method, schema) => {
  const answered = { wait: ITEM, receipt_id: crypto.randomUUID() };
  const post = (service: Partial<WatchService>, id: string, csrf = true) =>
    app(service).request(`/v1/waits/${id}/${path}`, {
      method: "POST",
      headers: signedIn(csrf),
    });

  test("answers the service's for the wait given, and only with the CSRF header", async () => {
    const asked: string[] = [];
    const service: Partial<WatchService> = {
      [method]: async (_caller: unknown, id: string) => {
        asked.push(id);
        return answered;
      },
    };
    const response = await post(service, WAIT);
    expect(response.status).toBe(200);
    expect(schema.parse(await response.json())).toEqual(answered);
    expect((await post(service, WAIT, false)).status).toBe(403);
    expect(asked).toEqual([WAIT]);
  });

  // Keeps the registered route behind agent-refs.ts, whose own test goes over
  // every such answer.
  test("names the wait's agent to no one who is not told of it", async () => {
    const names: { hiddenAgentRefs: HiddenAgentRefs } = {
      hiddenAgentRefs: async (_, { agentIds }) => ({
        agentIds: new Set(agentIds),
        releaseIds: new Set(),
      }),
    };
    const response = await app(
      { [method]: async () => answered },
      unused,
      {},
      names,
    ).request(`/v1/waits/${WAIT}/${path}`, {
      method: "POST",
      headers: signedIn(),
    });
    expect(schema.parse(await response.json())).toEqual({
      ...answered,
      wait: { ...ITEM, agent_id: null },
    });
  });

  test("refuses an id that is no UUID, and keeps the service's refusals", async () => {
    expect((await post({}, "x")).status).toBe(404);
    for (const [code, status] of REFUSALS) {
      const response = await post(
        {
          [method]: async () => {
            throw new SessionServiceError(code, "refused");
          },
        },
        WAIT,
      );
      expect(response.status).toBe(status);
    }
  });
});
