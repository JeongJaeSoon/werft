import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type BudgetAccountId,
  GITHUB_POLICY_CLOSED,
  GITHUB_STAND_IN_NAMES,
  pushReceiptResultSchema,
  type ReceiptActor,
} from "@werft-ai/contracts";
import { githubStandIn, SecretKey } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionPushes } from "../action/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { createPostgresPushRequests } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agents,
  budgetAccounts,
  budgetLimits,
  memberships,
  memberTeamMembers,
  pushIntents,
  pushRequests,
  receipts,
  sessionPushes,
  sessionShares,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { createPostgresEgressForwardRead } from "../sessions/egress-forward.ts";
import { claimRepositoryEnvironment } from "../sessions/repository-commands.ts";
import { fixtureEgressEntry } from "../testing/egress-entry.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { teamPerson } from "../testing/people.ts";
import { claimedSession, sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  githubLendRefusal,
  sessionLendsGitHub,
  sessionPushLendRefusal,
} from "./session-identity.ts";

describe("[보안] the App's name on a session's own requests", () => {
  let client: PGlite;
  let db: Database;
  let world: Awaited<ReturnType<typeof claimedWithGitHub>>;

  /** A running session whose agent has GitHub on and a budget of its own. */
  async function claimedWithGitHub() {
    const worker = await claimedSession(
      db as never,
      testWorkerGateway(db as never, sampleAppCatalog([TEST_MODEL])),
      testCaller(randomUUID()),
      {},
    );
    const [agent] = await db
      .select({
        id: agents.id,
        workspaceId: agents.workspaceId,
        ownerId: sessions.ownerId,
      })
      .from(sessions)
      .innerJoin(
        agents,
        eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)),
      )
      .where(eq(sessions.id, worker.sessionId));
    if (!agent) throw new Error("the session has no agent");
    const { workspaceId, id: agentId } = agent;
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, worker.sessionId));
    await db
      .update(agents)
      .set({ githubEnabled: true })
      .where(eq(agents.id, agentId));
    await setBudget(workspaceId, agentId, 10);
    return {
      workspaceId,
      agentId,
      ownerId: agent.ownerId,
      sessionId: worker.sessionId,
      attemptId: worker.scope.attempt_id,
      scope: worker.scope,
    };
  }

  async function setBudget(
    workspaceId: string,
    agentId: string,
    costUsd: number,
  ) {
    await db
      .delete(budgetLimits)
      .where(
        and(
          eq(budgetLimits.subject, "agent"),
          eq(budgetLimits.subjectId, agentId),
        ),
      );
    await db
      .insert(budgetLimits)
      .values({ workspaceId, subject: "agent", subjectId: agentId, costUsd });
  }

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await claimedWithGitHub();
  });
  afterEach(async () => {
    await client.close();
  });

  const lends = () => sessionLendsGitHub(db, world.sessionId);
  const refusal = () => githubLendRefusal(db, world);

  test("is lent to a shared session of a live agent with GitHub on, now and as it started", async () => {
    expect(await lends()).toBe(true);
    const agentIs = (set: Partial<typeof agents.$inferInsert>) =>
      db.update(agents).set(set).where(eq(agents.id, world.agentId));
    await agentIs({ githubEnabled: false });
    expect(await lends()).toBe(false);
    await agentIs({ githubEnabled: true, status: "archived" });
    expect(await lends()).toBe(false);
    await agentIs({ status: "active" });
    expect(await lends()).toBe(true);

    await db.insert(sessionShares).values({
      sessionId: world.sessionId,
      workspaceId: world.workspaceId,
      ownerId: world.ownerId,
      scope: "private",
    });
    expect(await lends()).toBe(false);
    await db.update(sessionShares).set({ scope: "workspace" });
    expect(await lends()).toBe(true);

    const { features } = GITHUB_POLICY_CLOSED;
    await db.insert(agentGitHubSettings).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      repositories: [],
      pushApproval: false,
      features,
      actionsAllow: [],
    });
    const startedWith = (enabled: boolean) =>
      db.update(sessions).set({
        githubPolicySource: "agent",
        githubPolicyStart: {
          enabled,
          revision: 1,
          settings: { ...GITHUB_POLICY_CLOSED, push_approval: false },
        },
      });
    await startedWith(true);
    expect(await lends()).toBe(true);
    expect(await sessionPushLendRefusal(db, world)).toBeNull();
    await startedWith(false);
    expect(await lends()).toBe(false);
    expect(await sessionPushLendRefusal(db, world)).toBe("not_lent");
  });

  test("the session gets its stand-ins and GitHub's API opens with it; off, neither, and only an allow opens it", async () => {
    const secretKey = SecretKey.fromHex(
      randomBytes(32).toString("hex"),
      "test",
    );
    const claim = async () =>
      (
        await claimRepositoryEnvironment(
          db,
          world.scope,
          true,
          false,
          secretKey,
        )
      ).session_environment;
    const [report] = await db
      .select({ hash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, world.attemptId),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!report) throw new Error("the attempt has no report credential");
    const find = (host = "api.github.com", apiConnections = true) =>
      createPostgresEgressForwardRead(db).find({
        tokenHash: report.hash,
        host,
        port: 443,
        entryRules: true,
        apiConnections,
      });
    const open = {
      outcome: "listed",
      network: "public",
      connectionOnly: true,
      connectionHeaders: ["authorization"],
    };

    const value = githubStandIn(secretKey, world.sessionId);
    expect(await claim()).toEqual(
      GITHUB_STAND_IN_NAMES.map((name) => ({
        name,
        value,
        source: "api_connection" as const,
      })),
    );
    expect(githubStandIn(secretKey, randomUUID())).not.toBe(value);
    expect(await find()).toMatchObject(open);
    expect(await find("uploads.github.com")).toEqual({ outcome: "unlisted" });
    // A proxy that asks about no request would send it out unjudged.
    expect(await find("api.github.com", false)).toEqual({
      outcome: "unlisted",
    });

    await db.update(agents).set({ githubEnabled: false });
    expect(await claim()).toBeUndefined();
    expect(await find()).toEqual({ outcome: "unlisted" });
    const entry = { workspaceId: world.workspaceId, host: "api.github.com" };
    await fixtureEgressEntry(db, entry);
    const allowed = await find();
    expect(allowed.outcome).toBe("listed");
    expect(allowed).not.toHaveProperty("connectionHeaders");

    await db.update(agents).set({ githubEnabled: true });
    expect(await find()).toMatchObject({
      outcome: "listed",
      connectionHeaders: ["authorization"],
    });
    await fixtureEgressEntry(db, { ...entry, kind: "block" });
    expect(await find()).toEqual({ outcome: "unlisted", blocked: true });
  });

  test("a budget of 0, or one this month's charges reached, lends nothing", async () => {
    const { workspaceId, agentId } = world;
    expect(await refusal()).toBeNull();
    await db.delete(budgetAccounts);
    const account = (monthsAgo: number, spentCostUsd: number) =>
      db.insert(budgetAccounts).values({
        id: randomUUID() as BudgetAccountId,
        workspaceId,
        ownerKind: "agent",
        ownerId: agentId,
        periodStart:
          sql`(date_trunc('month', now() AT TIME ZONE 'UTC') - ${`${monthsAgo} months`}::interval)::date` as never,
        spentCostUsd,
        // What the calls of the running turn hold.
        reservedCostUsd: 5,
      });
    await account(1, 10);
    await account(0, 9);
    expect(await refusal()).toBeNull();
    await db.update(budgetAccounts).set({ spentCostUsd: 10 });
    expect(await refusal()).toBe("budget_spent");
    await db.delete(budgetAccounts);
    await setBudget(workspaceId, agentId, 0);
    expect(await refusal()).toBe("budget_spent");
    expect(await sessionPushLendRefusal(db, world)).toBe("budget_spent");
  });

  test("a push of its own leaves a receipt of its turn, branch, commits and name, and one refused says why", async () => {
    const actor: ReceiptActor = {
      principal: { kind: "user", id: "asker", workspace_id: world.workspaceId },
      actor_user_id: "asker",
      agent_id: world.agentId,
    } as never;
    const push = {
      ownerId: world.ownerId,
      sessionId: world.sessionId,
      turnId: "1",
      actor,
      requestId: randomUUID(),
      repositoryId: "app",
      command: { ref: "refs/heads/fix/it", commit: "b".repeat(40) },
      policyApproval: null,
      policyFields: null,
    } as const;
    const records = createPostgresSessionPushes(db);
    const begin = (ref: string, previousCommit: string | null) =>
      records.begin({
        ...push,
        command: { ref, commit: "b".repeat(40) },
        previousCommit,
      });
    const pushed = await begin("refs/heads/fix/it", "a".repeat(40));
    const refused = await begin("refs/heads/kept", null);
    const unheard = await begin("refs/heads/unheard", null);
    await records.end({
      ...push,
      id: pushed,
      unknown: false,
      outcome: {
        state: "pushed",
        previousCommit: "a".repeat(40),
        remoteUrl: "https://github.com/acme/app.git",
        remoteRef: "refs/heads/fix/it",
      },
      reason: null,
    });
    await records.end({
      ...push,
      id: null,
      unknown: false,
      command: { ref: "refs/tags/v1", commit: "b".repeat(40) },
      outcome: { state: "failed", refusal: "target_refused" },
      reason: "never a tag",
    });
    const wrote = await db
      .select()
      .from(receipts)
      .where(eq(receipts.requestId, push.requestId));
    expect(wrote).toHaveLength(2);
    for (const [id, unknown] of [
      [refused, false],
      [unheard, true],
    ] as const) {
      await records.end({
        ...push,
        // Another push's, so the receipts read below stay the two above.
        requestId: randomUUID(),
        id,
        unknown,
        outcome: { state: "failed", refusal: "remote_rejected" },
        reason: "a rule of the repository",
      });
    }
    const sent = await db.select().from(sessionPushes);
    expect(new Map(sent.map((row) => [row.id, row]))).toMatchObject(
      new Map([
        [
          pushed,
          {
            sessionId: world.sessionId,
            turnSequence: 1,
            actor,
            repositoryId: "app",
            ref: "refs/heads/fix/it",
            previousCommit: "a".repeat(40),
            commit: "b".repeat(40),
            state: "pushed",
            reason: null,
            endedAt: expect.any(Date),
          },
        ],
        [refused, { state: "refused", reason: "a rule of the repository" }],
        [unheard, { state: "sent", reason: null, endedAt: null }],
      ] as never),
    );
    expect(sent).toHaveLength(3);
    const rows = await db
      .select()
      .from(receipts)
      .where(eq(receipts.requestId, push.requestId))
      .orderBy(asc(receipts.createdAt));
    const named = {
      operation: "push",
      ownerId: world.ownerId,
      actor,
      targetRef: {
        session_id: world.sessionId,
        turn_id: "1",
        request_id: push.requestId,
      },
    };
    expect(rows).toMatchObject([
      {
        ...named,
        status: "succeeded",
        error: null,
        result: {
          identity: "github_app",
          push_request_id: null,
          repository_id: "app",
          target_branch: "fix/it",
          git_commit: "b".repeat(40),
          previous_commit: "a".repeat(40),
        },
      },
      {
        ...named,
        status: "failed",
        error: { message: "never a tag" },
        result: {
          identity: "github_app",
          refusal: "target_refused",
          target_branch: "refs/tags/v1",
          previous_commit: null,
        },
      },
    ]);
    for (const { result } of rows) pushReceiptResultSchema.parse(result);
  });

  test("whoever asked for the attempt's newest turn must still have the session, the turn running or over", async () => {
    // Published: before that only its admins may use the agent.
    await db.update(agents).set({
      activeReleaseId: sql`(SELECT agent_release_id FROM sessions WHERE id = ${world.sessionId})`,
      activationRevision: 0,
    });
    // The team keeps one when the asker leaves it.
    await teamPerson(db, world.workspaceId);
    const asker = await teamPerson(db, world.workspaceId);
    await db
      .update(turns)
      .set({
        attemptId: world.attemptId,
        status: "running",
        requesterKind: "user",
        requesterId: asker,
        requesterAuth: null,
      })
      .where(eq(turns.sessionId, world.sessionId));
    expect(await refusal()).toBeNull();
    await db
      .delete(memberTeamMembers)
      .where(eq(memberTeamMembers.userId, asker));
    await db.delete(memberships).where(eq(memberships.userId, asker));
    expect(await refusal()).toBe("access_lost");
    await db.update(turns).set({ status: "completed", endedAt: new Date() });
    expect(await refusal()).toBe("access_lost");

    // The next turn is a routine's: no person or key stands behind it.
    await db.insert(turns).values({
      sessionId: world.sessionId,
      attemptId: world.attemptId,
      sequence: 2,
      status: "running",
      message: "next",
      requesterKind: "routine",
      requesterId: randomUUID(),
    });
    expect(await refusal()).toBeNull();
  });

  test("a push request goes only while its policy, its budget and whoever asked for it still allow it", async () => {
    const { workspaceId, agentId, sessionId, attemptId } = world;
    await db.update(agents).set({
      activeReleaseId: sql`(SELECT agent_release_id FROM sessions WHERE id = ${sessionId})`,
      activationRevision: 0,
    });
    const stays = await teamPerson(db, workspaceId);
    const asker = await teamPerson(db, workspaceId);
    const other = await teamPerson(db, workspaceId);
    const [turn] = await db
      .update(turns)
      .set({
        attemptId,
        status: "completed",
        endedAt: new Date(),
        requesterKind: "user",
        requesterId: asker,
        requesterAuth: null,
      })
      .where(eq(turns.sessionId, sessionId))
      .returning({ id: turns.id });
    if (turn === undefined) throw new Error("no turn");
    // Someone else's turn came since: it is not they who asked for the push.
    await db.insert(turns).values({
      sessionId,
      attemptId,
      sequence: 2,
      status: "running",
      message: "next",
      requesterKind: "user",
      requesterId: other,
    });
    const store = createPostgresPushRequests(db);
    /** A request made in the asker's turn, or by them over the API. */
    const requested = async (inTurn: boolean) => {
      const id = randomUUID();
      // One made in a turn is judged by the turn's asker, whoever it names.
      const user = inTurn ? stays : asker;
      const actor: ReceiptActor = {
        principal: { kind: "user", id: user },
        actor_user_id: user,
        agent_id: null,
      };
      const row = {
        ownerId: world.ownerId,
        sessionId,
        repositoryId: "app",
        targetBranch: `agent/${sessionId}-${inTurn ? "turn" : "api"}`,
      };
      // The receipt and catalog rows these name are not under test.
      await client.exec("SET session_replication_role = replica");
      await db.insert(pushRequests).values({
        ...row,
        id,
        checkpointRevision: 1,
        gitCommit: "a".repeat(40),
        state: "pushing",
        requestedBy: actor,
        requestReceiptId: randomUUID(),
        decidedBy: actor,
        decidedAt: new Date(),
        decisionReceiptId: randomUUID(),
        approvalBasis: "policy",
      });
      if (inTurn) {
        await db.insert(pushIntents).values({
          ...row,
          id: randomUUID(),
          turnId: turn.id,
          attemptId,
          status: "requested",
          pinnedRevision: 1,
          pushRequestId: id,
          actor,
        });
      }
      await client.exec("SET session_replication_role = origin");
      return () => store.stillAllowed({ id });
    };
    const ways = [await requested(true), await requested(false)];
    const goes = () => Promise.all(ways.map((way) => way()));
    expect(await goes()).toEqual([true, true]);

    await setBudget(workspaceId, agentId, 0);
    expect(await goes()).toEqual([false, false]);
    await setBudget(workspaceId, agentId, 10);
    expect(await goes()).toEqual([true, true]);

    await db.insert(agentGitHubSettings).values({
      agentId,
      workspaceId,
      repositories: [],
      pushApproval: false,
      pushAttached: "deny",
      features: GITHUB_POLICY_CLOSED.features,
      actionsAllow: [],
    });
    await db.update(sessions).set({ githubPolicySource: "agent" });
    expect(await goes()).toEqual([false, false]);
    await db.update(agentGitHubSettings).set({ pushAttached: "allow" });
    expect(await goes()).toEqual([true, true]);

    const leaves = async (user: string) => {
      await db
        .delete(memberTeamMembers)
        .where(eq(memberTeamMembers.userId, user));
      await db.delete(memberships).where(eq(memberships.userId, user));
    };
    await leaves(other);
    expect(await goes()).toEqual([true, true]);
    await leaves(asker);
    expect(await goes()).toEqual([false, false]);
    expect(await store.stillAllowed({ id: randomUUID() })).toBe(false);
  });
});
