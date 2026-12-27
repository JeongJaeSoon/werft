import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type BudgetAccountId,
  GITHUB_POLICY_CLOSED,
  GITHUB_STAND_IN_NAMES,
} from "@werft-ai/contracts";
import {
  apiConnectionStandInKey,
  githubStandIn,
  SecretKey,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agents,
  budgetAccounts,
  budgetLimits,
  catalogRepositories,
  memberships,
  memberTeamMembers,
  sessionLinks,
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
import { routineInput } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  githubLendRefusal,
  sessionGitHubApi,
  sessionLendsGitHub,
  sessionPushLendRefusal,
} from "./session-identity.ts";

const at = (host: string) => ({ host, port: 443 });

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

  test("is lent to every session, private or shared, of a live agent with GitHub on, now and as it started", async () => {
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
    // One only its owner sees works with GitHub as a shared one does.
    expect(await lends()).toBe(true);
    expect(await sessionPushLendRefusal(db, world)).toBeNull();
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
    const standInKey = await apiConnectionStandInKey(
      SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
    );
    const claim = async () =>
      (
        await claimRepositoryEnvironment(
          db,
          world.scope,
          true,
          false,
          standInKey,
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

    const value = githubStandIn(standInKey, world.sessionId);
    expect(await claim()).toEqual(
      GITHUB_STAND_IN_NAMES.map((name) => ({
        name,
        value,
        source: "api_connection" as const,
      })),
    );
    expect(githubStandIn(standInKey, randomUUID())).not.toBe(value);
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

  test("an Enterprise Server's API opens with the App's name where a repository has an App of its own there", async () => {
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
    const find = (host: string, port = 443) =>
      createPostgresEgressForwardRead(db).find({
        tokenHash: report.hash,
        host,
        port,
        entryRules: true,
        apiConnections: true,
      });
    const HOST = "ghe.example.invalid";
    const registered = (
      apiBase: string,
      over: Partial<typeof catalogRepositories.$inferInsert> = {},
    ) =>
      db.insert(catalogRepositories).values({
        id: randomUUID(),
        owner: "acme",
        name: randomUUID(),
        url: "https://ghe.example.invalid/acme/app.git",
        branch: "main",
        authKind: "github_app_explicit",
        auth: {
          kind: "github_app",
          api_base: apiBase,
          stored: "repository:enterprise",
        },
        credentialSource: "stored",
        source: "seed",
        network: "private",
        ...over,
      });
    const shut = { outcome: "unlisted" } as const;
    await registered(`https://${HOST}/api/v3`, { removedAt: new Date() });
    await registered("https://ghe.example.invalid.evil.example/api/v3");
    await registered(`http://${HOST}/api/v3`);
    expect(await find(HOST)).toEqual(shut);

    await registered(`https://${HOST}/api/v3`);
    const open = {
      outcome: "listed",
      network: "private",
      connectionOnly: true,
      enterpriseApi: true,
      connectionHeaders: ["authorization"],
    };
    const found = await find(HOST);
    expect(found).toMatchObject(open);
    expect(found).not.toHaveProperty("rules");
    expect(await find(HOST, 8443)).toEqual(shut);
    expect(await sessionGitHubApi(db, world.sessionId, at(HOST))).toEqual({
      network: "private",
      enterpriseRoot: "/api/v3",
    });

    // An allow of the host opens no more than the API; a block still shuts.
    const entry = { workspaceId: world.workspaceId, host: HOST };
    await fixtureEgressEntry(db, entry);
    expect(await find(HOST)).toMatchObject(open);
    await fixtureEgressEntry(db, { ...entry, kind: "block" });
    expect(await find(HOST)).toEqual({ ...shut, blocked: true });

    await db.update(agents).set({ githubEnabled: false });
    expect(await sessionGitHubApi(db, world.sessionId, at(HOST))).toBeNull();
  });

  test("GitHub's API and an Enterprise Server's stay shut to a session that started with GitHub off, whatever its agent has since", async () => {
    const HOST = "ghe.example.invalid";
    await db.insert(catalogRepositories).values({
      id: randomUUID(),
      owner: "acme",
      name: "app",
      url: `https://${HOST}/acme/app.git`,
      branch: "main",
      authKind: "github_app_explicit",
      auth: {
        kind: "github_app",
        api_base: `https://${HOST}/api/v3`,
        stored: "repository:enterprise",
      },
      credentialSource: "stored",
      source: "seed",
      network: "private",
    });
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
    const outcomes = () =>
      Promise.all(
        ["api.github.com", HOST].map(
          async (host) =>
            (
              await createPostgresEgressForwardRead(db).find({
                tokenHash: report.hash,
                host,
                port: 443,
                entryRules: true,
                apiConnections: true,
              })
            ).outcome,
        ),
      );
    await db.insert(agentGitHubSettings).values({
      agentId: world.agentId,
      workspaceId: world.workspaceId,
      repositories: [],
      pushApproval: false,
      features: GITHUB_POLICY_CLOSED.features,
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
    expect(await outcomes()).toEqual(["listed", "listed"]);
    await startedWith(false);
    await db.update(agents).set({ githubEnabled: false });
    expect(await outcomes()).toEqual(["unlisted", "unlisted"]);
    await db.update(agents).set({ githubEnabled: true });
    expect(await outcomes()).toEqual(["unlisted", "unlisted"]);
  });

  test("a look-around run reads both of them in the App's name, and a proxy that would let a write through is opened neither", async () => {
    const HOST = "ghe.example.invalid";
    await db.insert(catalogRepositories).values({
      id: randomUUID(),
      owner: "acme",
      name: "app",
      url: `https://${HOST}/acme/app.git`,
      branch: "main",
      authKind: "github_app_explicit",
      auth: {
        kind: "github_app",
        api_base: `https://${HOST}/api/v3`,
        stored: "repository:enterprise",
      },
      credentialSource: "stored",
      source: "seed",
      network: "private",
    });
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
    const find = (host: string, readsOnly: boolean) =>
      createPostgresEgressForwardRead(db).find({
        tokenHash: report.hash,
        host,
        port: 443,
        entryRules: true,
        apiConnections: true,
        readsOnly,
      });
    const { linkId } = await fixtureSessionThread(db, world.sessionId);
    const [link] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.id, linkId));
    if (!link) throw new Error("no link");
    const { id: requesterId } = await createPostgresRoutineStore(db).create(
      routineInput(
        { ...link, sessionId: world.sessionId },
        {
          kind: "look_around",
          sources: [{ id: randomUUID(), kind: "past_tasks" }],
        },
      ),
    );
    await db
      .update(turns)
      .set({
        status: "running",
        attemptId: world.attemptId,
        startedAt: new Date(),
        requesterKind: "routine",
        requesterId,
      })
      .where(eq(turns.sessionId, world.sessionId));
    for (const host of ["api.github.com", HOST]) {
      expect(await find(host, true)).toMatchObject({
        outcome: "listed",
        connectionHeaders: ["authorization"],
        readsOnly: true,
      });
      expect(await find(host, false)).toEqual({ outcome: "unlisted" });
    }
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
});
