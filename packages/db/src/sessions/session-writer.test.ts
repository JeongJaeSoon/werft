import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthorizationAction } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  emptyPermissionPolicy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPermissionStore } from "../access-control/permission-store.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionForks,
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { queuedSession } from "../testing/sessions.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  TEST_MODEL,
} from "../testing/spec-pins.ts";

// The policy decides before these writes open. Each test takes something back
// after that decision, then makes the write: it judges the caller again.

const { memberships, sessionShares, sessionShareTargets, sessions } = schema;

let client: PGlite;
let db: Database;
let workspaceId: string;
let releaseId: string;
let admin: Caller;
/** Outside the agent's team; sees the session because its share names them. */
let member: Caller;
let sessionId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  workspaceId = randomUUID();
  releaseId = await fixtureRelease(db, workspaceId);
  admin = await person(db, workspaceId, "admin");
  const creator = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(creator));
  member = await person(db, workspaceId, "member");
  sessionId = await queuedSession(db, {
    principal: creator,
    agentReleaseId: releaseId,
  });
  await db
    .insert(sessionShares)
    .values({ sessionId, ownerId: workspaceId, workspaceId, scope: "people" });
  await db.insert(sessionShareTargets).values({
    id: randomUUID(),
    sessionId,
    workspaceId,
    userId: idOf(member),
  });
}, 60_000);

const request = () => ({
  sessionId,
  idempotencyKey: randomUUID(),
  payloadHash: "write",
  now: new Date(),
});
const control = (principal: Caller) => ({
  ...request(),
  principal,
  expectedRevision: 0,
  reason: null,
});
const abandon = (
  principal: Caller,
  as: { asWriter?: true; justified?: true },
) =>
  createPostgresSessionControl(db).decideRecoveryAtomic({
    ...request(),
    ...as,
    principal,
    decision: {
      decision: "abandon",
      expected_revision: 0,
      target_turn_id: "1",
      reason: "gave up",
    },
  });

// Each with the answer it gives this session, whose first input waits, to a
// caller who may.
const CONTROLS = {
  stop: [
    "cancelled",
    (by: Caller) =>
      createPostgresSessionStops(db).cancelQueued({
        principal: by,
        sessionId,
        idempotencyKey: randomUUID(),
      }),
  ],
  interrupt: [
    "not_started",
    (by: Caller) =>
      createPostgresTurnInterrupts(db).interruptAtomic({
        ...request(),
        principal: by,
        targetTurnId: "1",
      }),
  ],
  terminate: [
    "accepted",
    (by: Caller) =>
      createPostgresSessionControl(db).terminateAtomic(control(by)),
  ],
  pause: [
    "checkpoint_unavailable",
    (by: Caller) => createPostgresSessionControl(db).pauseAtomic(control(by)),
  ],
  close: [
    "accepted",
    (by: Caller) => createPostgresSessionControl(db).closeAtomic(control(by)),
  ],
  resume: [
    "rejected",
    (by: Caller) => createPostgresSessionControl(db).resumeAtomic(control(by)),
  ],
} as const;
const SUBMITS = {
  "recovery decided by a writer": [
    "turn_not_unknown",
    (by: Caller) => abandon(by, { asWriter: true }),
  ],
  "fork request": [
    "no_checkpoint",
    (by: Caller) =>
      createPostgresSessionForks(db).request({
        asker: { ownerId: by.ownerId, userId: idOf(by) },
        principal: by,
        firstInput: "go on",
        requestKey: randomUUID(),
        sourceSessionId: sessionId,
      }),
  ],
} as const;
const WRITES = [
  ...Object.entries(CONTROLS).map(
    ([name, [allowed, write]]) =>
      [name, "session.control", allowed, write] as const,
  ),
  ...Object.entries(SUBMITS).map(
    ([name, [allowed, write]]) =>
      [name, "session.submit", allowed, write] as const,
  ),
];

function deny(who: Caller, action: AuthorizationAction) {
  return createPostgresPermissionStore(db).replace(acting(admin), {
    revision: 0,
    policy: {
      ...emptyPermissionPolicy(workspaceId),
      assignments: [
        {
          target: { kind: "user", id: idOf(who) },
          roles: [],
          groups: [],
          permissions: [{ action, effect: "deny" }],
        },
      ],
    },
  });
}
const unshare = (scope = "private") =>
  db
    .update(sessionShares)
    .set({ scope })
    .where(eq(sessionShares.sessionId, sessionId));
