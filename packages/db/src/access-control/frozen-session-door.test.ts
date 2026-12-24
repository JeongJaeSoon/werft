import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationAction,
  ENDED_ADMISSION_STATES,
  type Principal,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createPullRequestService,
  createSessionService,
  repositoryBinding,
  type SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPullRequests } from "../action/pull-requests.ts";
import {
  createPostgresSessionCleanupAdmin,
  createPostgresSessionControl,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresSessionOutcomes } from "../sessions/session-outcomes.ts";
import { insertDecisionModel } from "../testing/decision-model.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import {
  clearSessionCleanup,
  seedSessionCleanup,
} from "../testing/session-cleanups.ts";
import {
  makeFixtureRelease,
  sessionPinColumns,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createPostgresMemberStore } from "./members.ts";
import { createPostgresSessionShareStore } from "./session-shares.ts";
import { lockSessionWriter } from "./session-writer.ts";

// The admin's two acts on a frozen session. Each step before the one under
// test is the product's own: the member is disabled, the session ended and the
// pull request closed by their services. Written by hand: what a worker and git
// would have left (a new session, its push) and the cleanup's hiding, which
// only its retention sweep does. GitHub is a fake.

const ws = randomUUID();
const admin = randomUUID();
const member = randomUUID();
const channel = randomUUID();
const CATALOG = {
  connections: {},
  repositories: {
    app: {
      url: "https://github.com/acme/app.git",
      branch: "main",
      auth: { kind: "github_app" as const, registered: true },
    },
  },
};

let client: PGlite;
let db: Database;
let releaseId: string;
let agentId: string;
let teamId: string;

async function newMember(id: string = randomUUID(), role = "member") {
  await db
    .insert(schema.users)
    .values({ id, email: `${id}@example.invalid`, displayName: role });
  await db
    .insert(schema.memberships)
    .values({ workspaceId: ws, userId: id, role: role as WorkspaceRole });
  // Inside the agent, so its workspace sessions are theirs to see.
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId: ws,
    teamId,
    userId: id,
  });
  return id;
}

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
  agentId = release?.agentId as string;
  teamId = await fixtureTeam(db, ws);
  await db
    .update(schema.agents)
    .set({ managingTeamId: teamId, activeReleaseId: releaseId })
    .where(eq(schema.agents.id, agentId));
  await newMember(admin, "admin");
  await newMember(member);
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

/** A session only its person sees, as a new one is made. */
async function session(
  options: { inChannel?: boolean; by?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: options.by ?? (await newMember()),
    parentConversationId: options.inChannel ? channel : null,
    agentReleaseId: releaseId,
    status: "idle",
    title: "titled",
    titleSource: "user",
    ...sessionPinColumns(TEST_MODEL),
  });
  await db.insert(schema.sessionShares).values({
    sessionId: id,
    ownerId: ws,
    workspaceId: ws,
    scope: "private",
    revision: 1,
  });
  return id;
}

function callerOf(userId: string) {
  const role: WorkspaceRole = userId === admin ? "admin" : "member";
  const principal: Principal = {
    kind: "user",
    id: userId,
    workspace_id: ws,
    role,
    scopes: [...scopesForRole(role)],
  };
  return {
    principal,
    caller: { ...callerFor(principal, { kind: "web" }, "r"), ownerId: ws },
  };
}

const members = () =>
  createPostgresMemberStore(
    db,
    { stoppedOutside: async () => {} } as never,
    async () => {},
  );

async function disable(userId: string) {
  const by = {
    principal: callerOf(admin).caller,
    workspaceId: ws,
    userId: admin,
  };
  expect(
    await members().setAccess({
      decision: allowFor(by),
      actor: by,
      userId,
      scope: "membership",
      disabled: true,
      reason: null,
      receiptId: randomUUID(),
    }),
  ).toMatchObject({ outcome: "changed" });
}

async function frozenSession(options: { inChannel?: boolean } = {}) {
  const by = await newMember();
  const id = await session({ ...options, by });
  await disable(by);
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

async function reasonOf(
  sessionId: string,
  action: AuthorizationAction,
  options: { adminEnd?: true; justification?: string; who?: string } = {},
) {
  const { caller } = callerOf(options.who ?? admin);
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

const CLOSE = "session.admin_close_pull_requests";

const answerOf = (call: Promise<unknown>) =>
  call.then(
    (value) => ({ value }),
    (error: SessionServiceError) => ({
      code: error.code,
      message: error.message,
      details: error.details,
    }),
  );

// A part the act under test must not reach.
const unused = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("not reached");
    },
  },
) as never;

