import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_TEXT_MAX,
  listTeamThreadsResponseSchema,
  postTeamTalkMessageResponseSchema,
  REQUEST_BODY_MAX_BYTES,
  readTeamTalkResponseSchema,
  TIME_ZONE_HEADER,
} from "@werft-ai/contracts";
import {
  InvalidCursorError,
  SessionServiceError,
  type TeamTalkService,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerTeamTalkRoutes } from "./team-talk.ts";

const createApiApp = recordRouteErrors("routes/surface/team-talk.test.ts");

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const talkPath = `/v1/agents/${AGENT}/team-talk`;
const threadsPath = `${talkPath}/threads`;
const postPath = `${talkPath}/messages`;
const draftPath = `${talkPath}/task-drafts/${randomUUID()}/start`;

const TALK = readTeamTalkResponseSchema.parse({
  team: { id: randomUUID(), name: "Platform" },
  topic_id: randomUUID(),
  items: [],
  next_cursor: null,
  open: false,
  rollout_on: true,
});
const THREADS = listTeamThreadsResponseSchema.parse({
  items: [],
  next_cursor: null,
  counts: { waiting: 0, working: 0, resting: 0 },
});
const TAKEN = postTeamTalkMessageResponseSchema.parse({
  id: randomUUID(),
  not_started: null,
});
const message = { client_message_id: "web-1", body: "hello" };
const draft = { draft: "Fix it.\n\nIt is fixed.", text: "Fix it." };

const refuse = async () => {
  throw new Error("not expected");
};

function send(
  service: Partial<TeamTalkService>,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return createApiApp({
    registerRoutes: (router) =>
      registerTeamTalkRoutes(router, {
        read: service.read ?? refuse,
        threads: service.threads ?? refuse,
        post: service.post ?? refuse,
        startTaskDraft: service.startTaskDraft ?? refuse,
      }),
  }).request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: bearerFor(WORKSPACE),
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const reads = [
  ["read", talkPath],
  ["threads", threadsPath],
] as const;
const writes = [
  ["post", postPath, message],
  ["startTaskDraft", draftPath, draft],
] as const;

describe("an agent's talk with its team", () => {
  test("is read by pages, its threads by a group of them", async () => {
    const asked: unknown[] = [];
    const talk = await send(
      {
        read: async (_caller, agentId, query) => {
          asked.push([agentId, query]);
          return TALK;
        },
      },
      `${talkPath}?limit=5`,
    );
    expect(await talk.json()).toEqual(TALK);
    const threads = await send(
      {
        threads: async (_caller, agentId, query) => {
          asked.push([agentId, query]);
          return THREADS;
        },
      },
      `${threadsPath}?group=waiting`,
    );
    expect(await threads.json()).toEqual(THREADS);
    expect(asked).toEqual([
      [AGENT, { limit: 5 }],
      [AGENT, { limit: 50, group: "waiting" }],
    ]);
  });

  test("takes a message in the writer's zone, and starts a draft with the text sent", async () => {
    const posted = await send(
      {
        post: async (_caller, agentId, read, timeZone) => {
          expect([agentId, await read(), timeZone] as unknown[]).toEqual([
            AGENT,
            message,
            "Asia/Tokyo",
          ]);
          return TAKEN;
        },
      },
      postPath,
      message,
      { [TIME_ZONE_HEADER]: "Asia/Tokyo" },
    );
    expect([posted.status, await posted.json()]).toEqual([201, TAKEN]);
    const started = await send(
      {
        startTaskDraft: async (_caller, _agentId, _turnId, read) => {
          expect(await read()).toEqual(draft);
          return { state: "accepted" };
        },
      },
      draftPath,
      draft,
    );
    expect([started.status, await started.json()]).toEqual([
      202,
      { state: "accepted" },
    ]);
  });

  test("refuses a query, an id or a body that is none before anything is done", async () => {
    const taking: Partial<TeamTalkService> = {
      post: async (_caller, _agentId, read) => {
        await read();
        return TAKEN;
      },
      startTaskDraft: async (_caller, _agentId, _turnId, read) => {
        await read();
        return { state: "accepted" };
      },
    };
    const statuses: number[] = [];
    for (const path of [
      `${talkPath}?limit=500`,
      `${threadsPath}?limit=500`,
      `${threadsPath}?group=done`,
      "/v1/agents/none/team-talk",
      "/v1/agents/none/team-talk/threads",
    ]) {
      statuses.push((await send({}, path)).status);
    }
    expect(statuses).toEqual([400, 400, 400, 404, 404]);
    const bodies: number[] = [];
    for (const [path, body] of [
      [postPath, { ...message, body: "" }],
      [postPath, { ...message, body: "a\u0000b" }],
      [
        postPath,
        { ...message, body: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1) },
      ],
      [postPath, { ...message, topic_id: null }],
      [postPath, { ...message, body: "x".repeat(REQUEST_BODY_MAX_BYTES) }],
      [draftPath, { ...draft, text: " " }],
      [draftPath, { ...draft, text: "x".repeat(REQUEST_BODY_MAX_BYTES) }],
    ] as const) {
      bodies.push((await send(taking, path, body)).status);
    }
    expect(bodies).toEqual([400, 400, 400, 400, 413, 400, 413]);
  });

  test("keeps each refusal's status and reason", async () => {
    const refusing = async (
      error: Error,
      method: keyof TeamTalkService,
      path: string,
      body?: unknown,
    ) => {
      const response = await send(
        {
          [method]: async () => {
            throw error;
          },
        },
        path,
        body,
      );
      const answer = (await response.json()) as {
        error: { details?: { reason_code?: string } };
      };
      return [response.status, answer.error.details?.reason_code ?? null];
    };
    for (const [method, path, body] of [...reads, ...writes]) {
      for (const [code, status] of [
        ["FORBIDDEN", 403],
        ["NOT_FOUND", 404],
        ["BACKEND_UNAVAILABLE", 503],
      ] as const) {
        expect(
          await refusing(
            new SessionServiceError(code, "refused"),
            method,
            path,
            body,
          ),
        ).toEqual([status, null]);
      }
    }
    for (const [method, path] of reads) {
      const [status] = await refusing(new InvalidCursorError(), method, path);
      expect(status).toBe(400);
    }
    for (const [method, path, body, code, reason] of [
      [...writes[0], "AGENT_NOT_RUNNABLE", "agent_budget_zero"],
      [...writes[0], "REQUEST_STALE", "file_unavailable"],
      [...writes[1], "REVISION_CONFLICT", "task_draft_changed"],
    ] as const) {
      expect(
        await refusing(
          new SessionServiceError(code, "refused", undefined, {
            reason_code: reason,
          }),
          method,
          path,
          body,
        ),
      ).toEqual([409, reason]);
    }
  });
});
