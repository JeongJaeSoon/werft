import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationAction,
  type Principal,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createPullRequestService,
  type SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import { createPostgresSessionCleanupAdmin } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import { makeFixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createPostgresMemberStore } from "./members.ts";
import { createPostgresSessionShareStore } from "./session-shares.ts";

// The admin's two acts on a frozen session, under the real policy and stores.

const ws = randomUUID();
const people = {
  admin: randomUUID(),
  member: randomUUID(),
  leaver: randomUUID(),
};
const channel = randomUUID();

let client: PGlite;
let db: Database;
let releaseId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  releaseId = await makeFixtureRelease(db, {
    workspaceId: ws,
    model: TEST_MODEL,
  });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  const agentId = release?.agentId as string;
  for (const [who, id] of Object.entries(people)) {
    await db
      .insert(schema.users)
      .values({ id, email: `${id}@example.invalid`, displayName: who });
    await db.insert(schema.memberships).values({
      workspaceId: ws,
      userId: id,
      role: who === "admin" ? "admin" : "member",
    });
  }
  const teamId = await fixtureTeam(db, ws);
  await db
    .update(schema.agents)
    .set({ managingTeamId: teamId, activeReleaseId: releaseId })
    .where(eq(schema.agents.id, agentId));
  // Inside the agent, so its workspace sessions are theirs to see.
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId,
    userId: people.member,
  });
  const installationId = randomUUID();
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0FROZEN",
    teamId: "T0FROZEN",
  });
  await db.insert(schema.surfaceBindings).values({
    id: randomUUID(),
    workspaceId: ws,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: "C0PRIVATE",
    surfaceKind: "private_channel",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(schema.channelContexts).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId: "T0FROZEN",
    channelId: "C0PRIVATE",
  });
  await db.insert(schema.conversations).values({
    id: channel,
    workspaceId: ws,
    agentId,
    kind: "channel",
    teamId: "T0FROZEN",
    channelId: "C0PRIVATE",
  });
}, 120_000);

afterAll(() => client.close());

async function session(
  options: { inChannel?: boolean; frozen?: boolean; open?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: people.leaver,
    parentConversationId: options.inChannel ? channel : null,
    agentReleaseId: releaseId,
    status: "stopped",
    title: "titled",
    titleSource: "user",
    ...(options.frozen ? { takeoverRequiredAt: new Date() } : {}),
  });
  if (!options.open) {
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: ws,
      workspaceId: ws,
      scope: "private",
      revision: 1,
    });
  }
  return id;
}

const hide = (sessionId: string) =>
  seedSessionCleanup(db, { sessionId, workspaceId: ws, state: "deleted" });

const policy = (kind: "member" | "guest" = "member") =>
  createAuthorizationPolicy({
    identity: {
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal,
      }),
    },
    agents: createDatabaseAgentAuthority(db),
    sessions: createPostgresSessionShareStore(db),
    linkedSlack: { kindOf: async () => ({ kind, external: false }) },
  });

function callerOf(who: keyof typeof people) {
  const role: WorkspaceRole = who === "admin" ? "admin" : "member";
  const principal: Principal = {
    kind: "user",
    id: people[who],
    workspace_id: ws,
    role,
    scopes: [...scopesForRole(role)],
  };
  return { principal, caller: callerFor(principal, { kind: "web" }, "r") };
}

async function reasonOf(
  sessionId: string,
  action: AuthorizationAction,
  options: {
    adminEnd?: true;
    justification?: string;
    who?: keyof typeof people;
  } = {},
) {
  const { caller } = callerOf(options.who ?? "admin");
  const justification = options.justification ?? "left the company";
  const decision = await policy().authorize({
    subject: { ...caller.subject, justification },
    action,
    resource: {
      kind: "session",
      id: sessionId,
      owner_scope: ws,
      ...(options.adminEnd && { admin_end: true }),
    },
    request_id: caller.requestId,
  });
  return decision.reason_code;
}

const end = (sessionId: string) =>
  reasonOf(sessionId, "session.control", { adminEnd: true });
const CLOSE = "session.admin_close_pull_requests";

function close(
  sessionId: string,
  who: keyof typeof people = "admin",
  kind: "member" | "guest" = "member",
) {
  const unused = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("not reached");
      },
    },
  ) as never;
  const service = createPullRequestService({
    authorization: policy(kind),
    store: createPostgresPullRequests(db),
    gate: unused,
    catalog: unused,
    redact: (line: string) => line,
    attribution: unused,
    consoleOrigin: "https://console.example.com",
    logger: unused,
  });
  const { caller, principal } = callerOf(who);
  return service.closeForAdmin(
    { caller, principal, ownerId: ws },
    sessionId,
    "left the company",
  );
}

const answerOf = (call: Promise<unknown>) =>
  call.then(
    (value) => ({ value }),
    (error: SessionServiceError) => ({
      code: error.code,
      message: error.message,
      details: error.details,
    }),
  );

