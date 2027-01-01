import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ClaimedRoutine, RoutineRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  receipts,
  routines,
  sessions,
  slackInstallations,
  turns,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";

// Who a workspace MCP call of a session is recorded as: the actor and the
// routine of the turn that is running.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let serverId: string;
let attemptId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  attemptId = crypto.randomUUID();
  serverId = crypto.randomUUID();
  const adminId = await person();
  const url = "https://tracker.example.com/mcp";
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: world.workspaceId,
    name: "tracker",
    url,
    authKind: "bearer",
    toolDefault: "allow_all",
    tools: [{ name: "create", description: null }],
  });
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: "workspace",
    state: "active",
    generation: 1,
    connectedByUserId: adminId,
    connectedAt: new Date(),
  });
  await db
    .update(sessions)
    .set({
      workspaceId: world.workspaceId,
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "tracker",
            url,
            tools: ["mcp__tracker__create"],
          },
        ],
      },
    })
    .where(eq(sessions.id, world.sessionId));
}, 60_000);

afterEach(async () => {
  await client.close();
});

const startDue = ({ routine }: ClaimedRoutine) => ({
  start: routine.nextRunAt ?? Date.now(),
  skipped: null,
  nextRunAt: (routine.nextRunAt ?? Date.now()) + 86_400_000,
});

/** A routine of the agent (the world's unless told), with a run on the world's session at turn 1. */
async function routineRun(
  agentId = world.agentId,
): Promise<{ routine: RoutineRecord; runId: string }> {
  const store = createPostgresRoutineStore(db);
  const routine = await store.create(routineInput(world, { agentId }));
  const claim = await store.claim(startDue, { routineId: routine.id });
  if (claim?.run == null) throw new Error("no run");
  await store.attachRunSession(claim.run.id, {
    sessionId: world.sessionId,
    sessionTokensAtStart: 0,
    turnSequence: 1,
    noticeTs: null,
  });
  return { routine, runId: claim.run.id };
}

test("reads the opening routine and hides deleted routine details", async () => {
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world),
  );
  const reader = createPostgresSessionReader(db);
  await db
    .update(sessions)
    .set({ ownerId: world.workspaceId })
    .where(eq(sessions.id, world.sessionId));
  expect(
    (await reader.getSession(world.workspaceId, world.sessionId))
      ?.startingRoutine,
  ).toBeUndefined();

  await db
    .update(sessions)
    .set({ requesterKind: "routine", requesterId: routine.id })
    .where(eq(sessions.id, world.sessionId));
  expect(
    (await reader.getSession(world.workspaceId, world.sessionId))
      ?.startingRoutine,
  ).toMatchObject({
    id: routine.id,
    name: routine.name,
    scheduleText: "Daily at 09:00 (Asia/Seoul)",
    schedule: { kind: "daily", time: "09:00" },
    timeZone: "Asia/Seoul",
  });

  await db
    .update(routines)
    .set({ state: "deleted", deletedAt: new Date(), nextRunAt: null })
    .where(eq(routines.id, routine.id));
  expect(
    (await reader.getSession(world.workspaceId, world.sessionId))
      ?.startingRoutine,
  ).toMatchObject({ id: routine.id, deleted: true });
});

test("a routine's turn reads that routine, deleted or not, none from another workspace", async () => {
  const routine = await createPostgresRoutineStore(db).create(
    routineInput(world),
  );
  const reader = createPostgresSessionReader(db);
  await db
    .update(sessions)
    .set({ ownerId: world.workspaceId })
    .where(eq(sessions.id, world.sessionId));
  await runs(1, { kind: "routine", id: routine.id });
  await runs(2, { kind: "user", id: await person() });
  const read = async () => {
    const page = await reader.listTurns(world.workspaceId, world.sessionId, {
      limit: 10,
    });
    const one = await reader.getTurn(world.workspaceId, world.sessionId, "1");
    return [...(page?.items ?? []), one].map((turn) => turn?.startingRoutine);
  };
  const opening = { id: routine.id, name: routine.name, deleted: false };
  expect(await read()).toMatchObject([opening, undefined, opening]);

  // Left unchecked instead of making a second workspace and its install.
  await client.exec("SET session_replication_role = replica");
  await db
    .update(routines)
    .set({ workspaceId: crypto.randomUUID() })
    .where(eq(routines.id, routine.id));
  await client.exec("SET session_replication_role = DEFAULT");
  expect(await read()).toEqual([null, undefined, null]);

  await db
    .update(routines)
    .set({
      workspaceId: world.workspaceId,
      state: "deleted",
      deletedAt: new Date(),
      nextRunAt: null,
    })
    .where(eq(routines.id, routine.id));
  const gone = { ...opening, deleted: true };
  expect(await read()).toMatchObject([gone, undefined, gone]);
});

