import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { SessionScope } from "@werft-ai/contracts";
import {
  type IdentityReader,
  type Principal,
  SecretKey,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  consumePasswordReset,
  issueOperatorPasswordReset,
  issuePasswordReset,
} from "./access-control/identity.ts";
import { createDatabaseIdentityReader } from "./access-control/identity-reader.ts";
import {
  createPostgresAccessEnds,
  createPostgresInviteStore,
  createPostgresMemberStore,
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agents,
  apiKeys,
  attempts,
  controlIntents,
  memberships,
  passwordResets,
  receipts,
  sessionShares,
  sessions,
  turns,
  unassignedSessions,
  users,
  webSessions,
  workspaces,
} from "./schema.ts";
import { reconcileExpiredLeases } from "./sessions/lease-reconcile.ts";
import { mcpServer, mcpSignIn, slackLink } from "./testing/departing-member.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam, joinFixtureTeam } from "./testing/fixture-team.ts";
import { FOLLOW_UP_TEAM } from "./testing/follow-ups.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import {
  confirmExecutionGone,
  planLaunchFor,
  TEST_QUEUE,
  waitingIds,
} from "./testing/launches.ts";
import { memberManageAllow } from "./testing/member-manage-allow.ts";
import { acting, idOf, person } from "./testing/people.ts";
import { listenForWakes } from "./testing/session-wakes.ts";
import {
  claimLaunch,
  receiptRow as readReceipt,
  sessionRow as readSession,
} from "./testing/sessions.ts";
import {
  fixtureRelease,
  releaseSpecColumns,
  sampleAppSessionCatalog,
  TEST_CONNECTION_ID,
  TEST_MODEL,
} from "./testing/spec-pins.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const ALL_SCOPES: SessionScope[] = [
  "sessions:read",
  "sessions:write",
  "sessions:approve",
  "sessions:control",
  "sessions:recover",
];

type Reread = Parameters<IdentityReader["reread"]>[0];