const sessionService = () => {
  const deps: Record<string | symbol, unknown> = {
    authorization: policy(),
    controls: createPostgresSessionControl(db),
    now: () => new Date(),
  };
  return createSessionService(
    new Proxy(deps, {
      get: (held, key) => (key in held ? held[key] : unused),
    }) as never,
  );
};
const revisionOf = async (sessionId: string) => {
  const [row] = await db
    .select({ revision: schema.sessions.revision })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  return row?.revision ?? 0;
};

/** The session service's end: an admin's with a reason, else the person's own. */
async function terminate(sessionId: string, who: string = admin) {
  const body = { expected_revision: await revisionOf(sessionId) };
  return answerOf(
    sessionService().terminateSession(callerOf(who).caller, sessionId, {
      idempotencyKey: randomUUID(),
      body,
      ...(who === admin && { justification: "left the company" }),
    }),
  );
}
async function closeByOwner(sessionId: string, who: string) {
  const body = { expected_revision: await revisionOf(sessionId) };
  return answerOf(
    sessionService().closeSession(callerOf(who).caller, sessionId, {
      idempotencyKey: randomUUID(),
      body,
    }),
  );
}
const ENDED_NOW = { value: expect.anything() };

// What GitHub holds, by pull request number.
const forge = new Map<
  number,
  { head: string; state: "open" | "closed"; mergedAt: Date | null }
>();

const urlOf = (number: number) => `https://github.com/acme/app/pull/${number}`;

/** A push of the session and the pull request the platform opened for it. */
async function openPullRequest(sessionId: string, number: number) {
  const receiptId = randomUUID();
  const pushRequestId = randomUUID();
  const head = `agent/${sessionId}`;
  await db.insert(schema.receipts).values({
    id: receiptId,
    ownerId: ws,
    operation: "create_push_request",
    targetRef: { session_id: sessionId },
  });
  await db.insert(schema.pushRequests).values({
    id: pushRequestId,
    ownerId: ws,
    sessionId,
    repositoryId: "app",
    repositoryBinding: repositoryBinding(
      "app",
      CATALOG.repositories.app as never,
    ),
    checkpointRevision: 0,
    gitCommit: "a".repeat(40),
    targetBranch: head,
    state: "pushed",
    requestedBy: { kind: "user", id: admin },
    requestReceiptId: receiptId,
    decidedBy: { kind: "user", id: admin },
    decidedAt: new Date(),
    decisionReceiptId: receiptId,
  });
  await createPostgresPullRequests(db).savePullRequest({
    ownerId: ws,
    sessionId,
    pushRequestId,
    actor: {
      principal: { kind: "user", id: admin },
      actor_user_id: admin,
      agent_id: null,
    },
    repositoryId: "app",
    number,
    url: urlOf(number),
    title: "t",
    head,
    base: "main",
    created: true,
  });
  forge.set(number, { head, state: "open", mergedAt: null });
}

