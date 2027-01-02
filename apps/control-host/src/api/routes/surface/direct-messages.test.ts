import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  listDmMessagesResponseSchema,
  listDmThreadsResponseSchema,
  listDmTopicsResponseSchema,
  type ReadDmAgentResponse,
  readDmTalkResponseSchema,
  readDmTopicResponseSchema,
} from "@werft-ai/contracts";
import {
  type DirectMessageReadService,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerDirectMessageRoutes } from "./direct-messages.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/direct-messages.test.ts",
);

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const TOPIC = randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const listPath = `/v1/agents/${AGENT}/dm/topics`;
const topicPath = `${listPath}/${TOPIC}`;

const PAGE = listDmTopicsResponseSchema.parse({
  items: [
    {
      id: TOPIC,
      started_at: "2026-12-07T05:02:00.000Z",
      last_activity_at: "2026-12-07T05:02:09.000Z",
      first_message: {
        source: "slack",
        preview: null,
        body_state: "not_loaded",
      },
      open: true,
      last_turn: { state: "waiting", decision: null, end_reason: null },
      slack_thread: null,
      task_session_id: null,
    },
  ],
  next_cursor: "eyJ4IjoxfQ",
  dm_enabled: true,
  rollout_on: true,
});

const TOPIC_READ = readDmTopicResponseSchema.parse({
  topic: {
    id: TOPIC,
    started_at: "2026-12-07T05:02:00.000Z",
    open: false,
    slack_thread: null,
    task_session_id: null,
  },
  messages: [
    {
      id: randomUUID(),
      source: "web",
      sent_at: "2026-12-07T05:02:00.000Z",
      body: "hello",
      body_state: null,
      slack: null,
      mirror: "not_target",
      not_started: { reason: "dm_off" },
      turns: [],
    },
  ],
  next_cursor: null,
  dm_enabled: false,
  rollout_on: true,
});

const MESSAGES = listDmMessagesResponseSchema.parse({
  messages: [
    {
      ...TOPIC_READ.messages[0],
      topic_id: TOPIC,
      session_ids: [randomUUID()],
    },
    { ...TOPIC_READ.messages[0], topic_id: randomUUID(), session_ids: [] },
  ],
  next_cursor: "eyJ4IjoxfQ",
  open: true,
  dm_enabled: true,
  rollout_on: true,
});

type Service = DirectMessageReadService;

function app(service: Partial<Service>) {
  const refuse = async () => {
    throw new Error("not expected");
  };
  return createApiApp({
    registerRoutes: (router) =>
      registerDirectMessageRoutes(router, {
        readAgent: service.readAgent ?? refuse,
        listMessages: service.listMessages ?? refuse,
        listTopics: service.listTopics ?? refuse,
        readTopic: service.readTopic ?? refuse,
        readTalk: service.readTalk ?? refuse,
        listThreads: service.listThreads ?? refuse,
      }),
  });
}

