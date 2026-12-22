import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_DEFAULT,
  TURN_RAN_LONG_REASON,
  type WorkerCapabilities,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { routineInput } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  claimLaunch,
  partitionedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "../testing/spec-pins.ts";

// What a claim, a turn's delivery and its end do with a repository's
// configuration file.

const CAPABLE: WorkerCapabilities = {
  session_environment: true,
  werft_mcp: true,
};
const publicValue = crypto.randomUUID();

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function sessionWithConfig() {
  const agentReleaseId = await makeFixtureRelease(db);
  const { agentId, workspaceId } = await releaseAgent(db, agentReleaseId);
  // On before the session starts: its policy is read as it began.
  await db
    .update(schema.agents)
    .set({ githubEnabled: true })
    .where(eq(schema.agents.id, agentId));
  await db.insert(schema.githubWorkspaceSettings).values({
    workspaceId,
    ceiling: GITHUB_CEILING_DEFAULT,
    repositoryCeiling: {
      repository_ids: ["sample-app"],
      github_app_repositories: "listed",
    },
  });
  await db
    .insert(schema.catalogRepositories)
    .values({
      id: "sample-app",
      owner: "acme",
      name: "app",
      url: "https://example.invalid/app.git",
      branch: "main",
      source: "seed",
    })
    .onConflictDoNothing();
  await db.insert(schema.repositoryConfigs).values({
    workspaceId,
    repositoryId: "sample-app",
    branch: "main",
    checkedAt: new Date(),
    outcome: "ok",
    headCommit: "c1",
    goodCommit: "c1",
    goodAt: new Date(),
    goodConfig: {
      version: 1,
      tools: {},
      docker: false,
      env: { STAGE: publicValue },
      setup: [{ run: "prepare-the-app", when: ["session_start"] }],
      start: [],
    },
  });
  const ownerId = workspaceId;
  const sessionId = await partitionedSession(db, "config", {
    principal: { ownerId },
    agentReleaseId,
  });
  // Queued before the workspace is set: this keyless caller reaches the
  // session only without one, and a real caller's session has it.
  await sendInput(db, { ownerId }, sessionId, "second input");
  await db
    .update(schema.sessions)
    .set({ workspaceId })
    .where(eq(schema.sessions.id, sessionId));
  return { sessionId };
}

async function lookAroundCause(sessionId: string) {
  const { linkId } = await fixtureSessionThread(db, sessionId);
  const [link] = await db
    .select()
    .from(schema.sessionLinks)
    .where(eq(schema.sessionLinks.id, linkId));
  if (!link) throw new Error("no link");
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(
      { ...link, sessionId },
      {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      },
    ),
  );
  if (typeof routine !== "object" || !("id" in routine))
    throw new Error("no routine");
  await db
    .update(schema.turns)
    .set({ requesterKind: "routine", requesterId: routine.id })
    .where(
      and(eq(schema.turns.sessionId, sessionId), eq(schema.turns.sequence, 1)),
    );
}

async function firstTurn(sessionId: string, capabilities = CAPABLE) {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { claimed, worker } = await claimLaunch(
    db,
    gateway,
    sessionId,
    capabilities,
  );
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  if (!input) throw new Error("no input");
  const finish = (turnId: string) =>
    gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      finalize_key: `${worker.scope.attempt_id}:${turnId}`,
      final_source_sequence: 0,
      terminal: {
        status: "failed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
  return { gateway, worker, claimed, input, finish };
}

const deliveries = () => db.select().from(schema.sessionRepositoryCommands);

test("a person's first turn carries the commands and the claim the values, and silence is recorded once", async () => {
  const { sessionId } = await sessionWithConfig();
  const { gateway, worker, claimed, input, finish } =
    await firstTurn(sessionId);
  expect(claimed.session_environment).toEqual([
    { name: "STAGE", value: publicValue, source: "repository_file" },
  ]);
  expect(input.message).toContain("prepare-the-app");
  expect(input.message).toEndWith("first input");
  await finish(input.turn_id);
  expect(await deliveries()).toMatchObject([
    { outcome: "no_result", canReport: true },
  ]);
  // The same worker's next turn is handed nothing again.
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(next.input?.message).toBe("second input");
});

test("a worker that lacks either capability is not expected to report", async () => {
  const { sessionId } = await sessionWithConfig();
  const { input } = await firstTurn(sessionId, { werft_mcp: true });
  expect(input.message).toContain("prepare-the-app");
  expect(input.message).not.toContain("report_repository_commands");
  expect(await deliveries()).toMatchObject([{ canReport: false }]);
});

test("a turn that stops at a boundary and carries on is not judged", async () => {
  const { sessionId } = await sessionWithConfig();
  const { gateway, worker, input } = await firstTurn(sessionId);
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: input.turn_id,
    finalize_key: `${worker.scope.attempt_id}:${input.turn_id}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: TURN_RAN_LONG_REASON,
      result: null,
      usage: null,
    },
    checkpoint: null,
  });
  expect(await deliveries()).toMatchObject([{ outcome: null }]);
});

test("a look-around turn gets no command and no value, and counts no silent run", async () => {
  const { sessionId } = await sessionWithConfig();
  await lookAroundCause(sessionId);
  const { gateway, worker, claimed, input, finish } =
    await firstTurn(sessionId);
  expect(claimed.session_environment).toBeUndefined();
  expect(input.message).toBe("first input");
  await finish(input.turn_id);
  expect(await deliveries()).toEqual([]);
  // A person who steps in gets them, the values as text: this worker's engine
  // was started without them.
  const next = await gateway.nextInput(worker.principal, worker.scope);
  expect(next.input?.message).toContain("prepare-the-app");
  expect(next.input?.message).toContain(publicValue);
});