function close(
  sessionId: string,
  who: string = admin,
  kind: "member" | "guest" = "member",
) {
  const read = (number: number) => ({
    number,
    url: urlOf(number),
    headSha: "a".repeat(40),
    base: "main",
    ...forge.get(number),
  });
  const service = createPullRequestService({
    authorization: policy(kind),
    store: createPostgresPullRequests(db),
    gate: {
      grant: async () => ({
        api: {
          getPullRequest: async (number: number) => ({
            pullRequest: read(number),
          }),
          setPullRequestState: async (number: number) => {
            const held = forge.get(number);
            if (held) held.state = "closed";
            return read(number);
          },
        },
      }),
    } as never,
    branches: unused,
    catalog: CATALOG as never,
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

/** The refresher's next pass, reading what GitHub holds. */
async function refresh(sessionId: string) {
  const store = createPostgresSessionOutcomes(db);
  const claimed = await store.claim({
    quotaKey: randomUUID(),
    repositoryIds: ["app"],
    max: 500,
    leaseMs: 60_000,
  });
  for (const outcome of claimed) {
    if (outcome.sessionId !== sessionId) {
      await store.finish(outcome, { kind: "release" });
      continue;
    }
    const held = forge.get(outcome.number);
    const merged = held?.mergedAt ?? null;
    await store.finish(outcome, {
      kind: "state",
      state: merged ? "merged" : (held?.state ?? "open"),
      mergedAt: merged,
      closedAt: held?.state === "closed" ? new Date() : null,
      metadata: {
        title: "t",
        merge_commit_sha: null,
        additions: 1,
        deletions: 0,
        changed_files: 1,
        commits: 1,
      },
      fileChanges: merged ? { added: 1, modified: 2, removed: 3 } : null,
    });
  }
}

const frozenList = () => members().listFrozenSessions(ws, 200);
const listedRow = async (sessionId: string) =>
  (await frozenList()).items.find((item) => item.sessionId === sessionId);
const openNumbers = async (sessionId: string) =>
  (await listedRow(sessionId))?.openPullRequests.map((pull) => pull.number);

describe("from a private channel to the last pull request", () => {
  test("disabled, listed, ended, closed, gone", async () => {
    const by = await newMember();
    const withPulls = await session({ inChannel: true, by });
    await openPullRequest(withPulls, 11);
    await openPullRequest(withPulls, 12);
    const bare = await session({ inChannel: true, by });
    const before = (await frozenList()).total;
    await disable(by);
    expect((await frozenList()).total).toBe(before + 2);
    expect(await openNumbers(withPulls)).toEqual([11, 12]);
    expect(await openNumbers(bare)).toEqual([]);

    expect(await terminate(withPulls)).toEqual(ENDED_NOW);
    expect(await terminate(bare)).toEqual(ENDED_NOW);
    expect((await frozenList()).total).toBe(before);
    expect(await listedRow(bare)).toBeUndefined();
    const row = await listedRow(withPulls);
    expect(ENDED_ADMISSION_STATES).toContain(row?.admissionState ?? "active");
    expect(await openNumbers(withPulls)).toEqual([11, 12]);
    // No other act, the end again included.
    expect(await terminate(withPulls)).toMatchObject({
      code: "SESSION_STOPPED",
    });
    for (const action of ["session.control", "session.recover"] as const) {
      expect(await reasonOf(withPulls, action)).toBe("not_found");
    }

    // One GitHub answers for another branch is left open, and said so.
    const head = forge.get(12)?.head as string;
    forge.set(12, { head: "other", state: "open", mergedAt: null });
    expect(await close(withPulls)).toEqual({
      pull_requests: [
        { number: 11, state: "closed" },
        { number: 12, state: "open" },
      ],
    });
    expect(await openNumbers(withPulls)).toEqual([12]);
    forge.set(12, { head, state: "open", mergedAt: null });
    await close(withPulls);
    expect(await listedRow(withPulls)).toBeUndefined();
  });

  test("a pull request settled on GitHub takes the row with it", async () => {
    const frozen = await frozenSession();
    await openPullRequest(frozen, 13);
    expect(await terminate(frozen)).toEqual(ENDED_NOW);
    expect(await openNumbers(frozen)).toEqual([13]);
    const held = forge.get(13);
    if (held) held.state = "closed";
    await refresh(frozen);
    expect(await listedRow(frozen)).toBeUndefined();
  });

  test("one closed before its person left is not added", async () => {
    const by = await newMember();
    const closed = await session({ by });
    await openPullRequest(closed, 15);
    expect(await closeByOwner(closed, by)).toEqual(ENDED_NOW);
    const before = (await frozenList()).total;
    await disable(by);
    expect((await frozenList()).total).toBe(before);
    expect(await listedRow(closed)).toBeUndefined();
  });

  test("one its person had stopped shows only for a pull request", async () => {
    const by = await newMember();
    const withPull = await session({ by });
    await openPullRequest(withPull, 14);
    const bare = await session({ by });
    expect(await terminate(withPull, by)).toEqual(ENDED_NOW);
    expect(await terminate(bare, by)).toEqual(ENDED_NOW);
    const before = (await frozenList()).total;
    await disable(by);
    expect((await frozenList()).total).toBe(before);
    expect(await openNumbers(withPull)).toEqual([14]);
    expect(await listedRow(bare)).toBeUndefined();
    expect(await terminate(withPull)).toMatchObject({
      code: "SESSION_STOPPED",
    });
  });
});

describe("frozen sessions and the admin's acts", () => {
  test("the admin's two acts, and no other", async () => {
    const frozen = await frozenSession({ inChannel: true });
    expect(await reasonOf(frozen, "session.control", { adminEnd: true })).toBe(
      "ok",
    );
    expect(await reasonOf(frozen, CLOSE)).toBe("ok");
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
        who: member,
      }),
    ).toBe("not_found");
    const live = await session({ inChannel: true });
    expect(await terminate(live)).toMatchObject({ code: "NOT_FOUND" });
    expect(await reasonOf(live, CLOSE)).toBe("not_found");
  });

  test("an ordinary session is still ended with a reason", async () => {
    expect(await terminate(await session())).toEqual(ENDED_NOW);
  });

  // The write judges again; the policy never lets these reach it.
  test("the reason passes the door for the end alone", async () => {
    const frozen = await frozenSession({ inChannel: true });
    const refusal = async (
      sessionId: string,
      action: "session.control" | "session.recover",
    ) => {
      const [row] = await db
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      const writer = await lockSessionWriter(db, {
        principal: callerOf(admin).caller,
        action,
        justified: true,
      });
      return writer.refusal(row as never);
    };
    expect(await refusal(frozen, "session.control")).toBeNull();
    expect(await refusal(frozen, "session.recover")).toBe("not_found");
    const live = await session({ inChannel: true });
    expect(await refusal(live, "session.control")).toBe("not_found");
  });

  // Only its person sees a frozen session, so a member finds none.
  test("a member is refused the close", async () => {
    const frozen = await frozenSession();
    expect(await answerOf(close(frozen, member))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  test("the close's answer where it does not act", async () => {
    const live = await session({ inChannel: true });
    const hiddenInChannel = await frozenSession({ inChannel: true });
    const hidden = await frozenSession();
    await hide(hiddenInChannel);
    await hide(hidden);
    for (const kind of ["member", "guest"] as const) {
      const missing = await answerOf(close(randomUUID(), admin, kind));
      expect(missing).toMatchObject({ code: "NOT_FOUND" });
      for (const id of [live, await session(), hiddenInChannel, hidden]) {
        expect(await answerOf(close(id, admin, kind))).toEqual(missing);
      }
    }
  });

  test("the list and a restore", async () => {
    const frozen = await frozenSession({ inChannel: true });
    const before = await frozenList();
    expect(await listedRow(frozen)).toBeDefined();
    await hide(frozen);
    expect(await listedRow(frozen)).toBeUndefined();
    expect((await frozenList()).total).toBe(before.total - 1);
    const cleanups = createPostgresSessionCleanupAdmin(db);
    const { items } = await cleanups.list({
      workspaceId: ws,
      viewer: { userId: admin, apiKeyId: null, agentIds: [] },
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
      userId: admin,
      principal: callerOf(admin).caller,
      receiptId: randomUUID(),
    });
    expect(await listedRow(frozen)).toBeDefined();
    expect((await frozenList()).total).toBe(before.total);
    expect(await answerOf(close(frozen))).toEqual({
      value: { pull_requests: [] },
    });
    await clearSessionCleanup(db, frozen);
  });
});

const judgmentsOf = (sessionId: string) =>
  db
    .select({ id: schema.achievementJudgments.id })
    .from(schema.achievementJudgments)
    .where(eq(schema.achievementJudgments.sessionId, sessionId));

// Taken up, so a later cause would queue a second row.
const judged = (sessionId: string) =>
  db
    .update(schema.achievementJudgments)
    .set({ status: "succeeded" })
    .where(eq(schema.achievementJudgments.sessionId, sessionId));

const outcomeOf = async (sessionId: string) =>
  (
    await db
      .select()
      .from(schema.sessionOutcomes)
      .where(eq(schema.sessionOutcomes.sessionId, sessionId))
  )[0];

describe("what an admin's close leaves for the refresher", () => {
  test("a merged pull request is still read, and judged once", async () => {
    await insertDecisionModel(db);
    const frozen = await frozenSession();
    await openPullRequest(frozen, 51);
    await judged(frozen);
    const before = (await judgmentsOf(frozen)).length;
    const held = forge.get(51);
    if (held) Object.assign(held, { state: "closed", mergedAt: new Date() });
    expect(await close(frozen)).toEqual({
      pull_requests: [{ number: 51, state: "merged" }],
    });
    await refresh(frozen);
    const row = await outcomeOf(frozen);
    expect(row).toMatchObject({
      state: "merged",
      filesAdded: 1,
      filesModified: 2,
      filesRemoved: 3,
    });
    expect(row?.mergedAt).not.toBeNull();
    expect(await judgmentsOf(frozen)).toHaveLength(before + 1);
  });

  test("a closed pull request is judged once", async () => {
    await insertDecisionModel(db);
    const frozen = await frozenSession();
    await openPullRequest(frozen, 61);
    await judged(frozen);
    const before = (await judgmentsOf(frozen)).length;
    await close(frozen);
    expect(await judgmentsOf(frozen)).toHaveLength(before + 1);
    await judged(frozen);
    await close(frozen);
    await refresh(frozen);
    expect((await outcomeOf(frozen))?.closedAt).not.toBeNull();
    expect(await judgmentsOf(frozen)).toHaveLength(before + 1);
  });
});
