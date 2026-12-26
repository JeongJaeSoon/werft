import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  listConversationTurnsResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import {
  type ConversationTurnListService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerConversationTurnRoutes } from "./conversation-turns.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/conversation-turns.test.ts",
);

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f2";
const AGENT = "019a0000-0000-7000-8000-0000000000b2";
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/conversation-turns`;

const PAGE = listConversationTurnsResponseSchema.parse({
  items: [
    {
      id: "019a0000-0000-7000-8000-0000000000c1",
      started_at: "2026-11-24T00:00:00.000Z",
      ended_at: null,
      state: "running" as const,
      limit: null,
      refusal: null,
      end_reason: null,
      end_detail: null,
      requester: { kind: "slack_user" as const },
      decision: null,
      models: [],
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: "0",
      unpriced_calls: 1,
      slack_thread: null,
      thread_task_session_id: null,
      place: "dm" as const,
      decision_reason: null,
      read_tools: ["read_turns"],
      withheld: true,
    },
  ],
  next_cursor: "eyJ4IjoxfQ",
});

type List = ConversationTurnListService["listConversationTurns"];
type Read = ConversationTurnListService["readConversationTurn"];

const unused: Read = async () => {
  throw new Error("not read here");
};

type Audit = ConversationTurnListService["auditReadConversation"];

const unaudited: Audit = async () => {
  throw new Error("not audited here");
};

function app(
  listConversationTurns: List,
  readConversationTurn = unused,
  auditReadConversation = unaudited,
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerConversationTurnRoutes(router, {
        listConversationTurns,
        readConversationTurn,
        auditReadConversation,
      }),
  });
}

describe("POST /v1/conversations/{conversation_id}/audit-read", () => {
  const CONVERSATION = "019a0000-0000-7000-8000-0000000000d2";
  const reason = {
    justification_category: "security_incident",
    justification: "Checking a leaked token",
    justification_reference: "SEC-12",
    topic_id: "019a0000-0000-7000-8000-0000000000d3",
  };
  const read = (audit: Audit, body: unknown = reason) =>
    app(unusedList, unused, audit).request(
      `/v1/conversations/${CONVERSATION}/audit-read`,
      {
        method: "POST",
        headers: { ...owner, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );

  test("audit read of a conversation passes the reason and answers its turns", async () => {
    const asked: unknown[] = [];
    const answer = {
      conversation: {
        id: CONVERSATION,
        kind: "dm" as const,
        agent_id: AGENT,
      },
      items: [],
      next_cursor: null,
    };
    const response = await read(async (_caller, id, request) => {
      asked.push([id, request]);
      return answer as never;
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answer);
    expect(asked).toEqual([[CONVERSATION, { ...reason, limit: 50 }]]);
  });

  test("a body that could write or search, or names no thread to read, is refused before the service, and its refusals are kept", async () => {
    const { topic_id: _, ...unnamed } = reason;
    for (const body of [{ ...reason, query: "token" }, unnamed]) {
      expect((await read(unaudited, body)).status).toBe(400);
    }
    const huge = await read(unaudited, {
      ...reason,
      justification: "a".repeat(1024 * 1024),
    });
    expect(huge.status).toBe(413);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await read(async () => {
        throw new SessionServiceError(code, "refused");
      });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/conversation-turns", () => {
  test("answers the service's page for the agent and query given", async () => {
    const asked: Parameters<List>[] = [];
    const response = await app(async (...args) => {
      asked.push(args);
      return PAGE;
    }).request(`${path}?limit=2&cursor=abc&initiator=person`, {
      headers: owner,
    });
    expect(response.status).toBe(200);
    expect(
      listConversationTurnsResponseSchema.parse(await response.json()),
    ).toEqual(PAGE);
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc", initiator: "person" }],
    ]);
  });

  test("answers a page holding a requester kind this release does not know", async () => {
    const [first] = PAGE.items;
    if (first === undefined) throw new Error("no sample turn");
    const later = {
      items: [{ ...first, requester: { kind: "robot" } }],
      next_cursor: null,
    };
    const response = await app(async () => later).request(path, {
      headers: owner,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(later);
  });

  test("answers a page whose requester kind is empty, the row kept on the list, a filter and the first page", async () => {
    const [first] = PAGE.items;
    if (first === undefined) throw new Error("no sample turn");
    const empty = { ...first, requester: { kind: "" } };
    const later = { ...first, requester: { kind: "robot" } };
    const cases: [string, Awaited<ReturnType<List>>][] = [
      ["", { items: [empty, later], next_cursor: null }],
      ["?initiator=person", { items: [empty], next_cursor: null }],
      ["?limit=1", { items: [empty], next_cursor: "eyJ4IjoxfQ" }],
    ];
    for (const [query, page] of cases) {
      const response = await app(async () => page).request(`${path}${query}`, {
        headers: owner,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(page);
    }
  });

  test("defaults to 50 a page and every initiator", async () => {
    const asked: Parameters<List>[2][] = [];
    await app(async (_caller, _agent, query) => {
      asked.push(query);
      return { items: [], next_cursor: null };
    }).request(path, { headers: owner });
    expect(asked).toEqual([{ limit: 50 }]);
  });

  test("refuses a bad query or agent id before the service", async () => {
    let called = false;
    const list: List = async () => {
      called = true;
      return PAGE;
    };
    for (const url of [
      `${path}?initiator=team`,
      `${path}?limit=101`,
      `${path}?limit=0`,
    ]) {
      const response = await app(list).request(url, { headers: owner });
      expect(response.status).toBe(400);
    }
    const response = await app(list).request(
      "/v1/agents/not-a-uuid/conversation-turns",
      { headers: owner },
    );
    expect(response.status).toBe(404);
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, permission, missing agent, store down", async () => {
    const cursor = await app(async () => {
      throw new InvalidCursorError();
    }).request(`${path}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(async () => {
        throw new SessionServiceError(code, "refused");
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/conversation-turns/{turn_id}", () => {
  const TURN = "019a0000-0000-7000-8000-0000000000c1";
  const [first] = PAGE.items;
  if (first === undefined) throw new Error("no sample turn");
  const READ = readConversationTurnResponseSchema.parse({
    turn: { ...first, place: "channel", withheld: false },
    messages: [
      {
        id: "019a0000-0000-7000-8000-0000000000e1",
        source: "slack",
        sent_at: "2026-11-24T00:00:00.000Z",
        body: null,
        body_state: "deleted",
        slack: {
          ts: "1763942400.000100",
          url: "https://slack.com/archives/C0123456/p1763942400000100",
        },
      },
    ],
    answer: { body: "<b>답</b>", body_state: null },
  });

  test("answers the service's turn for the agent and turn given", async () => {
    const asked: [string, string][] = [];
    const response = await app(unusedList, async (_caller, agentId, turnId) => {
      asked.push([agentId, turnId]);
      return READ;
    }).request(`${path}/${TURN}`, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(READ);
    expect(asked).toEqual([[AGENT, TURN]]);
  });

  test("answers a proposing turn's proposal and its result as given", async () => {
    const proposing = {
      ...READ,
      turn: { ...READ.turn, decision: "propose_task" },
      answer: { body: "이 오류를 고치는 작업을 열까요?", body_state: null },
      proposal: { effect: "proposed", state: "started", result: "failed" },
    } as const;
    const response = await app(unusedList, async () => proposing).request(
      `${path}/${TURN}`,
      { headers: owner },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ...READ,
      turn: { ...READ.turn, decision: "propose_task" },
      answer: { body: "이 오류를 고치는 작업을 열까요?", body_state: null },
      proposal: { effect: "proposed", state: "started", result: "failed" },
    });
  });

  test("answers the places a turn read in repositories, none, or null when withheld, as given", async () => {
    const places = [
      {
        kind: "file",
        repository: "web",
        path: "src/retry.ts",
        number: null,
        commit: randomBytes(20).toString("hex"),
        read_at: "2026-11-24T00:00:04.000Z",
      },
      {
        kind: "pull_request",
        repository: "web",
        path: null,
        number: 42,
        commit: null,
        read_at: "2026-11-24T00:00:05.000Z",
      },
    ];
    for (const repository_reads of [places, [], null]) {
      const response = await app(unusedList, async () => ({
        ...READ,
        repository_reads,
      })).request(`${path}/${TURN}`, { headers: owner });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ...READ, repository_reads });
    }
  });

  test("refuses a turn id that is no UUID before the service, and keeps its refusals", async () => {
    let called = false;
    const bad = await app(unusedList, async () => {
      called = true;
      return READ;
    }).request(`${path}/not-a-uuid`, { headers: owner });
    expect(bad.status).toBe(404);
    expect(called).toBe(false);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app(unusedList, async () => {
        throw new SessionServiceError(code, "refused");
      }).request(`${path}/${TURN}`, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

async function unusedList(): Promise<Awaited<ReturnType<List>>> {
  throw new Error("not listed here");
}
