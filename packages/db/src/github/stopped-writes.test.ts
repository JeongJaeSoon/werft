import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_SURFACE_CEILING,
  GITHUB_FEATURES_NONE,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createGitHubGate,
  GitHubGateError,
  type GitHubWork,
} from "@werft-ai/platform";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentIdentityStore } from "../access-control/agent-identities.ts";
import { createPostgresAgentEmergencyStopStore } from "../agents/agent-emergency-stop.ts";
import { createPostgresWorkspaceEmergencyStopStore } from "../agents/workspace-emergency-stop.ts";
import {
  createPostgresGitHubGateStore,
  createPostgresSessionControl,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  memberships,
  sessions,
  slackApps,
  users,
} from "../schema.ts";
import {
  restoreExecutionAtomic,
  revokeExecutionAtomic,
} from "../sessions/execution-revocation.ts";
import { createPostgresSessionLinkStore } from "../surface/session-links.ts";
import {
  registerSlackInstallation,
  verifySlackInstallation,
} from "../surface/slack-installations.ts";
import { createPostgresSurfaceBindingStore } from "../surface/surface-bindings.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimedSession, sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";

const CHANNEL = "C0STOPPEDWRITES";
const CATALOG = sampleAppCatalog([TEST_MODEL]);

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A session at work in a Slack channel, and an admin of its workspace. */
async function stage() {
  const { sessionId } = await claimedSession(
    db,
    testWorkerGateway(db, CATALOG),
    testCaller(randomUUID()),
  );
  const [made] = await db
    .select({
      releaseId: agentReleases.id,
      agentId: agents.id,
      workspaceId: agents.workspaceId,
    })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(sessions.id, sessionId));
  if (made === undefined) throw new Error("no release");
  const { releaseId, agentId, workspaceId } = made;
  await db
    .update(sessions)
    .set({ workspaceId })
    .where(eq(sessions.id, sessionId));
  const role: WorkspaceRole = "admin";
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "the admin",
  });
  await db.insert(memberships).values({ workspaceId, userId, role });
  const principal = callerFor(
    userPrincipal(userId, workspaceId, role),
    { kind: "web" },
    randomUUID(),
  );

  const key = { appId: "A0STOPPED", teamId: "T0STOPPED" };
  await db.insert(slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: key.appId,
    clientId: "1.stopped",
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await registerSlackInstallation(db, { ...key, workspaceId });
  await verifySlackInstallation(db, { ...key, botUserId: "B0STOPPED" });
  const linked = await createPostgresAgentIdentityStore(db).link({
    principal,
    workspaceId,
    agentId,
    key,
    credentialRef: "slack-bot-stopped-writes",
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const channel = async () => {
    const bound = await createPostgresSurfaceBindingStore(db).set({
      principal,
      workspaceId,
      agentId,
      channelId: CHANNEL,
      channelKind: "public_channel",
      mode: "on",
      home: false,
      ceiling: DEFAULT_SURFACE_CEILING,
      reason: "the right channel",
    });
    if (bound.outcome !== "set") throw new Error(bound.outcome);
    return bound.binding.id;
  };
  const bindingId = await channel();
  const links = createPostgresSessionLinkStore(db);
  const { link } = await links.reserve({
    workspaceId,
    installationId: linked.identity.installationId,
    surfaceBindingId: bindingId,
    surfaceRef: `${CHANNEL}:500.000100`,
    channelId: CHANNEL,
    threadId: "500.000100",
    openedByTs: "500.000100",
    agentId,
    releaseId,
    createdBy: userId,
  });
  await links.attachSession(link.id, sessionId);

  const by = { principal, workspaceId, agentId };
  const agent = createPostgresAgentEmergencyStopStore(db);
  const workspace = createPostgresWorkspaceEmergencyStopStore(db);
  const revokes = {
    sessionId,
    reason: "the session is not trusted",
    now: new Date(),
  };
  return {
    sessionId,
    agentId,
    workspaceId,
    principal,
    /** Ends the session: with a reason, as an admin does. */
    end: async (adminReason?: string) => {
      const [row] = await db
        .select({ ownerId: sessions.ownerId, revision: sessions.revision })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (row === undefined) throw new Error("no session");
      const ended = await createPostgresSessionControl(db).terminateAtomic({
        principal: { ownerId: row.ownerId },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: randomUUID(),
        expectedRevision: row.revision,
        reason: adminReason ?? null,
        ...(adminReason === undefined ? {} : { adminReason }),
        now: new Date(),
      });
      expect(ended.outcome).toBe("accepted");
    },
    stops: {
      agent: {
        on: () => agent.stop({ ...by, reason: "a leak suspected" }),
        off: () => agent.reenable({ ...by, reason: "the leak is closed" }),
      },
      channel: {
        on: () =>
          createPostgresSurfaceBindingStore(db).emergencyStop({
            ...by,
            bindingId,
            reason: "the wrong channel",
          }),
        off: channel,
      },
      workspace: {
        on: () =>
          workspace.stop({
            principal,
            workspaceId,
            actorUserId: userId,
            reason: "the whole workspace",
          }),
        off: () =>
          workspace.reenable({
            principal,
            workspaceId,
            actorUserId: userId,
            reason: "over",
          }),
      },
      "revoked execution": {
        on: () => revokeExecutionAtomic(db, revokes),
        off: async () => {
          const [{ executionId } = { executionId: null }] = await db
            .select({ executionId: sessions.executionId })
            .from(sessions)
            .where(eq(sessions.id, sessionId));
          if (executionId === null) throw new Error("no execution");
          await confirmExecutionGone(db, executionId);
          return await restoreExecutionAtomic(db, revokes);
        },
      },
    },
  };
}

const contextOf = async (sessionId: string) => {
  const context = await createPostgresGitHubGateStore(db).context(sessionId);
  if (context === null) throw new Error("no session");
  return context;
};

/** The gate over the staged rows, and a comment that goes through it. */
async function commenting({
  sessionId,
  agentId,
  workspaceId,
}: Awaited<ReturnType<typeof stage>>) {
  await db.insert(agentGitHubSettings).values({
    agentId,
    workspaceId,
    repositories: ["sample-app"],
    pushApproval: true,
    features: GITHUB_FEATURES_NONE,
    actionsAllow: [],
  });
  const sent: string[] = [];
  const gate = createGitHubGate({
    catalog: {
      ...CATALOG,
      repositories: {
        "sample-app": {
          url: "https://example.invalid/acme/app.git",
          branch: "main",
        },
      },
    } as never,
    connections: () => ({
      kind: "fixed",
      connection: {
        kind: "app",
        githubCom: true,
        appId: 7,
        credential: async () => ({
          credential: { username: "x", password: randomUUID() },
          fresh: false,
        }),
        writeApi: (beforeWrite: () => Promise<void>) => ({
          upsertComment: async () => {
            await beforeWrite();
            sent.push("comment");
          },
        }),
      } as never,
    }),
    store: {
      ...createPostgresGitHubGateStore(db),
      // What the session may use is not under test; whether it is stopped
      // comes from the rows.
      context: async (id) => {
        const context = await contextOf(id);
        return {
          ...context,
          repository: {
            url: "https://example.invalid/acme/app.git",
            branch: "main",
          },
          repositoryCeiling: {
            repository_ids: ["sample-app"],
            github_app_repositories: "listed",
          },
          agent: context.agent && { ...context.agent, githubEnabled: true },
        };
      },
    },
  });
  const comment = async (as: Partial<GitHubWork> = {}) => {
    const grant = await gate.grant({
      sessionId,
      purpose: "pull_request",
      actor: null,
      ...as,
    });
    if (grant === null) throw new Error("no grant");
    return () => grant.api.upsertComment(7, null, "text");
  };
  return { sent, comment };
}

const answerOf = (write: () => Promise<unknown>) =>
  write().then(
    () => "written",
    (caught: unknown) =>
      caught instanceof GitHubGateError ? caught.reasonCode : caught,
  );

describe("[보안] a session's writes to GitHub", () => {
  test.each(["agent", "channel", "workspace", "revoked execution"] as const)(
    "are stopped while its %s stop holds, and go on once it is lifted",
    async (which) => {
      const { sessionId, stops } = await stage();
      expect((await contextOf(sessionId)).writesStopped).toBe(false);
      await stops[which].on();
      const held = await contextOf(sessionId);
      expect([held.writesStopped, held.pushStopped]).toEqual([true, true]);
      await stops[which].off();
      expect((await contextOf(sessionId)).writesStopped).toBe(false);
    },
    60_000,
  );

  test("are refused once an admin ended it, each kind of them and one granted before", async () => {
    const staged = await stage();
    const { sent, comment } = await commenting(staged);
    const waiting = await comment();
    await staged.end("handed out what it should not");
    const answers = [await answerOf(waiting)];
    for (const purpose of [
      "push",
      "pull_request",
      "merge",
      "review",
      "dispatch",
      "rerun",
    ] as const) {
      answers.push(await answerOf(() => comment({ purpose })));
    }
    expect(answers).toEqual(Array(7).fill("session_stopped"));
    expect(sent).toEqual([]);
  }, 60_000);

  test.each(["agent", "channel", "workspace", "revoked execution"] as const)(
    "leave an admin's own close open after an admin's end, until a %s stop holds",
    async (which) => {
      const staged = await stage();
      const { sent, comment } = await commenting(staged);
      const close = () => comment({ adminClose: true }).then((send) => send());
      await staged.stops[which].on();
      await staged.end("handed out what it should not");
      const refused = await close().catch((error: unknown) => error);
      expect(refused).toMatchObject({
        reasonCode: "session_stopped",
        emergencyStopped: which !== "revoked execution",
      });
      expect(sent).toEqual([]);
    },
    60_000,
  );

  test("let an admin's own close, and no other write named one, through after an admin's end", async () => {
    const staged = await stage();
    const { sent, comment } = await commenting(staged);
    await staged.end("handed out what it should not");
    expect(
      await answerOf(async () => (await comment({ adminClose: true }))()),
    ).toBe("written");
    expect(
      await answerOf(() => comment({ adminClose: true, purpose: "merge" })),
    ).toBe("session_stopped");
    const refused = await comment().catch((error: unknown) => error);
    expect(refused).toMatchObject({ emergencyStopped: false });
    expect(sent).toEqual(["comment"]);
  }, 60_000);

  test("go on in a session its own people ended", async () => {
    const { sessionId, end } = await stage();
    await end();
    const context = await contextOf(sessionId);
    expect([context.writesStopped, context.adminEnded]).toEqual([false, false]);
  }, 60_000);

  test("another agent's stop leaves them as they were", async () => {
    const { sessionId, workspaceId, principal } = await stage();
    const agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      slug: "other",
      name: "other",
      managingTeamId: await fixtureTeam(db, workspaceId),
    });
    const stopped = await createPostgresAgentEmergencyStopStore(db).stop({
      principal,
      workspaceId,
      agentId,
      reason: "its own",
    });
    expect(stopped.outcome).toBe("stopped");
    expect((await contextOf(sessionId)).writesStopped).toBe(false);
  }, 60_000);

  test("a grant taken before the stop writes nothing after it, and a new one writes once it is lifted", async () => {
    const staged = await stage();
    const { stops } = staged;
    const { sent, comment } = await commenting(staged);
    const waiting = await comment();
    await stops.agent.on();
    for (const refused of [waiting, comment]) {
      const error = await refused().then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(GitHubGateError);
      expect(error).toMatchObject({ reasonCode: "session_stopped" });
    }
    expect(sent).toEqual([]);
    await stops.agent.off();
    expect(sent).toEqual([]);
    await (await comment())();
    expect(sent).toEqual(["comment"]);
  }, 60_000);

  test.each(["closed", "paused"] as const)(
    "of a session that is %s with no stop are not stopped",
    async (admissionState) => {
      const { sessionId } = await stage();
      // What else such a session's row says is not under test.
      await client.exec("SET session_replication_role = replica");
      await db
        .update(sessions)
        .set({ admissionState })
        .where(eq(sessions.id, sessionId));
      await client.exec("SET session_replication_role = origin");
      expect((await contextOf(sessionId)).writesStopped).toBe(false);
    },
    60_000,
  );
});