test("list and detail withhold a starting routine from another workspace", async () => {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "foreign", name: "Foreign" });
  const agentId = await fixtureAgent(db, {
    id: crypto.randomUUID(),
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: "foreign-agent",
    name: "Foreign agent",
  });
  const installationId = crypto.randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: "AFOREIGN",
    teamId: "TFOREIGN",
  });
  const routine = await createPostgresRoutineStore(db).create(
    routineInput({ ...world, workspaceId, agentId, installationId }),
  );
  const userId = await person();
  await db
    .update(sessions)
    .set({
      ownerId: world.workspaceId,
      createdByUserId: userId,
      requesterKind: "routine",
      requesterId: routine.id,
    })
    .where(eq(sessions.id, world.sessionId));

  const reader = createPostgresSessionReader(db);
  const viewer = { userId, apiKeyId: null, agentIds: [] };
  expect(
    await reader.getSession(world.workspaceId, world.sessionId, viewer),
  ).toMatchObject({ id: world.sessionId, startingRoutine: null });
  const page = await reader.listSessions(
    world.workspaceId,
    { limit: 10 },
    viewer,
  );
  expect(page.items).toMatchObject([
    { id: world.sessionId, startingRoutine: null },
  ]);
});

async function person(): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insert(users)
    .values({ id, email: `${id}@x`, displayName: "A person" });
  return id;
}

async function startedBy(createdByUserId: string | null) {
  await db
    .update(sessions)
    .set({ createdByUserId, createdByApiKeyId: null })
    .where(eq(sessions.id, world.sessionId));
}

/** Ends whatever runs, leaving the session between turns. */
const turnsEnd = () =>
  db
    .update(turns)
    .set({ status: "completed" })
    .where(
      and(eq(turns.sessionId, world.sessionId), eq(turns.status, "running")),
    );

/** Ends whatever runs and runs the turn at `sequence`, asked by `requester`. */
async function runs(
  sequence: number,
  requester: { kind: string; id: string },
): Promise<void> {
  await turnsEnd();
  const running = {
    status: "running" as const,
    attemptId,
    startedAt: new Date(),
    requesterKind: requester.kind,
    requesterId: requester.id,
  };
  await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      ...running,
    })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: running,
    });
}

const state = async () => {
  const read = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId: world.sessionId,
    attemptId,
    server: "tracker",
  });
  if (read === null) throw new Error("no state");
  return read;
};

/** What the running turn's record would name. */
const named = async () => {
  const { turnId, actor, routine } = await state();
  return { turnId, actor, routine };
};

const installation = () => ({
  principal: { kind: "installation" as const, id: world.installationId },
  actor_user_id: null,
  agent_id: world.agentId,
});

const asPerson = (id: string) => ({
  principal: { kind: "user" as const, id },
  actor_user_id: id,
  agent_id: world.agentId,
});

const agentTurn = () => ({ kind: "agent", id: world.agentId });

