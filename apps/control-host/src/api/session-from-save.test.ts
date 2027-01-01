import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, webSessionIdSchema } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  checkpoints,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  memberships,
  sessions,
  turns,
  users,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  type AuthorizationPolicy,
  callerFor,
  createSessionService,
  type SessionService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import {
  allowingPolicy,
  sessionReleases,
  workspaceRelease,
} from "../testing/releases.ts";

const catalog = testCatalog();
const workspaceId = randomUUID();
const person = randomUUID();
const webSession = webSessionIdSchema.parse(randomUUID());

let client: PGlite;
let db: Database;
let releaseId = "";

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ releaseId } = await workspaceRelease(db, { workspaceId }));
  await db.insert(users).values({
    id: person,
    email: `${person}@example.invalid`,
    displayName: "a member",
  });
  await db
    .insert(memberships)
    .values({ workspaceId, userId: person, role: "member" });
}, 60_000);

afterAll(async () => {
  await client?.close();
});

/** May read whatever is asked, and write to nothing. */
const readsOnly: AuthorizationPolicy = {
  authorize: async (input) => ({
    ...(await allowingPolicy.authorize(input)),
    ...(input.action.endsWith(".read") ? {} : { outcome: "deny" as const }),
  }),
};

const serviceUnder = (authorization: AuthorizationPolicy) =>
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

const caller = () =>
  callerFor(
    {
      kind: "user",
      id: person,
      workspace_id: workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
    undefined,
    webSession,
  );

/** A session whose turn 2 ended with nobody knowing how, after its last save. */
async function cutOff(): Promise<string> {
  const { session_id: id } = await serviceUnder(allowingPolicy).createSession(
    caller(),
    {
      idempotencyKey: randomUUID(),
      body: { message: "first", agent_release_id: releaseId },
    } as Parameters<SessionService["createSession"]>[1],
  );
  const [first] = await db
    .update(turns)
    .set({ status: "completed", deliveryStartedAt: new Date() })
    .where(eq(turns.sessionId, id))
    .returning({ id: turns.id });
  await db.insert(checkpoints).values({
    sessionId: id,
    revision: 0,
    manifestRef: `manifests/${id}/0`,
    manifestSha256: "0".repeat(64),
    turnId: first?.id,
  });
  await db.insert(turns).values({
    sessionId: id,
    sequence: 2,
    message: "second",
    status: "outcome_unknown",
    deliveryStartedAt: new Date(),
  });
  await db
    .update(sessions)
    .set({
      admissionState: "recovery_required",
      status: "idle",
      checkpointRevision: 0,
      checkpointCommittedAt: new Date(),
    })
    .where(eq(sessions.id, id));
  return id;
}

const say = (policy: AuthorizationPolicy, id: string) =>
  serviceUnder(policy).appendMessage(caller(), id, {
    idempotencyKey: randomUUID(),
    body: { message: "Go on.", mode: "enqueue" },
  } as Parameters<SessionService["appendMessage"]>[2]);

const stateOf = async (id: string) => {
  const [row] = await db
    .select({
      admission: sessions.admissionState,
      writtenOff: sessions.unsavedTurnSequence,
      revision: sessions.checkpointRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, id));
  const [unknown] = await db
    .select({ status: turns.status })
    .from(turns)
    .where(and(eq(turns.sessionId, id), eq(turns.sequence, 2)));
  return { ...row, turn: unknown?.status };
};

test("one who may only read the session takes it on with no message; one who may write does, and keeps the save and the turn's outcome", async () => {
  const id = await cutOff();
  const waiting = {
    admission: "recovery_required",
    writtenOff: null,
    revision: 0,
    turn: "outcome_unknown",
  } as const;
  await expect(say(readsOnly, id)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(await stateOf(id)).toEqual(waiting);

  await say(allowingPolicy, id);
  expect(await stateOf(id)).toEqual({
    ...waiting,
    admission: "active",
    writtenOff: 2,
  });
});