const frozenList = () =>
  createPostgresMemberStore(
    db,
    undefined as never,
    undefined as never,
  ).listFrozenSessions(ws, 200);
const listedIds = async () =>
  (await frozenList()).items.map((item) => item.sessionId);

describe("frozen sessions and the admin's acts", () => {
  test("the admin's two acts, and no other", async () => {
    const frozen = await session({ inChannel: true, frozen: true });
    expect(await end(frozen)).toBe("ok");
    expect(await reasonOf(frozen, CLOSE)).toBe("ok");
    expect(await answerOf(close(frozen))).toEqual({
      value: { pull_requests: [] },
    });
    // Pause, interrupt, resume and close of the session ask session.control
    // without the admin's mark.
    for (const action of [
      "session.control",
      "session.read",
      "session.submit",
      "session.recover",
      "session.approve",
      "session.share",
    ] as const) {
      expect([action, await reasonOf(frozen, action)]).toEqual([
        action,
        "not_found",
      ]);
    }
    expect(
      await reasonOf(frozen, "session.control", {
        adminEnd: true,
        justification: " ",
      }),
    ).toBe("not_found");
    expect(
      await reasonOf(frozen, "session.control", {
        adminEnd: true,
        who: "member",
      }),
    ).toBe("not_found");
    const live = await session({ inChannel: true });
    expect(await end(live)).toBe("not_found");
    expect(await reasonOf(live, CLOSE)).toBe("not_found");
  });

  test("an ordinary session is still ended with a reason, frozen or not", async () => {
    expect(await end(await session())).toBe("ok");
    expect(await end(await session({ frozen: true }))).toBe("ok");
  });

  test("a member is refused the close of a session they can see", async () => {
    const shared = await session({ frozen: true, open: true });
    expect(await answerOf(close(shared, "member"))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  test("the close's answer where it does not act", async () => {
    const live = await session({ inChannel: true });
    const hiddenInChannel = await session({ inChannel: true, frozen: true });
    const hiddenShared = await session({ frozen: true, open: true });
    await hide(hiddenInChannel);
    await hide(hiddenShared);
    for (const kind of ["member", "guest"] as const) {
      const missing = await answerOf(close(randomUUID(), "admin", kind));
      expect(missing).toMatchObject({ code: "NOT_FOUND" });
      for (const id of [live, await session(), hiddenInChannel, hiddenShared]) {
        expect(await answerOf(close(id, "admin", kind))).toEqual(missing);
      }
    }
  });

  test("the list and a restore", async () => {
    const frozen = await session({ inChannel: true, frozen: true });
    const before = await frozenList();
    expect(await listedIds()).toContain(frozen);
    await hide(frozen);
    expect(await listedIds()).not.toContain(frozen);
    expect((await frozenList()).total).toBe(before.total - 1);
    const cleanups = createPostgresSessionCleanupAdmin(db);
    const viewer = { userId: people.admin, apiKeyId: null, agentIds: [] };
    const { items } = await cleanups.list({
      workspaceId: ws,
      viewer,
      list: "deleted",
      cursor: undefined,
      limit: 50,
    });
    expect(items.find((item) => item.sessionId === frozen)).toMatchObject({
      title: null,
      slackPermalink: null,
    });
    await cleanups.restore({
      workspaceId: ws,
      sessionId: frozen,
      userId: people.admin,
      principal: callerOf("admin").caller,
      receiptId: randomUUID(),
    });
    expect(await listedIds()).toContain(frozen);
    expect((await frozenList()).total).toBe(before.total);
    expect(await answerOf(close(frozen))).toEqual({
      value: { pull_requests: [] },
    });
    await clearSessionCleanup(db, frozen);
  });

  test("a pull request just closed is not listed as open", async () => {
    const frozen = await session({ frozen: true });
    const url = "https://github.com/acme/app/pull/7";
    await db.insert(schema.sessionOutcomes).values({
      id: randomUUID(),
      ownerId: ws,
      sessionId: frozen,
      type: "github_pull_request",
      url,
      externalId: "7",
      state: "open",
      stateChangedAt: new Date(),
    });
    const listed = async () =>
      (await frozenList()).items.find((item) => item.sessionId === frozen)
        ?.openPullRequests;
    expect(await listed()).toEqual([{ url, number: 7 }]);
    const { principal } = callerOf("admin");
    await createPostgresPullRequests(db).recordStateChange({
      ownerId: ws,
      sessionId: frozen,
      pushRequestId: randomUUID(),
      actor: { kind: "user", id: people.admin },
      principal,
      operation: "close_pull_request",
      url,
      outcome: "closed",
      result: {
        push_request_id: randomUUID(),
        created: false,
        repository_id: "app",
        number: 7,
        url,
        head: "agent/x",
        base: null,
        verdict: "allow",
        refusal: null,
        state: "closed",
        changed: true,
      },
    } as never);
    expect(await listed()).toEqual([]);
  });
});