async function demote(who: Caller) {
  // A workspace keeps one administrator.
  await person(db, workspaceId, "admin");
  await db
    .update(memberships)
    .set({ role: "member" })
    .where(eq(memberships.userId, idOf(who)));
}

async function agentOf(id: string) {
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, id));
  if (!release) throw new Error("no release");
  return release.agentId;
}

async function untouched() {
  const [row] = await db
    .select({
      revision: sessions.revision,
      admission: sessions.admissionState,
      turn: schema.turns.status,
    })
    .from(sessions)
    .innerJoin(schema.turns, eq(schema.turns.sessionId, sessions.id))
    .where(eq(sessions.id, sessionId));
  expect(row).toEqual({ revision: 0, admission: "active", turn: "queued" });
}

test.each(WRITES)(
  "%s: refused once the caller's right is denied, by its own action alone",
  async (_name, action, allowed, write) => {
    await deny(member, action);
    expect(await write(member)).toEqual({ outcome: "actor_inactive" });
    await untouched();
    // The administrator the denial does not name is not refused.
    await unshare("workspace");
    expect(await write(admin)).toMatchObject({ outcome: allowed });
  },
);

test.each(WRITES)(
  "%s: the session is not there once its share no longer names the caller",
  async (_name, _action, allowed, write) => {
    await unshare();
    expect(await write(member)).toEqual({ outcome: "not_found" });
    await untouched();
    await unshare("people");
    expect(await write(member)).toMatchObject({ outcome: allowed });
  },
);

test("losing the agent refuses what submits work, and no control", async () => {
  const row = {
    agentId: await agentOf(releaseId),
    workspaceId,
    scope: "private",
  };
  await db
    .insert(schema.agentUsage)
    .values(row)
    .onConflictDoUpdate({ target: schema.agentUsage.agentId, set: row });
  for (const [, write] of Object.values(SUBMITS)) {
    expect(await write(member)).toEqual({ outcome: "actor_inactive" });
  }
  expect(await CONTROLS.stop[1](member)).toMatchObject({
    outcome: "cancelled",
  });
});

/** Moves the session to a channel; `null` is one no binding tells the kind of. */
async function moveToChannel(kind: "public_channel" | null) {
  const conversationId = randomUUID();
  const channelId = `C0${randomUUID().slice(0, 8).toUpperCase()}`;
  const agentId = await agentOf(releaseId);
  const place = { workspaceId, teamId: "T0WRITER", channelId };
  await db
    .insert(schema.channelContexts)
    .values({ id: randomUUID(), ...place });
  await db.insert(schema.conversations).values({
    id: conversationId,
    agentId,
    kind: "channel",
    ...place,
  });
  if (kind !== null) {
    const installationId = randomUUID();
    await db.insert(schema.slackInstallations).values({
      id: installationId,
      workspaceId,
      appId: `A0${installationId.slice(0, 8)}`,
      teamId: "T0WRITER",
    });
    await db.insert(schema.surfaceBindings).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: channelId,
      surfaceKind: kind,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  await db
    .update(sessions)
    .set({ parentConversationId: conversationId })
    .where(eq(sessions.id, sessionId));
}

// Using the agent, someone goes on with another's session of a public channel
// and stops its running turn. The rest stays with those inside the agent, and
// so does everything where the channel is not known to be public.
test("a public channel's session: whoever may use its agent interrupts it, and controls nothing else", async () => {
  const user = await person(db, workspaceId, "member");
  const inside = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, idOf(inside));
  await unshare("workspace");
  const outcomes = async (by: Caller) => {
    const got: Record<string, string> = {};
    // Each refused write leaves the session as it was; the queued turn is
    // cancelled last.
    for (const name of [
      "interrupt",
      "pause",
      "resume",
      "terminate",
      "close",
      "stop",
    ] as const) {
      got[name] = (await CONTROLS[name][1](by)).outcome;
    }
    got.recover = (await abandon(by, { asWriter: true })).outcome;
    return got;
  };
  const refused = {
    interrupt: "not_found",
    pause: "not_found",
    resume: "not_found",
    terminate: "not_found",
    close: "not_found",
    stop: "not_found",
    recover: "not_found",
  };
  expect(await outcomes(user)).toEqual(refused);
  await moveToChannel(null);
  expect(await outcomes(user)).toEqual(refused);
  await moveToChannel("public_channel");
  const narrow = (scope: string) =>
    db
      .update(schema.agentUsage)
      .set({ scope })
      .where(eq(schema.agentUsage.workspaceId, workspaceId));
  await db
    .insert(schema.agentUsage)
    .values({
      agentId: await agentOf(releaseId),
      workspaceId,
      scope: "private",
    })
    .onConflictDoNothing();
  // Narrowed since the policy decided.
  await narrow("private");
  expect(await outcomes(user)).toEqual(refused);
  await narrow("workspace");
  for (const scope of ["people", "private"]) {
    await unshare(scope);
    expect(await outcomes(user)).toEqual(refused);
  }
  await unshare("workspace");
  await untouched();
  expect(await outcomes(user)).toEqual({
    ...refused,
    interrupt: "not_started",
    stop: "cancelled",
  });
  expect(await CONTROLS.terminate[1](inside)).toMatchObject({
    outcome: "accepted",
  });
});

