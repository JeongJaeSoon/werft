import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  apiErrorResponseSchema,
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createAuthorizationPolicy,
  createSurfaceBindingService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import {
  ASSISTANT_OPERATIONS,
  JUDGED_BY_ITSELF,
  refuseUnseenAgents,
} from "./unseen-agents.ts";

// What each `/v1/agents/{id}` route answers someone the agent is not shown to:
// `404` is the gate's, before the route; `itself` is the route's own answer,
// the same as for an agent that is not there. A new route goes in here with
// its answer, or the first test is red.
const ROUTES: Record<string, "404" | "itself"> = {
  "DELETE /v1/agents/{id}": "404",
  "DELETE /v1/agents/{id}/additional-teams/{team_id}": "404",
  "DELETE /v1/agents/{id}/auto-mode-allow-rules/{rule_id}": "404",
  "GET /v1/agents/{id}/auto-mode-allow-rules": "404",
  "GET /v1/agents/{id}/auto-mode-allow-rules/changes": "404",
  "PATCH /v1/agents/{id}/auto-mode-allow-rules/{rule_id}": "404",
  "POST /v1/agents/{id}/auto-mode-allow-rules": "404",
  "DELETE /v1/agents/{id}/managers/{user_id}": "404",
  "DELETE /v1/agents/{id}/api-connections/{connection_id}": "404",
  "DELETE /v1/agents/{id}/identities/{identity_id}": "404",
  "DELETE /v1/agents/{id}/skills/{name}": "404",
  "DELETE /v1/agents/{id}/slack-bindings/{binding_id}": "404",
  "GET /v1/agents/{id}": "404",
  "GET /v1/agents/{id}/additional-teams": "404",
  "GET /v1/agents/{id}/manager-candidates": "404",
  "GET /v1/agents/{id}/managers": "404",
  "GET /v1/agents/{id}/api-connections": "404",
  "GET /v1/agents/{id}/budget-limit": "404",
  "GET /v1/agents/{id}/builtin-tools": "404",
  "GET /v1/agents/{id}/caller-limits": "404",
  "GET /v1/agents/{id}/channel-search": "404",
  "GET /v1/agents/{id}/conversation-turns": "404",
  "GET /v1/agents/{id}/conversation-turns/{turn_id}": "404",
  "GET /v1/agents/{id}/departed-requester-sessions": "404",
  "GET /v1/agents/{id}/dm": "itself",
  "GET /v1/agents/{id}/dm/messages": "itself",
  "GET /v1/agents/{id}/dm/talk": "itself",
  "GET /v1/agents/{id}/dm/threads": "itself",
  "GET /v1/agents/{id}/dm/topics": "itself",
  "GET /v1/agents/{id}/dm/topics/{topic_id}": "itself",
  "GET /v1/agents/{id}/egress-accesses": "404",
  "GET /v1/agents/{id}/egress-allow-requests": "404",
  "GET /v1/agents/{id}/egress-denials": "404",
  "GET /v1/agents/{id}/egress-destinations": "404",
  "GET /v1/agents/{id}/egress-log": "404",
  "GET /v1/agents/{id}/egress-requests": "404",
  "GET /v1/agents/{id}/egress-requests/file": "404",
  "GET /v1/agents/{id}/emergency-stop": "404",
  "GET /v1/agents/{id}/follow-ups": "404",
  "GET /v1/agents/{id}/github": "404",
  "GET /v1/agents/{id}/github/activity": "404",
  "GET /v1/agents/{id}/github/repositories": "404",
  "GET /v1/agents/{id}/identities": "404",
  "GET /v1/agents/{id}/managing-team/change": "404",
  "GET /v1/agents/{id}/managing-team/review": "404",
  "GET /v1/agents/{id}/mcp/workspace-servers": "404",
  "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder": "404",
  "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/folder-choices": "404",
  "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/folders": "404",
  "GET /v1/agents/{id}/mcp/workspace-servers/{server_id}/impact": "404",
  "GET /v1/agents/{id}/memory-access": "404",
  "GET /v1/agents/{id}/memory/files": "404",
  "GET /v1/agents/{id}/memory/files/{document_id}": "404",
  "GET /v1/agents/{id}/memory/files/{document_id}/changes/{revision}": "404",
  "GET /v1/agents/{id}/memory/held": "404",
  "GET /v1/agents/{id}/memory/held/{document_id}/{revision}": "404",
  "GET /v1/agents/{id}/memory/index": "404",
  "GET /v1/agents/{id}/memory/refusals": "404",
  "GET /v1/agents/{id}/memory/unplaced": "404",
  "GET /v1/agents/{id}/memory/unplaced/{document_id}": "404",
  "GET /v1/agents/{id}/public-web-read": "404",
  "GET /v1/agents/{id}/routine-digest": "404",
  "GET /v1/agents/{id}/routines": "404",
  "GET /v1/agents/{id}/skills": "404",
  "GET /v1/agents/{id}/slack-bindings": "404",
  "GET /v1/agents/{id}/slack-channels": "404",
  "GET /v1/agents/{id}/slack/app": "404",
  "GET /v1/agents/{id}/slack/app/bots": "404",
  "GET /v1/agents/{id}/slack/app/manifest": "404",
  "GET /v1/agents/{id}/slack/app/settings": "404",
  "GET /v1/agents/{id}/slack/channels": "404",
  "GET /v1/agents/{id}/slack/conversation": "404",
  "GET /v1/agents/{id}/slack/instructions-head": "404",
  "GET /v1/agents/{id}/slack/judgments": "404",
  "GET /v1/agents/{id}/slack/proactive": "404",
  "GET /v1/agents/{id}/spoke-first": "404",
  "GET /v1/agents/{id}/team-talk": "404",
  "GET /v1/agents/{id}/team-talk/threads": "404",
  "GET /v1/agents/{id}/usage": "404",
  "GET /v1/agents/{id}/web-search": "404",
  "PATCH /v1/agents/{id}": "404",
  "PATCH /v1/agents/{id}/slack-bindings": "404",
  "POST /v1/agents/{id}/activate": "404",
  "POST /v1/agents/{id}/additional-teams": "404",
  "POST /v1/agents/{id}/managers": "404",
  "POST /v1/agents/{id}/api-connections": "404",
  "POST /v1/agents/{id}/dm/messages": "itself",
  "POST /v1/agents/{id}/dm/messages/{message_id}/mirror": "itself",
  "POST /v1/agents/{id}/dm/messages/{message_id}/move": "itself",
  "POST /v1/agents/{id}/dm/task-drafts/{turn_id}/start": "itself",
  "POST /v1/agents/{id}/egress-allow-requests": "itself",
  "POST /v1/agents/{id}/emergency-stop": "404",
  "POST /v1/agents/{id}/follow-ups/{follow_up_id}/cancel": "404",
  "POST /v1/agents/{id}/github/repositories": "404",
  "POST /v1/agents/{id}/identities": "404",
  "POST /v1/agents/{id}/managing-team/review": "404",
  "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/disconnect": "404",
  "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/complete":
    "404",
  "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/oauth/start": "404",
  "POST /v1/agents/{id}/mcp/workspace-servers/{server_id}/tools/refresh": "404",
  "POST /v1/agents/{id}/memory/files/delete": "404",
  "POST /v1/agents/{id}/memory/files/move": "404",
  "POST /v1/agents/{id}/memory/files/move-back": "404",
  "POST /v1/agents/{id}/memory/files/preview": "404",
  "POST /v1/agents/{id}/memory/files/{document_id}/changes/{revision}/revert":
    "404",
  "POST /v1/agents/{id}/memory/files/{document_id}/delete-lines": "404",
  "POST /v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase": "404",
  "POST /v1/agents/{id}/reenable": "404",
  "POST /v1/agents/{id}/routines": "404",
  "POST /v1/agents/{id}/routines/preview": "404",
  "POST /v1/agents/{id}/settings": "404",
  "POST /v1/agents/{id}/slack-bindings/{binding_id}/approve": "404",
  "POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop": "404",
  "POST /v1/agents/{id}/slack-bindings/{binding_id}/reenable": "itself",
  "POST /v1/agents/{id}/slack-bindings/{binding_id}/reject": "404",
  "POST /v1/agents/{id}/slack/app": "404",
  "POST /v1/agents/{id}/slack/app/approval/start": "404",
  "POST /v1/agents/{id}/slack/app/events/recheck": "404",
  "POST /v1/agents/{id}/slack/conversation/rollout": "404",
  "POST /v1/agents/{id}/slack/install/start": "404",
  "POST /v1/agents/{id}/team-talk/messages": "404",
  "POST /v1/agents/{id}/team-talk/task-drafts/{turn_id}/start": "404",
  "POST /v1/agents/{id}/task-proposals/{proposal_id}/start": "404",
  "PUT /v1/agents/{id}/api-connections/{connection_id}/key": "404",
  "PUT /v1/agents/{id}/budget-limit": "404",
  "PUT /v1/agents/{id}/builtin-tools": "404",
  "PUT /v1/agents/{id}/caller-limits": "404",
  "PUT /v1/agents/{id}/channel-search": "404",
  "PUT /v1/agents/{id}/dm/settings": "404",
  "PUT /v1/agents/{id}/github/enabled": "404",
  "PUT /v1/agents/{id}/github/repository-access": "404",
  "PUT /v1/agents/{id}/github/settings": "404",
  "PUT /v1/agents/{id}/managing-team": "404",
  "PUT /v1/agents/{id}/mcp/workspace-servers": "404",
  "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/default-folder": "404",
  "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/service-account":
    "404",
  "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/token": "404",
  "PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/tools": "404",
  "PUT /v1/agents/{id}/memory-access": "404",
  "PUT /v1/agents/{id}/memory/files/{document_id}": "404",
  "PUT /v1/agents/{id}/public-web-read": "404",
  "PUT /v1/agents/{id}/routine-digest": "404",
  "PUT /v1/agents/{id}/skills/{name}": "404",
  "PUT /v1/agents/{id}/slack-bindings": "404",
  "PUT /v1/agents/{id}/slack/app/bots": "404",
  "PUT /v1/agents/{id}/slack/app/settings": "404",
  "PUT /v1/agents/{id}/slack/proactive": "404",
  "PUT /v1/agents/{id}/usage": "404",
  "PUT /v1/agents/{id}/web-search": "404",
};

