import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  agentReleases,
  agents,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  memberships,
  memberTeamMembers,
  sessionShares,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createSessionService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  allowingPolicy,
  sessionReleases,
  workspaceRelease,
} from "../testing/releases.ts";
import { wireAuthorization } from "../wiring/authorization.ts";

// A session opened from a Slack thread for its requester alone has no link to
// the thread. Its requester goes on with it on the web; nobody else reaches it.

const catalog = testCatalog({ repositories: {} });
const workspaceId = randomUUID();
const requester = randomUUID();
const other = randomUUID();
const admin = randomUUID();

let client: PGlite;
let db: Database;
let releaseId = "";
let agentId = "";

const serviceWith = (authorization: AuthorizationPolicy) =>
  createSessionService({
    place: { observe: async () => {} },
    limits: {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    authorization,
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog,
    releases: sessionReleases(db, catalog),
  });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ releaseId } = await workspaceRelease(db, { workspaceId }));
  const [release] = await db
    .select({ agentId: agentReleases.agentId, team: agents.managingTeamId })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, releaseId));
  agentId = release?.agentId as string;
  for (const [id, role] of [
    [requester, "member"],
    [other, "member"],
    [admin, "owner"],
  ] as const) {
    await db.insert(users).values({
      id,
      email: `${id}@example.invalid`,
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId: id, role });
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId,
      role: "manager",
      teamId: release?.team as string,
      userId: id,
    });
  }
}, 60_000);

afterAll(async () => {
  await client?.close();
});

const onWeb = (id: string, role: "member" | "owner" = "member") =>
  callerFor(
    {
      kind: "user",
      id,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );

/** The agent's Slack installation speaking for the requester. */
const inSlack = (): Caller => {
  const principal = { kind: "installation" as const, id: randomUUID() };
  return {
    ownerId: workspaceId,
    actor: { principal, userId: requester, workspaceId, apiKeyId: null },
    subject: {
      principal: {
        ...principal,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: [],
      },
      actor_user_id: requester,
      surface: { kind: "slack", channel_id: "C0OPS", agent_id: agentId },
    } as Caller["subject"],
    requestId: randomUUID(),
  };
};

test("its requester reads it and goes on with it on the web, and nobody else, an owner included, finds it", async () => {
  const { session_id: id } = await serviceWith(allowingPolicy).createSession(
    inSlack(),
    {
      idempotencyKey: randomUUID(),
      shareScope: "private",
      body: { agent_release_id: releaseId, message: "Find a free hour." },
    } as Parameters<ReturnType<typeof serviceWith>["createSession"]>[1],
  );
  const [share] = await db
    .select({ scope: sessionShares.scope })
    .from(sessionShares)
    .where(eq(sessionShares.sessionId, id));
  expect(share?.scope).toBe("private");

  const { authorization } = wireAuthorization({
    db,
    apiUrl: "http://slack.invalid/api/",
    fetch: (async () => {
      throw new Error("Slack is not asked");
    }) as unknown as typeof fetch,
    appStore: {} as never,
    secrets: () => ({}) as never,
    logger: new StructuredLogger({ sinks: [new MemoryLogSink()] }),
  });
  const service = serviceWith(authorization);
  const say = (caller: Caller, message: string) =>
    service.appendMessage(caller, id, {
      idempotencyKey: randomUUID(),
      body: { message, mode: "enqueue" },
    });

  const detail = await service.getSession(onWeb(requester), id);
  expect(detail.available_actions).toContain("message");
  await say(onWeb(requester), "Leave the interview out.");
  for (const caller of [onWeb(other), onWeb(admin, "owner")]) {
    await expect(service.getSession(caller, id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(say(caller, "And mine?")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  }
  expect(
    await db
      .select({ message: turns.message, by: turns.requesterId })
      .from(turns)
      .where(eq(turns.sessionId, id))
      .orderBy(asc(turns.sequence)),
  ).toEqual([
    { message: "Find a free hour.", by: requester },
    { message: "Leave the interview out.", by: requester },
  ]);
}, 30_000);
