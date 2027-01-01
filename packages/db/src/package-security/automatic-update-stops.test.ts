import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  TURN_WORKER_DRAINED_REASON,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import type {
  Caller,
  PackageSecurityStore,
  WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresGitHubGateStore,
  createPostgresPackageSecurityStore,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { agents, sessions, slackInstallations, turns } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { packagesRepository } from "../testing/package-sessions.ts";
import { newWorkspaceAdmin } from "../testing/people.ts";
import { routineInput } from "../testing/routines.ts";
import {
  AT_REST,
  BY_ROUTINE,
  type Running,
  sessionAtWork,
} from "../testing/session-at-work.ts";
import { sendInput } from "../testing/sessions.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";

// A session that updates packages for a routine, once a person stopped it.

let client: PGlite;
let db: Database;
let store: PackageSecurityStore;
let owner: Caller;
let gateway: WorkerGateway;
let repositoryId: string;
let routineId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresPackageSecurityStore(db);
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
  repositoryId = await packagesRepository(db, `app-${randomUUID()}`);
  const workspaceId = owner.ownerId;
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.workspaceId, workspaceId));
  if (!agent) throw new Error("no agent");
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: `A${installationId.slice(0, 8).toUpperCase()}`,
    teamId: "T0STOPS",
  });
  const input = routineInput(
    { workspaceId, agentId: agent.id, installationId, sessionId: "" },
    { updatesRepositoryId: repositoryId },
  );
  await createPostgresRoutineStore(db).create(input);
  routineId = input.id;
});

const {
  ends,
  goes,
  handed,
  nextWorker,
  noOneSends,
  queued,
  running,
  standing,
  takesTurn,
} = sessionAtWork(() => ({ db, gateway, owner }));

/** A run of the routine at work, in a session of its own as each has. */
async function updating(): Promise<Running> {
  const run = await running();
  await db
    .update(turns)
    .set({ ...BY_ROUTINE, requesterId: routineId })
    .where(eq(turns.sessionId, run.sessionId));
  await store.startedUpdate(run.sessionId, repositoryId);
  return run;
}

const underWay = async () =>
  (await store.updateUnderWay(owner.ownerId, repositoryId)) !== null;

const neverMerges = async ({ sessionId }: Running) =>
  (await createPostgresGitHubGateStore(db).context(sessionId))?.neverMerges;

async function stops({ sessionId, turnId }: Running) {
  const key = randomUUID();
  const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: owner,
    sessionId,
    idempotencyKey: key,
    payloadHash: key,
    targetTurnId: turnId,
  });
  expect(outcome).toBe("accepted");
}

test.each(["its turn ends", "its worker is lost"] as const)(
  "stopped, and %s: it rests and keeps no next run from opening, whose own session does not rest",
  async (how) => {
    const run = await updating();
    expect(await underWay()).toBe(true);
    await stops(run);
    if (how === "its turn ends") await ends(run, TURN_WORKER_DRAINED_REASON);
    else await goes["having lost its lease"](run);
    await noOneSends(run.sessionId, "checks finished");
    expect(await queued(run.sessionId)).toEqual([]);
    expect(await underWay()).toBe(false);

    const next = await updating();
    expect(await underWay()).toBe(true);
    await noOneSends(next.sessionId, "checks finished");
    expect(await queued(next.sessionId)).toEqual(["checks finished"]);
    expect(await queued(run.sessionId)).toEqual([]);
    expect(await neverMerges(next)).toBe(true);
  },
);

test("a person's words take the stopped one on: it is under way again, and still never merges", async () => {
  const run = await updating();
  await stops(run);
  await ends(run);
  expect(await handed(run)).toBeNull();
  expect(await standing(run.sessionId)).toEqual(AT_REST);
  expect(await neverMerges(run)).toBe(true);

  await sendInput(db, owner, run.sessionId, "merge it now");
  expect(await underWay()).toBe(true);
  // The routine's worker takes no person's turn: the next one does.
  expect(await handed(run)).toBeNull();
  await goes["with no word"](run);
  await db
    .update(sessions)
    .set({ restoreRetryAt: null })
    .where(eq(sessions.id, run.sessionId));
  const taken = await takesTurn(await nextWorker(run.sessionId));
  expect(taken.message).toEndWith("merge it now");
  expect(await neverMerges(taken)).toBe(true);
  await ends(taken);
  expect(await underWay()).toBe(false);
});