type Operation = { route: string; operationId: string };
const documented = (): Operation[] =>
  Object.entries(buildOpenApiDocument().paths ?? {}).flatMap(
    ([path, methods]) =>
      /^\/v1\/agents\/\{id\}(\/|$)/.test(path)
        ? Object.entries(
            methods as Record<string, { operationId: string }>,
          ).map(([method, { operationId }]) => ({
            route: `${method.toUpperCase()} ${path}`,
            operationId,
          }))
        : [],
  );

const workspaceId = randomUUID();
const agentId = randomUUID();
const manager = randomUUID();
const outsider = randomUUID();
const assistantId = randomUUID();
const owner = randomUUID();
let client: PGlite;
let policy: AuthorizationPolicy;
let app: ReturnType<typeof createApiApp>;
const web = fakeWebSessions(workspaceId);
const cookies = {
  manager: web.cookieFor("member", { userId: manager }),
  outsider: web.cookieFor("member", { userId: outsider }),
  owner: web.cookieFor("owner", { userId: owner }),
};

const ask = async (
  who: keyof typeof cookies,
  route: string,
  id: string,
): Promise<{ status: number; body: unknown }> => {
  const [method, path] = route.split(" ") as [string, string];
  const response = await app.request(
    path.replace("{id}", id).replace(/\{\w+\}/g, randomUUID()),
    {
      method,
      headers: {
        Cookie: cookies[who],
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
    },
  );
  const { error } = apiErrorResponseSchema.parse(await response.json());
  const { request_id: _request, ...rest } = error as typeof error & {
    request_id?: string;
  };
  return { status: response.status, body: rest };
};

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  for (const id of [manager, outsider, owner]) {
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.com`, displayName: "u" });
    if (id === owner) continue;
    await db
      .insert(schema.memberships)
      .values({ workspaceId, userId: id, role: "member" });
  }
  // A draft: only its owners see it.
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "draft",
      name: "Draft",
    },
    { userId: manager },
  );
  await fixtureAgent(db, {
    id: assistantId,
    workspaceId,
    kind: "assistant",
    slug: "assistant",
    name: "Assistant",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId: owner, role: "owner" });
  policy = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
  });
  app = createApiApp({
    identity: web.identity,
    keyStore: web.keyStore,
    authorization: policy,
    logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
    registerRoutes: (router) => {
      refuseUnseenAgents(router, policy, schema.agentDoorOf(db));
      // Stands for every route behind the gate, refusing whoever reaches it.
      router.all("/agents/:id/*", (context) =>
        context.json(
          {
            error: {
              code: "FORBIDDEN",
              message: "the route's own",
              retryable: false,
              details: null,
              request_id: context.get("requestId"),
            },
          },
          403,
        ),
      );
    },
  });
}, 60_000);

afterAll(async () => {
  await client.close();
});

describe("an agent the caller may not see", () => {
  test("every documented route under /v1/agents/{id} has its answer here, and no other", () => {
    expect(Object.keys(ROUTES).sort()).toEqual(
      documented()
        .map(({ route }) => route)
        .sort(),
    );
    expect(
      documented()
        .filter(({ route }) => ROUTES[route] === "itself")
        .map(({ operationId }) => operationId)
        .sort(),
    ).toEqual([...JUDGED_BY_ITSELF].sort());
  });

  test("answers 404 word for word as one that is not there, and whoever sees it keeps the route's refusal", async () => {
    for (const [route, answer] of Object.entries(ROUTES)) {
      const hidden = await ask("outsider", route, agentId);
      const missing = await ask("outsider", route, randomUUID());
      const seen = await ask("manager", route, agentId);
      expect(hidden, route).toEqual(missing);
      expect(hidden.status, route).toBe(answer === "404" ? 404 : 403);
      expect(seen.status, route).toBe(403);
    }
    // Three requests a route: past the default 5 s on a loaded machine.
  }, 60_000);

  test("the assistant is no agent on any route but its own few, not even to a workspace owner", async () => {
    for (const { route, operationId } of documented()) {
      const answer = await ask("owner", route, assistantId);
      expect(answer.status, route).toBe(
        ASSISTANT_OPERATIONS.has(operationId as never) ? 403 : 404,
      );
    }
  }, 60_000);

  test("a person's own talk with the assistant has every route an agent's has", () => {
    // Its channels and the addresses it is refused are not part of the talk.
    const talk = [...JUDGED_BY_ITSELF].filter(
      (operation) =>
        operation !== "reenableSlackBinding" &&
        operation !== "createEgressAllowRequest",
    );
    expect(talk.filter((id) => !ASSISTANT_OPERATIONS.has(id))).toEqual([]);
  });

  test("what the assistant remembers of a person has the routes to read, change and delete it, and none that moves it", () => {
    const memory = documented()
      .map(({ operationId }) => operationId)
      .filter((id) => /memory/i.test(id))
      .filter((id) => ASSISTANT_OPERATIONS.has(id as never));
    expect(memory.sort()).toEqual([
      "deleteMemoryFileLines",
      "deleteMemoryFiles",
      "editMemoryFile",
      "getMemoryFile",
      "getMemoryFileChange",
      "listMemoryFiles",
      "previewMemoryFiles",
      "revertMemoryFile",
    ]);
  });

  test("a stopped channel of it is turned on by no one who sees neither, as if it were not there", async () => {
    let reached = 0;
    const bindings = createSurfaceBindingService({
      authorization: policy,
      store: {
        endEmergencyStop: async () => {
          reached += 1;
          return { outcome: "not_found" };
        },
      } as never,
      channels: {} as never,
      guests: {} as never,
    });
    const caller = {
      ownerId: workspaceId,
      requestId: randomUUID(),
      subject: { kind: "user", id: outsider, workspace_id: workspaceId },
      actor: { userId: outsider },
    } as never;
    for (const id of [agentId, randomUUID()]) {
      const refused = await bindings
        .reenableSlackBinding(caller, id, randomUUID(), { reason: "checked" })
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "NOT_FOUND" });
    }
    expect(reached).toBe(0);
  });
});

// The routes are mounted here by hand, so the server's order is read from
// source: every feature's are mounted by a function of its own name.
test("the server asks before any agent route", async () => {
  const source = await Bun.file(`${import.meta.dir}/assembly/routes.ts`).text();
  const gate = source.indexOf("refuseUnseenAgents(router, authorization, ");
  expect(gate).toBeGreaterThan(-1);
  const before = source.slice(
    source.indexOf("export function registerRoutes("),
    gate,
  );
  expect(before).not.toMatch(/Routes\(router/);
  expect(source.slice(gate)).toMatch(/\bagentsRoutes\(router/);
});