describe("a look-around run's turn", () => {
  test("may call only the tools the server marked read-only, whatever an owner allowed, for as long as its worker lasts; a person's turn on a new worker may call the rest; an owner's block stays the owner's", async () => {
    const listedAt = new Date();
    await db
      .update(workspaceMcpServers)
      .set({
        tools: [
          { name: "create", description: null },
          { name: "delete", description: null },
          { name: "list", description: null },
        ],
        toolsReadOnly: ["list"],
        toolsReadAt: listedAt,
        toolsHintsReadAt: listedAt,
        toolChoices: { create: "allow" },
      })
      .where(eq(workspaceMcpServers.id, serverId));
    await db
      .update(sessions)
      .set({
        workspaceMcpStart: {
          servers: [
            {
              id: serverId,
              name: "tracker",
              url: "https://tracker.example.com/mcp",
              tools: [
                "mcp__tracker__create",
                "mcp__tracker__delete",
                "mcp__tracker__list",
              ],
            },
          ],
        },
      })
      .where(eq(sessions.id, world.sessionId));
    // An owner blocks a tool the session started with.
    await db
      .update(workspaceMcpServers)
      .set({ toolChoices: { create: "allow", delete: "block" } })
      .where(eq(workspaceMcpServers.id, serverId));
    const lookAround = await createPostgresRoutineStore(db).create(
      routineInput(world, {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      }),
    );
    const readsOnly = {
      tools: ["mcp__tracker__list"],
      toolBlocks: {
        mcp__tracker__create: "look_around",
        mcp__tracker__delete: "admin",
      },
    };

    await runs(1, { kind: "routine", id: lookAround.id });
    expect(await state()).toMatchObject(readsOnly);
    // The engine answers between turns, carrying on the turn that ended.
    await turnsEnd();
    expect(await state()).toMatchObject(readsOnly);
    await runs(2, agentTurn());
    expect(await state()).toMatchObject(readsOnly);
    // A person's turn on the worker that stayed, and between turns after it.
    await runs(3, { kind: "user", id: await person() });
    expect(await state()).toMatchObject({ turnId: "3", ...readsOnly });
    await turnsEnd();
    expect(await state()).toMatchObject(readsOnly);

    attemptId = crypto.randomUUID();
    await runs(4, { kind: "user", id: await person() });
    const persons = {
      tools: ["mcp__tracker__create", "mcp__tracker__list"],
      toolBlocks: { mcp__tracker__delete: "admin" },
    };
    expect(await state()).toMatchObject(persons);
    await turnsEnd();
    expect(await state()).toMatchObject(persons);
  });
});

describe("a turn a comment on GitHub asked for", () => {
  /** The server at `url`, with a tool that reads and one that writes. */
  async function servedAt(url: string) {
    const readAt = new Date();
    await db
      .update(workspaceMcpServers)
      .set({
        url,
        tools: [
          { name: "create", description: null },
          { name: "list", description: null },
        ],
        toolsReadOnly: ["list"],
        toolsReadAt: readAt,
        toolsHintsReadAt: readAt,
      })
      .where(eq(workspaceMcpServers.id, serverId));
    const tools = ["mcp__tracker__create", "mcp__tracker__list"];
    await db
      .update(sessions)
      .set({
        workspaceMcpStart: {
          servers: [{ id: serverId, name: "tracker", url, tools }],
        },
      })
      .where(eq(sessions.id, world.sessionId));
  }
  const asked = (sequence: number) =>
    db
      .update(turns)
      .set({
        requesterAuth: {
          method: "github_mention",
          root: { mention_id: crypto.randomUUID() },
        },
      } as never)
      .where(
        and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
      );
  const both = {
    tools: ["mcp__tracker__create", "mcp__tracker__list"],
    toolBlocks: {},
  };

  test("[보안] writes nothing with GitHub's own server, and reads with it; a person's turn after it writes", async () => {
    await servedAt("https://api.githubcopilot.com/mcp/");
    const readsOnly = {
      tools: ["mcp__tracker__list"],
      toolBlocks: { mcp__tracker__create: "github_comment" },
    };
    await runs(1, agentTurn());
    await asked(1);
    expect(await state()).toMatchObject(readsOnly);
    // The engine answers between turns, carrying on the turn that ended.
    await turnsEnd();
    expect(await state()).toMatchObject(readsOnly);
    await runs(2, { kind: "user", id: await person() });
    expect(await state()).toMatchObject(both);
  });

  test("writes with any other server as before", async () => {
    await servedAt("https://tracker.example.com/mcp");
    await runs(1, agentTurn());
    await asked(1);
    expect(await state()).toMatchObject(both);
  });
});