test("a recovery decided as the operator needs the role that recovers, now", async () => {
  await unshare("workspace");
  expect(await abandon(admin, {})).toMatchObject({
    outcome: "turn_not_unknown",
  });
  await demote(admin);
  expect(await abandon(admin, {})).toEqual({ outcome: "actor_inactive" });
});

test("a reason takes a manager past the share, but not past a private channel or a demotion", async () => {
  await unshare();
  const stop = (reason?: string) =>
    createPostgresSessionControl(db).terminateAtomic({
      ...control(admin),
      ...(reason === undefined ? {} : { adminReason: reason }),
    });
  expect(await stop()).toEqual({ outcome: "not_found" });
  expect(await abandon(admin, { justified: true })).toMatchObject({
    outcome: "turn_not_unknown",
  });
  // Made in a private channel, whose door no reason opens.
  const conversationId = randomUUID();
  const place = { workspaceId, teamId: "T0DOOR", channelId: "C0DOOR" };
  await db
    .insert(schema.channelContexts)
    .values({ id: randomUUID(), ...place });
  await db.insert(schema.conversations).values({
    id: conversationId,
    agentId: await agentOf(releaseId),
    kind: "channel",
    ...place,
  });
  const madeIn = (parentConversationId: string | null) =>
    db
      .update(sessions)
      .set({ parentConversationId })
      .where(eq(sessions.id, sessionId));
  await madeIn(conversationId);
  expect(await stop("leaked")).toEqual({ outcome: "not_found" });
  await madeIn(null);
  await demote(admin);
  expect(await stop("leaked")).toEqual({ outcome: "actor_inactive" });
  expect(await abandon(admin, { justified: true })).toEqual({
    outcome: "actor_inactive",
  });
  await untouched();
});

test("an agent's key controls no other agent's session", async () => {
  const other = await makeFixtureRelease(db, { workspaceId });
  const id = randomUUID();
  await db.insert(schema.apiKeys).values({
    id,
    keyHash: Buffer.from(randomUUID()),
    ownerId: workspaceId,
    workspaceId,
    kind: "agent",
    scopes: ["sessions:control"],
    agentId: await agentOf(other),
  });
  const key = callerFor(
    {
      kind: "api_key",
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:control"],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: null },
  );
  await unshare("workspace");
  expect(await CONTROLS.stop[1](key)).toEqual({ outcome: "actor_inactive" });
});

test("a fork opens nothing once its asker no longer sees the source session", async () => {
  const forkId = randomUUID();
  await joinFixtureTeam(db, workspaceId, idOf(member));
  await db.insert(schema.sessionForks).values({
    id: forkId,
    ownerId: workspaceId,
    requestKey: forkId,
    sourceSessionId: sessionId,
    sourceRevision: 0,
    sourceManifestRef: "manifest.json",
    sourceManifestSha256: "a".repeat(64),
    sourceManifestVersion: "v0",
    firstInput: "go on",
    requestedBy: idOf(member),
  });
  const open = () =>
    createSessionUnitOfWorkWithoutSurface(db).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal: member,
      idempotencyKey: randomUUID(),
      payloadHash: forkId,
      agentReleaseId: releaseId,
      model: TEST_MODEL,
      repository: "none",
      message: "go on",
      fork: { id: forkId },
    });
  // Still being copied, which only someone who sees the source is told.
  expect(await open()).toEqual({
    outcome: "fork_not_copied",
    status: "requested",
  });
  await unshare();
  expect(await open()).toEqual({ outcome: "fork_not_copied", status: null });
});