describe("GET /v1/agents/{id}/dm", () => {
  const path = `/v1/agents/${AGENT}/dm`;

  test("answers the agent the service gives, for the id asked", async () => {
    const agent: ReadDmAgentResponse = {
      id: AGENT,
      name: "Support",
      description: null,
      managing_team_name: null,
      status: "active",
      active_settings_id: null,
      awaiting_budget: null,
      activation: "draft",
      emergency_stop: null,
    };
    const asked: string[] = [];
    const response = await app({
      readAgent: async (_caller, agentId) => {
        asked.push(agentId);
        return agent;
      },
    }).request(path, { headers: owner });
    expect([response.status, await response.json()]).toEqual([200, agent]);
    expect(asked).toEqual([AGENT]);
  });

  test("keeps the service's refusals: a key, no such agent, store down", async () => {
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        readAgent: async () => {
          throw new SessionServiceError(code, "refused");
        },
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/dm/topics", () => {
  test("answers the service's page for the agent and query given", async () => {
    const asked: Parameters<Service["listTopics"]>[] = [];
    const response = await app({
      listTopics: async (...args) => {
        asked.push(args);
        return PAGE;
      },
    }).request(`${listPath}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(listDmTopicsResponseSchema.parse(await response.json())).toEqual(
      PAGE,
    );
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc" }],
    ]);
  });

  test("refuses a bad query or agent id before the service", async () => {
    let called = false;
    const listTopics: Service["listTopics"] = async () => {
      called = true;
      return PAGE;
    };
    for (const url of [`${listPath}?limit=101`, `${listPath}?limit=0`]) {
      const response = await app({ listTopics }).request(url, {
        headers: owner,
      });
      expect(response.status).toBe(400);
    }
    const response = await app({ listTopics }).request(
      "/v1/agents/not-a-uuid/dm/topics",
      { headers: owner },
    );
    expect(response.status).toBe(404);
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, a key or no person, store down", async () => {
    const cursor = await app({
      listTopics: async () => {
        throw new InvalidCursorError();
      },
    }).request(`${listPath}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        listTopics: async () => {
          throw new SessionServiceError(code, "refused");
        },
      }).request(listPath, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/dm/messages", () => {
  const path = `/v1/agents/${AGENT}/dm/messages`;

  test("answers the service's page, each message with its topic and sessions, for the agent and query given", async () => {
    const asked: Parameters<Service["listMessages"]>[] = [];
    const response = await app({
      listMessages: async (...args) => {
        asked.push(args);
        return MESSAGES;
      },
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(listDmMessagesResponseSchema.parse(await response.json())).toEqual(
      MESSAGES,
    );
    expect(asked.map(([, agentId, query]) => [agentId, query])).toEqual([
      [AGENT, { limit: 2, cursor: "abc" }],
    ]);
  });

  test("keeps the service's refusals: cursor, a key or no person, store down", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const response = await app({
        listMessages: async () => {
          throw error;
        },
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
  });

  test("refuses a bad query or agent id before the service", async () => {
    for (const [url, status] of [
      [`${path}?limit=101`, 400],
      ["/v1/agents/not-a-uuid/dm/messages", 404],
    ] as const) {
      const response = await app({}).request(url, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe.each([
  [
    "talk",
    "readTalk",
    readDmTalkResponseSchema.parse({
      items: [],
      next_cursor: "eyJ4IjoxfQ",
      topic_id: TOPIC,
      in_slack: null,
      hidden_topics: [],
      open: false,
      dm_enabled: true,
      rollout_on: true,
    }),
  ],
  [
    "threads",
    "listThreads",
    listDmThreadsResponseSchema.parse({ items: [], next_cursor: null }),
  ],
] as const)("GET /v1/agents/{id}/dm/%s", (route, read, answer) => {
  const path = `/v1/agents/${AGENT}/dm/${route}`;

  test("answers the service's page for the agent and query given", async () => {
    const asked: unknown[] = [];
    const response = await app({
      [read]: async (_: unknown, ...args: unknown[]) => {
        asked.push(args);
        return answer;
      },
    }).request(`${path}?limit=2&cursor=abc`, { headers: owner });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answer);
    expect(asked).toEqual([[AGENT, { limit: 2, cursor: "abc" }]]);
  });

  test("keeps the service's refusals, and refuses a bad query before it", async () => {
    for (const [error, status] of [
      [new InvalidCursorError(), 400],
      [new SessionServiceError("FORBIDDEN", "refused"), 403],
      [new SessionServiceError("BACKEND_UNAVAILABLE", "refused"), 503],
    ] as const) {
      const response = await app({
        [read]: async () => {
          throw error;
        },
      }).request(path, { headers: owner });
      expect(response.status).toBe(status);
    }
    for (const [url, status] of [
      [`${path}?limit=101`, 400],
      [`/v1/agents/not-a-uuid/dm/${route}`, 404],
    ] as const) {
      const response = await app({}).request(url, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});

describe("GET /v1/agents/{id}/dm/topics/{topic_id}", () => {
  test("answers the service's topic for the agent, topic and query given, its one-to-one setting and a message's dm_off reason carried", async () => {
    const asked: Parameters<Service["readTopic"]>[] = [];
    const response = await app({
      readTopic: async (...args) => {
        asked.push(args);
        return TOPIC_READ;
      },
    }).request(`${topicPath}?limit=3`, { headers: owner });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect([body.dm_enabled, body.messages[0]?.not_started]).toEqual([
      false,
      { reason: "dm_off" },
    ]);
    expect(readDmTopicResponseSchema.parse(body)).toEqual(TOPIC_READ);
    expect(
      asked.map(([, agentId, topicId, query]) => [agentId, topicId, query]),
    ).toEqual([[AGENT, TOPIC, { limit: 3 }]]);
  });

  test("answers 200 with Slack messages as read, slow, unreadable or deleted", async () => {
    const slackMessage = (
      ts: string,
      body: string | null,
      body_state: "loading" | "unavailable" | "deleted" | null,
    ) => ({
      id: randomUUID(),
      source: "slack",
      sent_at: "2026-12-07T05:02:00.000Z",
      body,
      body_state,
      slack: { ts, url: `https://slack.com/archives/D0DM/p${ts}` },
      mirror: null,
      not_started: null,
      turns: [],
    });
    const withSlack = readDmTopicResponseSchema.parse({
      ...TOPIC_READ,
      messages: [
        slackMessage("1765083600.000100", "from Slack", null),
        slackMessage("1765083601.000100", null, "loading"),
        slackMessage("1765083602.000100", null, "unavailable"),
        slackMessage("1765083603.000100", null, "deleted"),
      ],
    });
    const response = await app({
      readTopic: async () => withSlack,
    }).request(topicPath, { headers: owner });
    expect(response.status).toBe(200);
    const body = readDmTopicResponseSchema.parse(await response.json());
    expect(body.messages.map((m) => [m.body, m.body_state])).toEqual([
      ["from Slack", null],
      [null, "loading"],
      [null, "unavailable"],
      [null, "deleted"],
    ]);
  });

  test("refuses a bad query, agent or topic id before the service", async () => {
    let called = false;
    const readTopic: Service["readTopic"] = async () => {
      called = true;
      return TOPIC_READ;
    };
    const bad = await app({ readTopic }).request(`${topicPath}?limit=500`, {
      headers: owner,
    });
    expect(bad.status).toBe(400);
    for (const url of [
      `${listPath}/not-a-topic`,
      `/v1/agents/not-a-uuid/dm/topics/${TOPIC}`,
    ]) {
      const response = await app({ readTopic }).request(url, {
        headers: owner,
      });
      expect(response.status).toBe(404);
    }
    expect(called).toBe(false);
  });

  test("keeps the service's refusals: cursor, a key, another's topic, store down", async () => {
    const cursor = await app({
      readTopic: async () => {
        throw new InvalidCursorError();
      },
    }).request(`${topicPath}?cursor=forged`, { headers: owner });
    expect(cursor.status).toBe(400);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["BACKEND_UNAVAILABLE", 503],
    ] as const) {
      const response = await app({
        readTopic: async () => {
          throw new SessionServiceError(code, "refused");
        },
      }).request(topicPath, { headers: owner });
      expect(response.status).toBe(status);
    }
  });
});