describe("whom a workspace MCP call is recorded as", () => {
  test("in a person's thread, a routine's turn and then the person's, each with the agent's own turn after it", async () => {
    const { routine, runId } = await routineRun();
    const starter = await person();
    await startedBy(starter);
    const routineTurn = {
      actor: installation(),
      routine: { routine_id: routine.id, routine_run_id: runId },
    };
    const personTurn = { actor: asPerson(starter), routine: null };

    await runs(1, { kind: "routine", id: routine.id });
    expect(await named()).toEqual({ turnId: "1", ...routineTurn });
    await runs(2, agentTurn());
    expect(await named()).toEqual({ turnId: "2", ...routineTurn });
    await runs(3, { kind: "user", id: starter });
    expect(await named()).toEqual({ turnId: "3", ...personTurn });
    await runs(4, agentTurn());
    expect(await named()).toEqual({ turnId: "4", ...personTurn });
  });

  test("in a session a person started, another person's turn and the agent's own after it are the speaker's", async () => {
    await startedBy(await person());
    const speaker = await person();
    const personTurn = { actor: asPerson(speaker), routine: null };

    await runs(1, { kind: "user", id: speaker });
    expect(await named()).toEqual({ turnId: "1", ...personTurn });
    await runs(2, agentTurn());
    expect(await named()).toEqual({ turnId: "2", ...personTurn });
  });

  test("in a session a routine opened, a person's turn and the agent's own after it are that person's", async () => {
    await routineRun();
    await startedBy(null);
    const sender = await person();
    const personTurn = { actor: asPerson(sender), routine: null };

    await runs(2, { kind: "user", id: sender });
    expect(await named()).toEqual({ turnId: "2", ...personTurn });
    await runs(3, agentTurn());
    expect(await named()).toEqual({ turnId: "3", ...personTurn });
  });

  test("an API key's or a Slack bot's turn after a run names the routine, as the session's opener", async () => {
    const { routine, runId } = await routineRun();
    const starter = await person();
    const ran = { routine_id: routine.id, routine_run_id: runId };
    for (const [sequence, kind] of [
      [2, "api_key"],
      [3, "slack_bot"],
    ] as const) {
      await runs(sequence, { kind, id: crypto.randomUUID() });
      await startedBy(starter);
      expect(await state()).toMatchObject({
        actor: asPerson(starter),
        routine: ran,
      });
      await startedBy(null);
      expect(await state()).toMatchObject({
        actor: installation(),
        routine: ran,
      });
    }
  });

  test("between turns the session's opener is named, and no routine", async () => {
    await routineRun();
    await startedBy(null);
    expect(await named()).toEqual({
      turnId: null,
      actor: installation(),
      routine: null,
    });
    const starter = await person();
    await startedBy(starter);
    expect(await named()).toEqual({
      turnId: null,
      actor: asPerson(starter),
      routine: null,
    });
  });

  test("a turn of another agent's routine names neither a routine nor anyone", async () => {
    await routineRun();
    await startedBy(await person());
    const foreign = await routineRun(
      await fixtureAgent(db, {
        id: crypto.randomUUID(),
        workspaceId: world.workspaceId,
        managingTeamId: await fixtureTeam(db, world.workspaceId),
        slug: "other",
        name: "other",
      }),
    );
    await runs(1, { kind: "routine", id: foreign.routine.id });
    expect(await state()).toMatchObject({ actor: null, routine: null });
  });

  test("a routine's call leaves a receipt as its installation that names the run; a person's names none", async () => {
    const { routine, runId } = await routineRun();
    const starter = await person();
    await startedBy(starter);
    const [session] = await db
      .select({
        leaseEpoch: sessions.leaseEpoch,
        executionGeneration: sessions.executionGeneration,
        authRevision: sessions.authRevision,
      })
      .from(sessions)
      .where(eq(sessions.id, world.sessionId));
    if (session === undefined) throw new Error("no session");
    await db.insert(attempts).values({
      id: attemptId,
      sessionId: world.sessionId,
      executionId: `exec-${attemptId}`,
      ...session,
      state: "running",
      leaseExpiresAt: new Date(Date.now() + 3_600_000),
    });
    const call = async () => {
      const read = await state();
      const id = crypto.randomUUID();
      const outcome = await createPostgresWorkspaceMcpEgressStore(
        db,
      ).recordCall({
        id,
        ownerId: read.ownerId,
        sessionId: world.sessionId,
        turnId: read.turnId,
        actor: read.actor,
        result: {
          attempt_id: attemptId,
          agent_id: read.agentId,
          release_id: read.releaseId,
          server_id: "tracker",
          workspace_server_id: serverId,
          connection_generation: 1,
          connection_owner: "workspace",
          connection_auth_kind: "bearer",
          tool: "create",
          place: read.answersIn,
          ...read.routine,
        },
      });
      expect(outcome).toBe("recorded");
      const [row] = await db
        .select({ result: receipts.result, actor: receipts.actor })
        .from(receipts)
        .where(eq(receipts.id, id));
      return row;
    };

    await runs(1, { kind: "routine", id: routine.id });
    const routineCall = await call();
    expect(routineCall?.actor).toEqual(installation());
    expect(routineCall?.result).toMatchObject({
      routine_id: routine.id,
      routine_run_id: runId,
    });
    await runs(2, { kind: "user", id: starter });
    const personCall = await call();
    expect(personCall?.actor).toEqual(asPerson(starter));
    expect(personCall?.result).not.toHaveProperty("routine_id");
    expect(personCall?.result).not.toHaveProperty("routine_run_id");
  });
});