integration("members, identity and takeover on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "members_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  async function member(workspaceId: string, role: "owner" | "member") {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return userId;
  }

  async function webSession(userId: string) {
    const id = randomUUID();
    await db.insert(webSessions).values({
      id,
      userId,
      tokenHash: new TextEncoder().encode(id),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return id;
  }

  // An agent key starts sessions only on its agent's release.
  const releaseOfKey = new Map<string, string>();
  async function key(
    workspaceId: string,
    options: {
      createdBy?: string;
      expiresAt?: Date;
      scopes?: SessionScope[];
    } = {},
  ) {
    const id = randomUUID();
    // Without a person, the key is an agent's: no key reaches a workspace.
    const agentId = options.createdBy === undefined ? randomUUID() : null;
    if (agentId !== null) {
      await fixtureAgent(db, {
        id: agentId,
        workspaceId,
        managingTeamId: await fixtureTeam(db, workspaceId),
        slug: agentId,
        name: "bot",
      });
      const versionId = randomUUID();
      await db.insert(schema.agentVersions).values({
        id: versionId,
        agentId,
        versionNo: 1,
        card: {},
        contentSha256: "a".repeat(64),
      });
      const releaseId = `rel-${randomUUID()}`;
      await db.insert(schema.agentReleases).values({
        id: releaseId,
        agentId,
        versionId,
        cardSha256: "a".repeat(64),
        connectionId: TEST_CONNECTION_ID,
        ...releaseSpecColumns(),
        runtimeConfigSnapshot: {},
        effectiveTools: [],
      });
      await db
        .update(agents)
        .set({ activeReleaseId: releaseId, activationRevision: 0 })
        .where(eq(agents.id, agentId));
      releaseOfKey.set(id, releaseId);
    }
    await db.insert(apiKeys).values({
      id,
      keyHash: new TextEncoder().encode(id),
      ownerId: workspaceId,
      workspaceId,
      scopes: options.scopes ?? ALL_SCOPES,
      ...(agentId === null
        ? { kind: "personal", createdByUserId: options.createdBy }
        : { kind: "agent", agentId }),
      ...(options.expiresAt === undefined
        ? {}
        : { expiresAt: options.expiresAt }),
    });
    return id;
  }

  const reader = () => createDatabaseIdentityReader(db);
  const userSubject = (userId: string, workspaceId: string): Reread =>
    ({
      principal: {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: ALL_SCOPES,
      },
    }) as Reread;
  const keySubject = (keyId: string, workspaceId: string): Reread =>
    ({
      principal: {
        kind: "api_key",
        id: keyId,
        owner_id: workspaceId,
        workspace_id: workspaceId,
        scopes: ALL_SCOPES,
      },
    }) as Reread;

  function asUser(workspaceId: string, userId: string): Principal {
    return {
      ownerId: workspaceId,
      actor: {
        principal: { kind: "user", id: userId },
        userId,
        workspaceId,
        apiKeyId: null,
      },
    };
  }

  function asKey(workspaceId: string, keyId: string, userId: string | null) {
    return {
      ownerId: workspaceId,
      actor: {
        principal: { kind: "api_key" as const, id: keyId },
        userId,
        workspaceId,
        apiKeyId: keyId,
      },
    };
  }

  async function createSession(principal: Principal, agentReleaseId?: string) {
    // Only those inside an agent start it.
    const starter = principal.actor?.userId;
    if (starter) await joinFixtureTeam(db, principal.ownerId, starter);
    const result = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      agentReleaseId: await fixtureRelease(db, principal.ownerId),
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "first input",
      ...(agentReleaseId ? { agentReleaseId } : {}),
    });
    if (result.outcome !== "accepted") throw new Error(result.outcome);
    return result.response;
  }

  /** A session only its creator reaches: disabling them freezes it. */
  async function createPrivateSession(principal: Principal) {
    const created = await createSession(principal);
    const { workspaceId } = await readSession(db, created.session_id);
    if (!workspaceId) throw new Error("no workspace");
    await db.insert(sessionShares).values({
      sessionId: created.session_id,
      ownerId: principal.ownerId,
      workspaceId,
      scope: "private",
    });
    return created;
  }

  function append(principal: Principal, sessionId: string) {
    return createPostgresSessionUnitOfWork(db).appendInputAtomic({
      limits: { storageLimitBytes: 1e15 },
      principal,
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
      message: "next input",
    });
  }

  const sessionRow = (id: string) => readSession(db, id);
  const receiptRow = (id: string) => readReceipt(db, id);

  // Authorization reads the membership before the write transaction opens;
  // an offboarding that commits in between must not let the write through.
  async function offboardingInFlight(ws: string, userId: string) {
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE workspace_id = $1 AND user_id = $2",
      [ws, userId],
    );
    return async () => {
      await client.query(
        "UPDATE sessions SET takeover_required_at = now() WHERE workspace_id = $1 AND created_by_user_id = $2",
        [ws, userId],
      );
      await client.query("COMMIT");
      client.release();
    };
  }

  async function lockWaiter() {
    for (let i = 0; i < 200; i += 1) {
      const { rows } = await pool.query<{ waiting: string }>(
        "SELECT count(*)::text AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if (Number(rows[0]?.waiting) >= 1) return;
      await Bun.sleep(10);
    }
    throw new Error("the write never waited on the membership");
  }

  function setAccess(
    workspaceId: string,
    actingUserId: string,
    userId: string,
    change: {
      scope?: "membership" | "account";
      disabled?: boolean;
      reason?: string | null;
    } = {},
  ) {
    return createPostgresMemberStore(db).setAccess({
      decision: memberManageAllow({ workspaceId, actorUserId: actingUserId }),
      actor: {
        principal: { ...asUser(workspaceId, actingUserId), requestId: "req-1" },
        workspaceId,
        userId: actingUserId,
      },
      userId,
      scope: change.scope ?? "membership",
      disabled: change.disabled ?? true,
      reason: change.reason ?? null,
      receiptId: randomUUID(),
    });
  }

  // Offboarding as a fresh owner of the workspace.
  async function offboardBy(workspaceId: string, userId: string) {
    return setAccess(workspaceId, await member(workspaceId, "owner"), userId);
  }

  async function membershipDisabledAt(ws: string, userId: string) {
    const [row] = await db
      .select({ disabledAt: memberships.disabledAt })
      .from(memberships)
      .where(
        and(eq(memberships.workspaceId, ws), eq(memberships.userId, userId)),
      );
    return row?.disabledAt;
  }

  async function cookieRevoked(id: string) {
    const [row] = await db
      .select({ revokedAt: webSessions.revokedAt })
      .from(webSessions)
      .where(eq(webSessions.id, id));
    return row?.revokedAt !== null;
  }

  describe("who acts is recorded", () => {
    test("a cookie caller is the session's requester, the turn's actor and the receipt's", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const created = await createSession(asUser(ws, owner));
      const row = await sessionRow(created.session_id);
      expect(row.workspaceId).toBe(ws);
      expect(row.createdByUserId).toBe(owner);
      expect(row.createdByApiKeyId).toBeNull();
      const [turn] = await db
        .select({ actorId: turns.actorId })
        .from(turns)
        .where(eq(turns.sessionId, created.session_id));
      expect(turn?.actorId).toBe(owner);
      expect((await receiptRow(created.receipt_id)).actor).toEqual({
        principal: { kind: "user", id: owner },
        actor_user_id: owner,
        agent_id: null,
      });
    });

    test("an agent key records only the key; a personal key also its person", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const service = await key(ws);
      const personal = await key(ws, { createdBy: owner });

      const byService = await createSession(
        asKey(ws, service, null),
        releaseOfKey.get(service),
      );
      const serviceRow = await sessionRow(byService.session_id);
      expect(serviceRow.createdByApiKeyId).toBe(service);
      expect(serviceRow.createdByUserId).toBeNull();
      expect((await receiptRow(byService.receipt_id)).actor).toEqual({
        principal: { kind: "api_key", id: service },
        actor_user_id: null,
        agent_id: null,
      });

      const byPersonal = await createSession(asKey(ws, personal, owner));
      const personalRow = await sessionRow(byPersonal.session_id);
      expect(personalRow.createdByApiKeyId).toBe(personal);
      expect(personalRow.createdByUserId).toBe(owner);
    });

    test("a caller with no actor, as before, writes none", async () => {
      const ownerId = randomUUID();
      const created = await createSession({ ownerId });
      const row = await sessionRow(created.session_id);
      expect(row.workspaceId).toBeNull();
      expect(row.createdByUserId).toBeNull();
      expect(row.createdByApiKeyId).toBeNull();
      expect((await receiptRow(created.receipt_id)).actor).toBeNull();
    });
  });

  describe("the identity reader reads every decision afresh", () => {
    test("a user is narrowed to the role they hold now and refused once disabled", async () => {
      const ws = await workspace();
      const user = await member(ws, "member");
      const read = await reader().reread(userSubject(user, ws));
      if (read.status !== "ok") throw new Error(read.status);
      expect(read.principal).toMatchObject({ kind: "user", role: "member" });
      expect(read.principal.scopes).not.toContain("sessions:recover");

      await db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, user));
      expect(await reader().reread(userSubject(user, ws))).toEqual({
        status: "disabled",
      });
    });

    test("a personal key stops with its creator while a service key keeps working", async () => {
      const ws = await workspace();
      const creator = await member(ws, "member");
      const personal = await key(ws, { createdBy: creator });
      const service = await key(ws);

      const before = await reader().reread(keySubject(personal, ws));
      expect(before).toMatchObject({
        status: "ok",
        keyCreator: { userId: creator, role: "member" },
      });

      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(
          and(eq(memberships.workspaceId, ws), eq(memberships.userId, creator)),
        );
      expect(await reader().reread(keySubject(personal, ws))).toEqual({
        status: "disabled",
      });
      const kept = await reader().reread(keySubject(service, ws));
      expect(kept.status).toBe("ok");
      expect(kept).not.toHaveProperty("keyCreator");
    });

    test("an expired key, a revoked key and a key that is no row are refused", async () => {
      const ws = await workspace();
      const expired = await key(ws, { expiresAt: new Date(Date.now() - 1) });
      const revoked = await key(ws);
      await db
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(eq(apiKeys.id, revoked));
      for (const id of [expired, revoked, "owner-a"]) {
        expect(await reader().reread(keySubject(id, ws))).toEqual({
          status: "disabled",
        });
      }
    });
  });

  describe("offboarding", () => {
    test("a session asked for while offboarding commits is refused, never left running", async () => {
      const ws = await workspace();
      const leaver = await member(ws, "member");
      const commit = await offboardingInFlight(ws, leaver);
      const creating = createPostgresSessionUnitOfWork(db).acceptInputAtomic({
        limits: { storageLimitBytes: 1e15 },
        principal: asUser(ws, leaver),
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        agentReleaseId: await fixtureRelease(db, asUser(ws, leaver).ownerId),
        model: TEST_MODEL,
        repository: {
          id: "sample-app",
          url: "https://example.invalid/app.git",
          branch: "main",
        },
        message: "first input",
      });
      await lockWaiter();
      await commit();
      expect(await creating).toEqual({ outcome: "actor_inactive" });
      const left = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.createdByUserId, leaver));
      expect(left).toEqual([]);
    });

    test("a message sent while offboarding commits is refused", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      // The owner's session: offboarding does not mark it, so only the
      // membership can stop the leaver's message.
      const created = await createSession(asUser(ws, owner));
      const commit = await offboardingInFlight(ws, leaver);
      const appending = append(asUser(ws, leaver), created.session_id);
      await lockWaiter();
      await commit();
      expect(await appending).toEqual({ outcome: "actor_inactive" });
    });

    test("a message sent while the account is suspended is refused", async () => {
      const ws = await workspace();
      const leaver = await member(ws, "member");
      const created = await createSession(asUser(ws, leaver));
      const client = await pool.connect();
      await client.query("BEGIN");
      // An account suspension's order: the user row, then its memberships.
      await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        leaver,
      ]);
      await client.query(
        "SELECT 1 FROM memberships WHERE user_id = $1 FOR UPDATE",
        [leaver],
      );
      const appending = append(asUser(ws, leaver), created.session_id);
      await lockWaiter();
      await client.query("COMMIT");
      client.release();
      expect(await appending).toEqual({ outcome: "actor_inactive" });
    });

    test("one transaction disables the member, ends their web sessions and personal keys, and marks what they asked for", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      const cookie = await webSession(leaver);
      const ownerCookie = await webSession(owner);
      const personal = await key(ws, { createdBy: leaver });
      const service = await key(ws);
      const asked = await createPrivateSession(asUser(ws, leaver));
      const ownersOwn = await createSession(asUser(ws, owner));

      const result = await offboardBy(ws, leaver);
      expect(result).toMatchObject({
        outcome: "changed",
        member: { userId: leaver, disabledAt: expect.any(Date) },
        effects: {
          disabled: true,
          revokedWebSessions: 1,
          revokedPersonalKeys: 1,
          revokedLinkedAccounts: 0,
          sessionsFrozen: 1,
          turnsStopped: 1,
        },
      });

      const [membership] = await db
        .select({ disabledAt: memberships.disabledAt })
        .from(memberships)
        .where(
          and(eq(memberships.workspaceId, ws), eq(memberships.userId, leaver)),
        );
      expect(membership?.disabledAt).not.toBeNull();
      const cookies = await db
        .select({ id: webSessions.id, revokedAt: webSessions.revokedAt })
        .from(webSessions)
        .where(eq(webSessions.userId, leaver));
      expect(cookies).toEqual([{ id: cookie, revokedAt: expect.any(Date) }]);
      const [ownerCookieRow] = await db
        .select({ revokedAt: webSessions.revokedAt })
        .from(webSessions)
        .where(eq(webSessions.id, ownerCookie));
      expect(ownerCookieRow?.revokedAt).toBeNull();

      const keyRows = await db
        .select({ id: apiKeys.id, revokedAt: apiKeys.revokedAt })
        .from(apiKeys)
        .where(eq(apiKeys.workspaceId, ws));
      const revokedAt = new Map(keyRows.map((row) => [row.id, row.revokedAt]));
      expect(revokedAt.get(personal)).not.toBeNull();
      expect(revokedAt.get(service)).toBeNull();
      expect((await reader().reread(keySubject(service, ws))).status).toBe(
        "ok",
      );

      expect(
        (await sessionRow(asked.session_id)).takeoverRequiredAt,
      ).not.toBeNull();
      expect(
        (await sessionRow(ownersOwn.session_id)).takeoverRequiredAt,
      ).toBeNull();

      expect(await offboardBy(ws, leaver)).toMatchObject({
        outcome: "unchanged",
      });
    });

    test("two owners offboarding each other leave one owner standing", async () => {
      const ws = await workspace();
      const first = await member(ws, "owner");
      const second = await member(ws, "owner");
      // The first owner's offboarding of the second is under way.
      const commit = await offboardingInFlight(ws, second);
      const reverse = setAccess(ws, second, first);
      await lockWaiter();
      await commit();
      expect(await reverse).toEqual({ outcome: "actor_inactive" });
      const [kept] = await db
        .select({ disabledAt: memberships.disabledAt })
        .from(memberships)
        .where(
          and(eq(memberships.workspaceId, ws), eq(memberships.userId, first)),
        );
      expect(kept?.disabledAt).toBeNull();
    });

    test("a cookie that would resolve to another workspace is ended too", async () => {
      // A cookie resolves to the oldest live membership, so one kept alive
      // would go on working under the other workspace.
      const left = await workspace();
      const other = await workspace();
      const leaver = await member(left, "member");
      await db
        .insert(memberships)
        .values({ workspaceId: other, userId: leaver, role: "member" });
      const cookie = await webSession(leaver);
      await offboardBy(left, leaver);
      const [row] = await db
        .select({ revokedAt: webSessions.revokedAt })
        .from(webSessions)
        .where(eq(webSessions.id, cookie));
      expect(row?.revokedAt).not.toBeNull();
    });

    async function disablingWakesOnlyTheirStreams(
      scope: "membership" | "account",
    ) {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      const cookie = await webSession(leaver);
      await webSession(owner);
      const wakes = await listenForWakes(database.url);
      try {
        expect(await setAccess(ws, owner, leaver, { scope })).toMatchObject({
          outcome: "changed",
        });
        expect(await wakes.woken()).toEqual([cookie]);
      } finally {
        await wakes.stop();
      }
    }

    test("disabling the membership wakes the open streams of the sessions it ends and no others", () =>
      disablingWakesOnlyTheirStreams("membership"));

    test("disabling the account wakes the open streams of the sessions it ends and no others", () =>
      disablingWakesOnlyTheirStreams("account"));

    test("restoring the membership does not bring a personal key back", async () => {
      const ws = await workspace();
      const leaver = await member(ws, "member");
      const personal = await key(ws, { createdBy: leaver });
      await offboardBy(ws, leaver);
      await db
        .update(memberships)
        .set({ disabledAt: null })
        .where(
          and(eq(memberships.workspaceId, ws), eq(memberships.userId, leaver)),
        );
      expect(await reader().reread(userSubject(leaver, ws))).toMatchObject({
        status: "ok",
      });
      expect(await reader().reread(keySubject(personal, ws))).toEqual({
        status: "disabled",
      });
    });
  });

  describe("disabling and enabling", () => {
    test("no password reset link is issued for a disabled member or a suspended account", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const off = await member(ws, "member");
      const suspended = await member(ws, "member");
      await db
        .update(memberships)
        .set({ disabledAt: new Date() })
        .where(eq(memberships.userId, off));
      await db
        .update(users)
        .set({ disabledAt: new Date() })
        .where(eq(users.id, suspended));
      for (const userId of [off, suspended]) {
        expect(
          await issuePasswordReset(db, {
            id: randomUUID(),
            workspaceId: ws,
            userId,
            issuedBy: owner,
            issuerPasswordHash: "argon2id$placeholder",
            tokenHash: new Uint8Array(32),
            ttlMs: 60_000,
            receiptId: randomUUID(),
            requestId: randomUUID(),
          }),
        ).toEqual({ outcome: "not_found" });
      }
      expect(await db.select().from(passwordResets)).toEqual([]);
    });

    test("each change leaves a receipt naming its actor, target, request and reason; a no-op leaves none", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const target = await member(ws, "member");
      const off = await setAccess(ws, owner, target, { reason: "left" });
      if (off.outcome !== "changed") throw new Error(off.outcome);
      const receipt = await receiptRow(off.receiptId);
      expect(receipt).toMatchObject({
        ownerId: ws,
        operation: "disable_member",
        requestId: "req-1",
        status: "succeeded",
        targetRef: { user_id: target, workspace_id: ws },
        actor: {
          principal: { kind: "user", id: owner },
          actor_user_id: owner,
          agent_id: null,
        },
        result: {
          reason: "left",
          revoked_web_sessions: 0,
          revoked_personal_keys: 0,
          revoked_linked_accounts: 0,
          sessions_frozen: 0,
          turns_stopped: 0,
        },
      });
      const before = await db.$count(receipts);
      expect(await setAccess(ws, owner, target)).toMatchObject({
        outcome: "unchanged",
      });
      expect(await db.$count(receipts)).toBe(before);

      const on = await setAccess(ws, owner, target, { disabled: false });
      if (on.outcome !== "changed") throw new Error(on.outcome);
      expect(await receiptRow(on.receiptId)).toMatchObject({
        operation: "enable_member",
        result: { reason: null, sessions_released: 0 },
      });
      for (const [disabled, operation] of [
        [true, "disable_user"],
        [false, "enable_user"],
      ] as const) {
        const done = await setAccess(ws, owner, target, {
          scope: "account",
          disabled,
        });
        if (done.outcome !== "changed") throw new Error(done.outcome);
        expect((await receiptRow(done.receiptId)).operation).toBe(operation);
      }
    });

    test("enabling brings back neither the cookie nor the personal key, but hands back sessions nobody took over", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const target = await member(ws, "member");
      const cookie = await webSession(target);
      const personal = await key(ws, { createdBy: target });
      const asked = await createPrivateSession(asUser(ws, target));
      await setAccess(ws, owner, target);

      const on = await setAccess(ws, owner, target, { disabled: false });
      expect(on).toMatchObject({
        outcome: "changed",
        member: { userId: target, disabledAt: null },
        effects: { disabled: false, sessionsReleased: 1 },
      });
      expect(await membershipDisabledAt(ws, target)).toBeNull();
      expect(await cookieRevoked(cookie)).toBe(true);
      expect(await reader().reread(keySubject(personal, ws))).toEqual({
        status: "disabled",
      });
      expect(await reader().reread(userSubject(target, ws))).toMatchObject({
        status: "ok",
      });
      expect(
        (await sessionRow(asked.session_id)).takeoverRequiredAt,
      ).toBeNull();
    });

    test("a suspended account's membership stays off, and its sessions parked", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const target = await member(ws, "member");
      const asked = await createPrivateSession(asUser(ws, target));
      await setAccess(ws, owner, target);
      await setAccess(ws, owner, target, { scope: "account" });
      expect(await setAccess(ws, owner, target, { disabled: false })).toEqual({
        outcome: "account_disabled",
      });
      expect(await membershipDisabledAt(ws, target)).not.toBeNull();
      expect(
        await setAccess(ws, owner, target, {
          scope: "account",
          disabled: false,
        }),
      ).toMatchObject({ effects: { sessionsReleased: 0 } });
      expect(
        (await sessionRow(asked.session_id)).takeoverRequiredAt,
      ).not.toBeNull();
      expect(
        await setAccess(ws, owner, target, { disabled: false }),
      ).toMatchObject({ effects: { sessionsReleased: 1 } });
    });

    test("enabling one membership hands back only that workspace's sessions", async () => {
      const ws = await workspace();
      const other = await workspace();
      const owner = await member(ws, "owner");
      const otherOwner = await member(other, "owner");
      const target = await member(ws, "member");
      await db
        .insert(memberships)
        .values({ workspaceId: other, userId: target, role: "member" });
      const here = await createPrivateSession(asUser(ws, target));
      const there = await createPrivateSession(asUser(other, target));
      await setAccess(ws, owner, target);
      await setAccess(other, otherOwner, target);
      // Live again there without a release, as an accepted invite leaves it.
      await db
        .update(memberships)
        .set({ disabledAt: null })
        .where(
          and(
            eq(memberships.workspaceId, other),
            eq(memberships.userId, target),
          ),
        );
      expect(
        await setAccess(ws, owner, target, { disabled: false }),
      ).toMatchObject({ effects: { sessionsReleased: 1 } });
      expect((await sessionRow(here.session_id)).takeoverRequiredAt).toBeNull();
      expect(
        (await sessionRow(there.session_id)).takeoverRequiredAt,
      ).not.toBeNull();
    });

    test("nobody turns themselves off, in either scope", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      for (const scope of ["membership", "account"] as const) {
        expect(await setAccess(ws, owner, owner, { scope })).toEqual({
          outcome: "self_protected",
        });
      }
      expect(await membershipDisabledAt(ws, owner)).toBeNull();
    });

    test("a member, a disabled owner and a stranger's workspace are refused", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const plain = await member(ws, "member");
      const target = await member(ws, "member");
      expect(await setAccess(ws, plain, target)).toEqual({
        outcome: "actor_inactive",
      });
      const other = await workspace();
      const stranger = await member(other, "member");
      for (const scope of ["membership", "account"] as const) {
        expect(await setAccess(ws, owner, stranger, { scope })).toEqual({
          outcome: "not_found",
        });
      }
      const gone = await member(ws, "owner");
      await setAccess(ws, owner, gone, { scope: "account" });
      expect(await setAccess(ws, gone, target)).toEqual({
        outcome: "actor_inactive",
      });
    });

    test("an owner manages another owner, but not the account of an owner elsewhere, membership off or not", async () => {
      const ws = await workspace();
      const actor = await member(ws, "owner");
      const peer = await member(ws, "owner");
      for (const scope of ["membership", "account"] as const) {
        expect(await setAccess(ws, actor, peer, { scope })).toMatchObject({
          outcome: "changed",
        });
        expect(
          await setAccess(ws, actor, peer, { scope, disabled: false }),
        ).toMatchObject({ outcome: "changed" });
      }
      const other = await workspace();
      await db.insert(memberships).values({
        workspaceId: other,
        userId: peer,
        role: "owner",
        disabledAt: new Date(),
      });
      expect(await setAccess(ws, actor, peer, { scope: "account" })).toEqual({
        outcome: "elsewhere",
      });
      expect(
        await setAccess(ws, actor, peer, { scope: "membership" }),
      ).toMatchObject({ outcome: "changed" });
    });

    test("an account in a workspace the actor does not own is refused; one in two they own is cut off in both", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const target = await member(ws, "member");
      const other = await workspace();
      await db
        .insert(memberships)
        .values({ workspaceId: other, userId: target, role: "member" });
      const cookie = await webSession(target);
      expect(await setAccess(ws, owner, target, { scope: "account" })).toEqual({
        outcome: "elsewhere",
      });
      expect(await cookieRevoked(cookie)).toBe(false);

      // An owner there too, the account is theirs to stop.
      await db
        .insert(memberships)
        .values({ workspaceId: other, userId: owner, role: "owner" });
      const here = await key(ws, { createdBy: target });
      const there = await key(other, { createdBy: target });
      const asked = await createPrivateSession(asUser(other, target));
      expect(
        await setAccess(ws, owner, target, { scope: "account" }),
      ).toMatchObject({
        outcome: "changed",
        member: { disabledAt: expect.any(Date) },
        effects: {
          revokedWebSessions: 1,
          revokedPersonalKeys: 2,
          revokedLinkedAccounts: 0,
          sessionsFrozen: 1,
          turnsStopped: 1,
        },
      });
      const [account] = await db
        .select({ disabledAt: users.disabledAt })
        .from(users)
        .where(eq(users.id, target));
      expect(account?.disabledAt).not.toBeNull();
      expect(await membershipDisabledAt(ws, target)).toBeNull();
      for (const [keyId, keyWs] of [
        [here, ws],
        [there, other],
      ] as const) {
        expect(await reader().reread(keySubject(keyId, keyWs))).toEqual({
          status: "disabled",
        });
      }
      expect(
        (await sessionRow(asked.session_id)).takeoverRequiredAt,
      ).not.toBeNull();
      // A disabled membership elsewhere does not count against the actor.
      const third = await workspace();
      await db.insert(memberships).values({
        workspaceId: third,
        userId: target,
        role: "member",
        disabledAt: new Date(),
      });
      expect(
        await setAccess(ws, owner, target, {
          scope: "account",
          disabled: false,
        }),
      ).toMatchObject({ outcome: "changed" });
    });

    test("an account turned off while its owner disables someone stops that write", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const other = await member(ws, "owner");
      const target = await member(ws, "member");
      const client = await pool.connect();
      await client.query("BEGIN");
      // An account disable's own order: the user, then their memberships.
      await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
        owner,
      ]);
      await client.query(
        "SELECT 1 FROM memberships WHERE user_id = $1 FOR UPDATE",
        [owner],
      );
      const writing = setAccess(ws, owner, target);
      await lockWaiter();
      await client.query("COMMIT");
      client.release();
      expect(await writing).toEqual({ outcome: "actor_inactive" });
      expect(await membershipDisabledAt(ws, target)).toBeNull();
      expect(other).toBeDefined();
    });
  });

  describe("access that ends at almost the same time", () => {
    /** Runs `write` and keeps it uncommitted until what it answers is called. */
    async function uncommitted(write: (tx: Database) => Promise<unknown>) {
      const written = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const done = db.transaction(async (tx) => {
        await write(tx as unknown as Database);
        written.resolve();
        await commit.promise;
      });
      await Promise.race([written.promise, done]);
      return () => {
        commit.resolve();
        return done;
      };
    }
    const store = () => db as unknown as Database;
    /** An owner with a Slack account linked to them. */
    async function linkedOwner(ws: string) {
      const caller = await person(store(), ws, "owner");
      return {
        caller,
        id: idOf(caller),
        slackUserId: await slackLink(store(), caller),
      };
    }
    type LinkedOwner = Awaited<ReturnType<typeof linkedOwner>>;
    const slackSays = (
      on: Database,
      ws: string,
      who: LinkedOwner,
      deactivated: boolean,
      at = new Date(),
    ) =>
      createPostgresAccessEnds(on).slackAccountsSeen({
        workspaceId: ws,
        teamId: FOLLOW_UP_TEAM,
        at,
        accounts: [{ slackUserId: who.slackUserId, deactivated }],
      });
    const goesOff = (on: Database, ws: string, who: LinkedOwner) =>
      slackSays(on, ws, who, true);
    const makePrimary = (ws: string, who: LinkedOwner) =>
      db
        .update(workspaces)
        .set({ primaryOwnerUserId: who.id })
        .where(eq(workspaces.id, ws));
    /** Suspends the account, and holds the memberships as that does. */
    async function turnsOff(tx: Database, userId: string) {
      await tx.execute(
        sql`UPDATE users SET disabled_at = now() WHERE id = ${userId}::uuid`,
      );
      await tx.execute(
        sql`SELECT 1 FROM memberships WHERE user_id = ${userId}::uuid FOR UPDATE`,
      );
    }
    async function stands(ws: string, userId: string) {
      const [row] = await db
        .select({
          disabledAt: memberships.disabledAt,
          blockedAt: memberships.blockedAt,
        })
        .from(memberships)
        .where(
          and(eq(memberships.workspaceId, ws), eq(memberships.userId, userId)),
        );
      return row?.disabledAt ? "disabled" : row?.blockedAt ? "blocked" : "in";
    }

    test("of the last two owners Slack turns off, the second is only blocked", async () => {
      const ws = await workspace();
      const first = await linkedOwner(ws);
      const second = await linkedOwner(ws);
      const commit = await uncommitted((tx) => goesOff(tx, ws, first));
      const waiting = goesOff(store(), ws, second);
      await lockWaiter();
      await commit();
      await waiting;
      expect(await stands(ws, first.id)).toBe("disabled");
      expect(await stands(ws, second.id)).toBe("blocked");
    });

    test("an account said to be on while its going off is being kept lets the owner back in", async () => {
      const ws = await workspace();
      const owner = await linkedOwner(ws);
      const began = Date.now() - 60_000;
      const at = (second: number) => new Date(began + second * 1000);
      await slackSays(store(), ws, owner, false, at(1));
      const commit = await uncommitted((tx) =>
        slackSays(tx, ws, owner, true, at(2)),
      );
      const waiting = slackSays(store(), ws, owner, false, at(3));
      await lockWaiter();
      await commit();
      await waiting;
      expect(await stands(ws, owner.id)).toBe("in");
      // Last heard of as on: the older word is still older.
      await slackSays(store(), ws, owner, true, at(2));
      expect(await stands(ws, owner.id)).toBe("in");
    });

    test("an owner whose one colleague's account is being turned off is only blocked", async () => {
      const ws = await workspace();
      const colleague = await member(ws, "owner");
      const owner = await linkedOwner(ws);
      const commit = await uncommitted((tx) => turnsOff(tx, colleague));
      const waiting = goesOff(store(), ws, owner);
      await lockWaiter();
      await commit();
      await waiting;
      expect(await stands(ws, owner.id)).toBe("blocked");
    });

    test("an owner being blocked no longer turns off or demotes the one other owner", async () => {
      const ws = await workspace();
      const primary = await linkedOwner(ws);
      await makePrimary(ws, primary);
      const other = await member(ws, "owner");
      const commit = await uncommitted((tx) => goesOff(tx, ws, primary));
      const disabling = setAccess(ws, primary.id, other);
      await lockWaiter();
      await commit();
      expect(await disabling).toEqual({ outcome: "last_owner" });
      expect(
        await createPostgresInviteStore(store()).changeMemberRole({
          decision: memberManageAllow({
            workspaceId: ws,
            actorUserId: primary.id,
          }),
          actor: acting(primary.caller),
          userId: other,
          role: "member",
          receiptId: randomUUID(),
        }),
      ).toEqual({ outcome: "last_owner" });
      expect(await stands(ws, other)).toBe("in");
    });

    test("an owner beside a blocked one and one whose account is being turned off is not demoted", async () => {
      const ws = await workspace();
      const primary = await linkedOwner(ws);
      await makePrimary(ws, primary);
      const colleague = await member(ws, "owner");
      const other = await member(ws, "owner");
      await goesOff(store(), ws, primary);
      expect(await stands(ws, primary.id)).toBe("blocked");
      const commit = await uncommitted((tx) => turnsOff(tx, colleague));
      const demoting = createPostgresInviteStore(store()).changeMemberRole({
        decision: memberManageAllow({
          workspaceId: ws,
          actorUserId: primary.id,
        }),
        actor: acting(primary.caller),
        userId: other,
        role: "member",
        receiptId: randomUUID(),
      });
      await lockWaiter();
      await commit();
      expect(await demoting).toEqual({ outcome: "last_owner" });
    });

    test("of an operator's link and the block, a link made first is no way in, and one made second is", async () => {
      const operatorLink = (on: Database, who: LinkedOwner) => {
        const tokenHash = randomBytes(32);
        return {
          tokenHash,
          made: () =>
            issueOperatorPasswordReset(on, {
              id: randomUUID(),
              tokenHash,
              ttlMs: 60_000,
              receiptId: randomUUID(),
              email: `${who.id}@example.invalid`,
            }),
        };
      };
      const useLink = (tokenHash: Uint8Array) =>
        consumePasswordReset(store(), {
          tokenHash,
          passwordHash: "argon2id$placeholder",
          receiptId: randomUUID(),
          requestId: randomUUID(),
        });

      const ws = await workspace();
      const owner = await linkedOwner(ws);
      let early = randomBytes(32) as Uint8Array;
      const commitLink = await uncommitted(async (tx) => {
        const link = operatorLink(tx, owner);
        early = link.tokenHash;
        expect(await link.made()).toMatchObject({ outcome: "issued" });
      });
      const blocking = goesOff(store(), ws, owner);
      await lockWaiter();
      await commitLink();
      await blocking;
      expect(await stands(ws, owner.id)).toBe("blocked");
      expect(await useLink(early)).toBeNull();
      expect(await stands(ws, owner.id)).toBe("blocked");

      const there = await workspace();
      const second = await linkedOwner(there);
      const commitBlock = await uncommitted((tx) => goesOff(tx, there, second));
      const late = operatorLink(store(), second);
      const making = late.made();
      await lockWaiter();
      await commitBlock();
      expect(await making).toMatchObject({ outcome: "issued" });
      expect(await stands(there, second.id)).toBe("blocked");
      expect(await useLink(late.tokenHash)).toMatchObject({ outcome: "reset" });
      expect(await stands(there, second.id)).toBe("in");
    });

    test("a member's MCP connection that is being refreshed as they are disabled ends once that is done", async () => {
      const ws = await workspace();
      const box = SecretKey.fromHex(
        randomBytes(32).toString("hex"),
        "TEST_KEY",
      );
      const admin = await person(store(), ws, "owner");
      const leaver = await person(store(), ws, "member");
      const serverId = await mcpServer(store(), box, admin);
      await mcpSignIn(store(), box, serverId, leaver);
      const theirs = `user:${idOf(leaver)}`;
      // As a refresh takes them: the server, then the connection it writes.
      const goOn = Promise.withResolvers<void>();
      const held = Promise.withResolvers<void>();
      const refreshing = db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM workspace_mcp_servers WHERE id = ${serverId}::uuid FOR UPDATE`,
        );
        held.resolve();
        await goOn.promise;
        const written = await tx.execute(
          sql`UPDATE workspace_mcp_connections SET refresh_failed_at = now() WHERE server_id = ${serverId}::uuid AND subject = ${theirs}`,
        );
        expect(written.rowCount).toBe(1);
      });
      await Promise.race([held.promise, refreshing]);
      const disabling = setAccess(ws, idOf(admin), idOf(leaver));
      await lockWaiter();
      goOn.resolve();
      await refreshing;
      expect(await disabling).toMatchObject({ outcome: "changed" });
      const left = await db.execute(
        sql`SELECT subject FROM workspace_mcp_connections WHERE server_id = ${serverId}::uuid`,
      );
      // The workspace's own row, made with the server, stays.
      expect(left.rows).toEqual([{ subject: "workspace" }]);
    });
  });

  describe("a session awaiting takeover", () => {
    async function awaiting() {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      const created = await createPrivateSession(asUser(ws, leaver));
      await offboardBy(ws, leaver);
      return { ws, owner, leaver, sessionId: created.session_id };
    }

    test("takes no new message and is never dispatched", async () => {
      const { ws, owner, sessionId } = await awaiting();
      // Nobody but its creator reaches a private session.
      expect(await append(asUser(ws, owner), sessionId)).toEqual({
        outcome: "not_found",
      });
      // A turn left queued, so the takeover mark alone keeps it back.
      await db
        .update(turns)
        .set({ status: "queued", endedAt: null, terminalReason: null })
        .where(eq(turns.sessionId, sessionId));

      const partition = (await sessionRow(sessionId)).partition;
      await db
        .insert(unassignedSessions)
        .values({ sessionId, partition, signaledAt: new Date() })
        .onConflictDoNothing();
      // Planned to launch, so waiting for a takeover is the only reason it is
      // left out.
      await planLaunchFor(db, sessionId);
      const store = createPostgresSchedulerStore(db, {
        sessionBudget: { costUsd: 1_000, tokens: null },
        connectForLock: () => pool.connect(),
      });
      const demand = await store.inspectDemand({ limit: 1_000 });
      expect(waitingIds(demand)).not.toContain(sessionId);
      expect(
        await store.reserveLaunch({
          backend: "local_docker",
          queue: TEST_QUEUE,
          image: "worker:test",
          now: new Date(),
          resources: {
            cpus: 1,
            memoryBytes: 512 * 1024 * 1024,
            pidsLimit: 256,
          },
          sessionId,
          slotLimit: 1_000,
        }),
      ).toBeNull();
    });

    async function sharedWorker() {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      const { session_id: sessionId } = await createSession(asUser(ws, leaver));
      const workerGateway = testWorkerGateway(db, sampleAppSessionCatalog());
      const { worker } = await claimLaunch(db, workerGateway, sessionId);
      const { principal, scope } = worker;
      const next = () => workerGateway.nextInput(principal, scope);
      expect((await next()).input?.turn_id).toBe("1");
      const appendByOwner = async () =>
        expect((await append(asUser(ws, owner), sessionId)).outcome).toBe(
          "accepted",
        );
      const finalize = (
        sequence: number,
        status: "completed" | "interrupted",
      ) =>
        workerGateway.finalize(principal, {
          ...scope,
          turn_id: String(sequence),
          finalize_key: `finish-${sequence}`,
          final_source_sequence: 0,
          terminal: {
            status,
            reason: status === "interrupted" ? "interrupted" : null,
            result: null,
            usage: null,
          },
          checkpoint: {
            revision: sequence - 1,
            manifest_ref: `manifests/${sequence}.json`,
            manifest_sha256: "c".repeat(64),
          },
        });
      const attempt = async () =>
        (
          await db
            .select()
            .from(attempts)
            .where(eq(attempts.id, scope.attempt_id))
        )[0];
      const replacementInput = async () => {
        await confirmExecutionGone(db, worker.executionId);
        const replacement = await claimLaunch(db, workerGateway, sessionId);
        if (replacement.claimed.restore !== null) {
          await workerGateway.ready(replacement.worker.principal, {
            ...replacement.worker.scope,
            restored_revision: replacement.claimed.restore.revision,
          });
        }
        return workerGateway.nextInput(
          replacement.worker.principal,
          replacement.worker.scope,
        );
      };
      return {
        ws,
        owner,
        leaver,
        sessionId,
        workerGateway,
        worker,
        next,
        appendByOwner,
        finalize,
        attempt,
        replacementInput,
      };
    }

    test("a disabled member's running turn is interrupted, another requester's is not", async () => {
      const run = await sharedWorker();
      await run.appendByOwner();
      await offboardBy(run.ws, run.leaver);
      expect(await run.attempt()).toMatchObject({
        state: "draining",
        retireAfterTurn: true,
      });
      expect(
        await db
          .select({ kind: controlIntents.kind, sequence: turns.sequence })
          .from(controlIntents)
          .innerJoin(turns, eq(turns.id, controlIntents.targetTurnId))
          .where(eq(controlIntents.sessionId, run.sessionId)),
      ).toEqual([{ kind: "interrupt", sequence: 1 }]);
      await run.finalize(1, "interrupted");
      await expect(
        run.workerGateway.authenticate(run.worker.token),
      ).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect((await run.replacementInput()).input?.turn_id).toBe("2");
    });

    test("offboarding lets another requester's running turn finish before retirement", async () => {
      const run = await sharedWorker();
      await run.appendByOwner();
      await run.finalize(1, "completed");
      expect((await run.next()).input?.turn_id).toBe("2");
      await run.appendByOwner();
      await offboardBy(run.ws, run.leaver);
      expect(await run.attempt()).toMatchObject({
        state: "draining",
        retireDeadline: null,
      });
      expect(
        await db
          .select()
          .from(controlIntents)
          .where(eq(controlIntents.sessionId, run.sessionId)),
      ).toEqual([]);
      await setAccess(run.ws, run.owner, run.leaver, { disabled: false });
      expect(await run.attempt()).toMatchObject({
        state: "draining",
        retireAfterTurn: true,
      });
      await run.finalize(2, "completed");
      await expect(
        run.workerGateway.authenticate(run.worker.token),
      ).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect((await run.replacementInput()).input?.turn_id).toBe("3");
    });

    test("offboarding expires the old credentials at the deadline even before reconciliation", async () => {
      const run = await sharedWorker();
      await run.appendByOwner();
      await offboardBy(run.ws, run.leaver);
      const retiring = await run.attempt();
      if (retiring?.retireDeadline == null)
        throw new Error("no retirement deadline");
      expect(retiring.leaseExpiresAt).toEqual(retiring.retireDeadline);
      await run.workerGateway.heartbeat(run.worker.token, {
        ...run.worker.scope,
        attempt_state: "running",
      });
      expect((await run.attempt())?.leaseExpiresAt).toEqual(
        retiring.retireDeadline,
      );
      await Bun.sleep(10_150);
      await expect(
        run.workerGateway.authenticate(run.worker.token),
      ).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      await reconcileExpiredLeases(db, { now: new Date() });
      await confirmExecutionGone(db, run.worker.executionId);
      expect(await sessionRow(run.sessionId)).toMatchObject({
        admissionState: "recovery_required",
        executionId: null,
      });
    }, 25_000);

    test("a shared session goes on for its other writers", async () => {
      const ws = await workspace();
      const owner = await member(ws, "owner");
      const leaver = await member(ws, "member");
      const created = await createSession(asUser(ws, leaver));
      await offboardBy(ws, leaver);
      expect(
        (await append(asUser(ws, owner), created.session_id)).outcome,
      ).toBe("accepted");
      expect(await sessionRow(created.session_id)).toMatchObject({
        createdByUserId: leaver,
        takeoverRequiredAt: null,
      });
    });

    test("is listed for its workspace alone, with its open pull requests", async () => {
      const { ws, leaver, sessionId } = await awaiting();
      const { ownerId } = await sessionRow(sessionId);
      for (const [number, state] of [
        [7, "open"],
        [8, "closed"],
      ] as const) {
        await db.insert(schema.sessionOutcomes).values({
          id: randomUUID(),
          ownerId,
          sessionId,
          type: "github_pull_request",
          url: `https://github.com/acme/app/pull/${number}`,
          externalId: String(number),
          state,
          stateChangedAt: new Date(),
          ...(state === "closed" ? { closedAt: new Date() } : {}),
        });
      }
      const store = createPostgresMemberStore(db);
      const listed = await store.listFrozenSessions(ws, 200);
      expect(
        listed.items.map((row) => [
          row.sessionId,
          row.departedUserId,
          row.openPullRequests,
        ]),
      ).toEqual([
        [
          sessionId,
          leaver,
          [{ number: 7, url: "https://github.com/acme/app/pull/7" }],
        ],
      ]);
      expect(listed.total).toBe(1);
      expect(await store.listFrozenSessions(await workspace(), 200)).toEqual({
        items: [],
        total: 0,
      });
    });
  });
});
