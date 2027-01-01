import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type TextAuthor,
  UNKNOWN_AUTHOR,
  UNRECORDED_AUTHOR,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { captureWorkspaceMcpStart } from "../extensions/index.ts";
import { ownAccountsHeldIn } from "../handoffs/own-account-reads.ts";
import {
  createPostgresSessionReader,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentMcpServerSettings,
  agentWorkReads,
  attempts,
  linkedAccounts,
  mcpAccountAsks,
  memberships,
  pendingRequests,
  permissionGrants,
  queueMessages,
  receipts,
  sessionCarriedTurns,
  sessionLinks,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  threadPersonalSessions,
  turns,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { conversationTurnOf } from "../testing/memory-scenes.ts";
import { idOf, person } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { queuedSession } from "../testing/sessions.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { auditReads } from "./audit-reads.ts";
import { ownAccountsUsedIn } from "./own-account-use.ts";
import { insertUnlinkedReceipt } from "./receipt-writes.ts";
import { nextMcpTurn } from "./session-mcp-audience.ts";

// Whose own MCP account a session's calls may use: its holder's, in a session
// only they see, while every word its turns act on is theirs.

let client: PGlite;
let db: Database;
let slackWorld: RoutineWorld;
let sessionId: string;
let owner: string;
let attempt: string;
let serverId: string;

const TOOLS = { workspace: "create", owner: "mine", other: "theirs" };
const url = "https://tracker.example.com/mcp";

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  slackWorld = await routineWorld(db);
  serverId = randomUUID();
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: slackWorld.workspaceId,
    name: "tracker",
    url,
    authKind: "oauth",
    oauth: {} as never,
    acceptedAuthKinds: ["bearer", "oauth"],
    toolDefault: "allow_all",
    tools: [{ name: TOOLS.workspace, description: null }],
  });
  await connect("workspace");
  owner = await member();
  await connect(`user:${owner}`, TOOLS.owner);
  sessionId = await privateSession(owner);
  await turn(1, { status: "running", ...asked(owner) });
}, 60_000);

afterEach(async () => {
  await client.close();
});

const member = async () =>
  idOf(await person(db, slackWorld.workspaceId, "member"));

/** Connects the server for `subject`, which it lists `tool` to. */
const connect = (subject: string, tool = TOOLS.workspace, generation = 3) =>
  db.insert(workspaceMcpConnections).values({
    serverId,
    subject,
    authKind: subject === "workspace" ? null : "bearer",
    state: "active",
    generation,
    connectedAt: new Date(),
    toolList: {
      tools: [{ name: tool, description: null, readOnly: false }],
      skipped: 0,
      unlistable: null,
      incomplete: null,
      generation,
      readAt: new Date().toISOString(),
    },
  });

const setConnection = (
  subject: string,
  set: Partial<typeof workspaceMcpConnections.$inferInsert>,
) =>
  db
    .update(workspaceMcpConnections)
    .set(set)
    .where(eq(workspaceMcpConnections.subject, subject));

/** A session `userId` started and alone sees, its attempt at work. */
async function privateSession(userId: string): Promise<string> {
  const [world] = await db
    .select({ releaseId: sessions.agentReleaseId, ownerId: sessions.ownerId })
    .from(sessions)
    .where(eq(sessions.id, slackWorld.sessionId));
  if (!world?.releaseId) throw new Error("no session");
  const id = await queuedSession(db, {
    principal: { ownerId: world.ownerId },
    agentReleaseId: world.releaseId,
  });
  await db
    .update(sessions)
    .set({
      workspaceId: slackWorld.workspaceId,
      createdByUserId: userId,
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "tracker",
            url,
            tools: Object.values(TOOLS).map((tool) => `mcp__tracker__${tool}`),
          },
        ],
      },
    })
    .where(eq(sessions.id, id));
  await db.insert(sessionShares).values({
    sessionId: id,
    ownerId: world.ownerId,
    workspaceId: slackWorld.workspaceId,
    scope: "private",
  });
  attempt = await newAttempt(id);
  return id;
}

async function newAttempt(ofSession = sessionId): Promise<string> {
  const id = randomUUID();
  const [session] = await db
    .select({
      leaseEpoch: sessions.leaseEpoch,
      executionGeneration: sessions.executionGeneration,
      authRevision: sessions.authRevision,
    })
    .from(sessions)
    .where(eq(sessions.id, ofSession));
  if (session === undefined) throw new Error("no session");
  await db
    .update(attempts)
    .set({ state: "failed" })
    .where(eq(attempts.sessionId, ofSession));
  await db.insert(attempts).values({
    id,
    sessionId: ofSession,
    executionId: `exec-${id}`,
    ...session,
    state: "running",
    leaseExpiresAt: new Date(Date.now() + 3_600_000),
  });
  return id;
}

const inConsole = () => ({
  method: "web_session",
  web_session_id: randomUUID(),
});
const inSlack = () => ({
  method: "slack_link",
  installation_id: randomUUID(),
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
  slack_user_kind: "member",
});
const asked = (userId: string, auth: object | null = inConsole()) => ({
  requesterKind: "user",
  requesterId: userId,
  requesterAuth: auth,
});
const agentsOwn = (requesterAuth: object | null = null) => ({
  requesterKind: "agent",
  requesterId: slackWorld.agentId,
  requesterAuth,
});
const rootOf = (by: ReturnType<typeof asked>, via: unknown[] = []) => ({
  requester_kind: by.requesterKind,
  requester_id: by.requesterId,
  requester_auth: by.requesterAuth,
  via,
});

async function turn(
  sequence: number,
  set: Partial<typeof turns.$inferInsert>,
): Promise<number> {
  const values = {
    status: "completed",
    attemptId: attempt,
    startedAt: new Date(),
    textAuthors: [],
    actorId: set.requesterKind === "user" ? (set.requesterId ?? null) : null,
    ...set,
  };
  const [row] = await db
    .insert(turns)
    .values({ sessionId, sequence, message: `turn ${sequence}`, ...values })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: values,
    })
    .returning({ id: turns.id });
  if (row === undefined) throw new Error("no turn");
  return row.id;
}

async function state() {
  const read = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId,
    attemptId: attempt,
    server: "tracker",
  });
  if (read === null) throw new Error("no state");
  return read;
}
/** Whose own account a call may use now, or null. */
const whose = async (): Promise<string | null> =>
  (await state()).personConnection?.userId ?? null;

/** The person a stored turn is read as asked by, or null. */
async function askedBy(sequence: number): Promise<string | null> {
  const { ownerId } = await state();
  const read = await createPostgresSessionReader(db).getTurn(
    ownerId,
    sessionId,
    String(sequence),
  );
  return read?.askedByUserId ?? null;
}

/** The next turn, asked by `by`, and the tools it would be listed. */
async function nextListed(
  by: Partial<typeof turns.$inferInsert>,
  sequence = 1,
  ofAttempt?: string,
) {
  const turnId = await turn(sequence, {
    status: "queued",
    attemptId: null,
    startedAt: null,
    ...by,
  });
  await db.delete(queueMessages);
  await db
    .insert(queueMessages)
    .values({ sessionId, turnId, kind: "message", payload: {} });
  const start = await startNow(ofAttempt);
  return start?.servers.flatMap(({ tools }) => tools) ?? null;
}

async function startNow(ofAttempt?: string) {
  const [session] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!session?.agentReleaseId) throw new Error("no session");
  return captureWorkspaceMcpStart(
    db,
    session.agentReleaseId,
    null,
    false,
    nextMcpTurn(db, slackSessionPlaceParticipation, session, ofAttempt),
  );
}

const account = (userId: string, slackId: string) =>
  db.insert(linkedAccounts).values({
    id: randomUUID(),
    workspaceId: slackWorld.workspaceId,
    userId,
    provider: "slack",
    externalTenant: "T1",
    externalUserId: slackId,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });

test.each(["person", "agent"] as const)(
  "a tool blocked while the turn runs is refused from the next call on, on the %s's own account too",
  async (whoseAccount) => {
    const MINE = "mcp__tracker__mine";
    const own = async () => {
      const { personConnection, agentConnection } = await state();
      const used =
        whoseAccount === "person" ? personConnection : agentConnection;
      return used && { tools: used.tools, blocks: used.toolBlocks };
    };
    const setServer = (set: Partial<typeof workspaceMcpServers.$inferInsert>) =>
      db
        .update(workspaceMcpServers)
        .set(set)
        .where(eq(workspaceMcpServers.id, serverId));
    if (whoseAccount === "agent") {
      await connect(`agent:${slackWorld.agentId}`, TOOLS.owner);
    }
    expect(await own()).toEqual({ tools: [MINE], blocks: {} });

    await setServer({ toolChoices: { mine: "block" } });
    expect(await own()).toEqual({ tools: [], blocks: { [MINE]: "admin" } });

    await setServer({ toolChoices: {}, toolDefault: "read_only" });
    expect((await own())?.tools).toEqual([]);
    await setServer({ toolChoices: { mine: "allow" } });
    expect((await own())?.tools).toEqual([MINE]);

    await db.insert(agentMcpServerSettings).values({
      agentId: slackWorld.agentId,
      workspaceId: slackWorld.workspaceId,
      serverId,
      blockedTools: ["mine"],
      blockedAt: new Date(),
    });
    expect((await own())?.tools).toEqual([]);
  },
);

test("a session taken over uses neither the account of the one before nor that of the one who holds it now", async () => {
  await turn(1, asked(owner));
  attempt = await newAttempt();
  await turn(2, { status: "running", ...asked(owner) });
  expect(await whose()).toBe(owner);

  const taker = await member();
  await connect(`user:${taker}`, TOOLS.other);
  await db
    .update(sessions)
    .set({ createdByUserId: taker })
    .where(eq(sessions.id, sessionId));
  await turn(2, asked(owner));
  attempt = await newAttempt();
  await turn(3, { status: "running", ...asked(taker) });
  expect(await whose()).toBeNull();
  expect(await nextListed(asked(taker), 4)).toEqual(["mcp__tracker__create"]);
});

describe("the account of whoever holds a session only they see", () => {
  test("is theirs to use there, on its own list, and nobody else's is ever read", async () => {
    const other = await member();
    await connect(`user:${other}`, TOOLS.other, 9);
    expect(await state()).toMatchObject({
      personConnection: {
        userId: owner,
        generation: 3,
        authKind: "bearer",
        tools: ["mcp__tracker__mine"],
      },
      audience: { kind: "personal" },
    });

    sessionId = await privateSession(other);
    await turn(1, { status: "running", ...asked(other) });
    expect((await state()).personConnection).toMatchObject({
      userId: other,
      generation: 9,
      tools: ["mcp__tracker__theirs"],
    });
    // Whoever has none of their own is lent nobody's.
    const third = await member();
    sessionId = await privateSession(third);
    await turn(1, { status: "running", ...asked(third) });
    expect(await whose()).toBeNull();
  });

  test("needs neither the workspace's connection nor the agent's", async () => {
    await setConnection("workspace", { state: "none" });
    expect(await whose()).toBe(owner);
    expect(await nextListed(asked(owner))).toEqual(["mcp__tracker__mine"]);
  });

  test("goes by the owner's rules for the server and the agent's blocks", async () => {
    const listOf = (readOnly: boolean) =>
      setConnection(`user:${owner}`, {
        toolList: {
          tools: [
            { name: TOOLS.owner, description: null, readOnly },
            { name: "look", description: null, readOnly: true },
          ],
          skipped: 0,
          unlistable: null,
          incomplete: null,
          generation: 3,
          readAt: new Date().toISOString(),
        },
      });
    const rule = (set: Partial<typeof workspaceMcpServers.$inferInsert>) =>
      db
        .update(workspaceMcpServers)
        .set(set)
        .where(eq(workspaceMcpServers.id, serverId));
    const listed = async (tools: string[]) => {
      const names = tools.map((tool) => `mcp__tracker__${tool}`);
      expect(await nextListed(asked(owner))).toEqual(names);
      await turn(1, { status: "running", ...asked(owner) });
      const callable = (await state()).personConnection?.tools ?? [];
      // What this session started with holds no `look`.
      expect(callable).toEqual(names.filter((name) => !name.endsWith("look")));
    };
    await listOf(false);
    await listed([TOOLS.owner, "look"]);
    await rule({ toolDefault: "read_only" });
    await listed(["look"]);
    await listOf(true);
    await listed([TOOLS.owner, "look"]);
    await rule({ toolChoices: { [TOOLS.owner]: "block" } });
    await listed(["look"]);
    await rule({ toolChoices: {} });
    await db.insert(agentMcpServerSettings).values({
      agentId: slackWorld.agentId,
      workspaceId: slackWorld.workspaceId,
      serverId,
      blockedTools: [TOOLS.owner],
      blockedAt: new Date(),
    });
    await listed(["look"]);
  });

  test("in a direct message, in Slack or on the web, too", async () => {
    await turn(1, { status: "running", ...asked(owner, inSlack()) });
    const { workspaceId, agentId } = slackWorld;
    const { scope } = await conversationTurnOf(db, {
      workspaceId,
      agentId,
      userId: owner,
    });
    await db
      .update(sessions)
      .set({ parentConversationId: scope.conversation_id })
      .where(eq(sessions.id, sessionId));
    expect(await whose()).toBe(owner);

    await db
      .update(surfaceBindings)
      .set({ surfaceKind: "dm", externalSurfaceId: null, home: false })
      .where(eq(surfaceBindings.agentId, agentId));
    await db
      .update(sessionLinks)
      .set({ sessionId, channelId: "D1" })
      .where(eq(sessionLinks.sessionId, slackWorld.sessionId));
    expect((await state()).answersIn).toEqual(["dm"]);
    expect(await whose()).toBe(owner);
  });

  test("not where anyone else reads the answers, from the next call on", async () => {
    for (const scope of ["workspace", "people", "team", "private_channel"]) {
      await db
        .update(sessionShares)
        .set({ scope })
        .where(eq(sessionShares.sessionId, sessionId));
      expect([scope, await whose()]).toEqual([scope, null]);
    }
    await db
      .update(sessionShares)
      .set({ scope: "private" })
      .where(eq(sessionShares.sessionId, sessionId));
    expect(await whose()).toBe(owner);
    // The session goes on in a channel's thread.
    await db
      .update(sessionLinks)
      .set({ sessionId })
      .where(eq(sessionLinks.sessionId, slackWorld.sessionId));
    await db
      .update(sessionShares)
      .set({ scope: "private_channel" })
      .where(eq(sessionShares.sessionId, sessionId));
    expect((await state()).audience?.kind).toBe("channels");
    expect(await whose()).toBeNull();
    expect(await nextListed(asked(owner))).toEqual(["mcp__tracker__create"]);
  });

  test("in one attached to a channel's thread, only on a server they last allowed there", async () => {
    const { workspaceId, agentId } = slackWorld;
    const [link] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.sessionId, slackWorld.sessionId));
    if (link === undefined) throw new Error("no link");
    const [install] = await db
      .select({ teamId: slackInstallations.teamId })
      .from(slackInstallations)
      .where(eq(slackInstallations.id, link.installationId));
    const threadTs = "1700000000.000100";
    await db.insert(threadPersonalSessions).values({
      sessionId,
      workspaceId,
      agentId,
      installationId: link.installationId,
      channelId: link.channelId,
      threadTs,
      requesterUserId: owner,
      postMode: "allow",
    });
    await turn(1, { status: "running", ...asked(owner, inSlack()) });
    expect(await whose()).toBeNull();
    expect(await nextListed(asked(owner, inSlack()))).toEqual([
      "mcp__tracker__create",
    ]);
    const chose = (chosen: "allow" | "decline", turnSequence: number) =>
      db.insert(mcpAccountAsks).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        serverId,
        sessionId: slackWorld.sessionId,
        turnSequence,
        requesterUserId: owner,
        requesterSlackUserId: "U0OWNER",
        slackTeamId: install?.teamId ?? "",
        slackChannelId: link.channelId,
        slackThreadTs: threadTs,
        offered: ["allow", "decline"],
        state: "chosen",
        chosen,
        remember: false,
        openedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        chosenAt: new Date(Date.now() + turnSequence * 1_000),
      });
    await chose("allow", 1);
    await turn(1, { status: "running", ...asked(owner, inSlack()) });
    expect(await whose()).toBe(owner);
    expect(await nextListed(asked(owner, inSlack()))).toEqual([
      "mcp__tracker__mine",
    ]);
    // Taken back: from the next call on.
    await chose("decline", 2);
    await turn(1, { status: "running", ...asked(owner, inSlack()) });
    expect(await whose()).toBeNull();
  });

  test("not in a preview, nor once the session is another's or its holder left", async () => {
    const inSession = (set: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(set).where(eq(sessions.id, sessionId));
    const inWorkspace = (disabledAt: Date | null) =>
      db
        .update(memberships)
        .set({ disabledAt })
        .where(eq(memberships.userId, owner));
    const taker = await member();
    await connect(`user:${taker}`, TOOLS.other);
    for (const [change, back] of [
      [() => inSession({ preview: true }), () => inSession({ preview: false })],
      [
        () => inSession({ createdByUserId: taker }),
        () => inSession({ createdByUserId: owner }),
      ],
      [
        () => inSession({ takeoverRequiredAt: new Date() }),
        () => inSession({ takeoverRequiredAt: null }),
      ],
      [() => inWorkspace(new Date()), () => inWorkspace(null)],
      [
        () =>
          db
            .update(users)
            .set({ disabledAt: new Date() })
            .where(eq(users.id, owner)),
        () =>
          db.update(users).set({ disabledAt: null }).where(eq(users.id, owner)),
      ],
    ] as const) {
      await change();
      expect(await whose()).toBeNull();
      await back();
      expect(await whose()).toBe(owner);
    }
  });

  test("not whoever took the session over, though only they asked since", async () => {
    const taker = await member();
    await connect(`user:${taker}`, TOOLS.other);
    await turn(1, asked(owner));
    await db
      .update(sessions)
      .set({ createdByUserId: taker })
      .where(eq(sessions.id, sessionId));
    attempt = await newAttempt();
    await turn(2, { status: "running", ...asked(taker) });
    expect(await whose()).toBeNull();
    // Asked by the same person in a session they started, it is used.
    await turn(1, asked(taker));
    expect(await whose()).toBe(taker);
  });

  test("not without the engine's classifier or the person to ask", async () => {
    const spec = (pin: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(pin).where(eq(sessions.id, sessionId));
    const pinned = sessionPinColumns();
    for (const [mode, theirs] of [
      ["auto", true],
      ["default", true],
      ["plan", false],
      ["bypassPermissions", false],
      ["acceptEdits", false],
      ["dontAsk", false],
    ] as const) {
      await spec({
        ...pinned,
        specSource: { ...pinned.specSource, permission_mode: mode as "auto" },
      });
      expect([mode, await whose()]).toEqual([mode, theirs ? owner : null]);
    }
    // Another model's session asks the person before each call.
    await spec(
      sessionPinColumns("gpt-5", {
        connection: {
          id: "gateway",
          kind: "litellm",
          endpoint: "https://gateway.example.com",
          billing: "none",
        },
      }),
    );
    expect(await whose()).toBe(owner);
    await spec({
      runtimeSpec: null,
      specSource: null,
      specSourceDigest: null,
      specDigest: null,
      status: "stopped",
    });
    expect(await whose()).toBeNull();
  });

  test("is as none once disconnected or to be signed in to again: the next turn is listed the next account's tools", async () => {
    for (const state of ["needs_reauth", "none"] as const) {
      await setConnection(`user:${owner}`, {
        state,
        reauthReason: state === "needs_reauth" ? "expired" : null,
      });
      expect(await whose()).toBeNull();
      expect(await nextListed(asked(owner))).toEqual(["mcp__tracker__create"]);
      await turn(1, { status: "running", ...asked(owner) });
    }
  });
});

test("signing in again is asked for only where the account would be used and no other is there", async () => {
  const askedFor = async (by: Partial<typeof turns.$inferInsert>) => {
    const listed = await nextListed(by);
    const names = (await startNow())?.sign_in_again?.map(({ name }) => name);
    return { listed, names };
  };
  await setConnection(`user:${owner}`, {
    state: "needs_reauth",
    reauthReason: "expired",
  });
  const elsewhere = {
    listed: ["mcp__tracker__create"],
    names: undefined,
  };
  expect(await askedFor(asked(owner))).toEqual(elsewhere);
  await setConnection("workspace", { state: "none" });
  expect(await askedFor(asked(owner))).toEqual({
    listed: [],
    names: ["tracker"],
  });
  const nothing = { listed: null, names: undefined };
  // It would not be used for another's words, nor where others read.
  expect(await askedFor(asked(await member()))).toEqual(nothing);
  await db.update(sessionShares).set({ scope: "workspace" });
  expect(await askedFor(asked(owner))).toEqual(nothing);
  await db.update(sessionShares).set({ scope: "private" });
  await setConnection(`user:${owner}`, { state: "none", reauthReason: null });
  expect(await askedFor(asked(owner))).toEqual(nothing);
});

describe("whose words the turns act on", () => {
  test("a turn is the person's own only when they asked for it themselves", async () => {
    const other = await member();
    const via = [{ agent_id: randomUUID(), release_id: randomUUID() }];
    const recovered = (id: string, kind = "user") => ({
      ...inConsole(),
      recovered_by: {
        principal: { kind, id },
        actor_user_id: id,
        agent_id: null,
      },
    });
    const key = { method: "personal_key", api_key_id: randomUUID() };
    const run = { method: "routine", slack_user_kind: "member" };
    const mention_id = randomUUID();
    const mentionRoot = { ...rootOf(asked(owner)), mention_id };
    const cases: [string, Partial<typeof turns.$inferInsert>, boolean][] = [
      ["in the console", asked(owner), true],
      ["in Slack", asked(owner, inSlack()), true],
      ["another person", asked(other), false],
      ["with no credential kept", asked(owner, null), false],
      ["with their own key", asked(owner, key), false],
      [
        "a key",
        { requesterKind: "api_key", requesterId: owner, requesterAuth: key },
        false,
      ],
      [
        "a routine of theirs",
        { requesterKind: "routine", requesterId: owner, requesterAuth: run },
        false,
      ],
      ["through another agent", asked(owner, { ...inConsole(), via }), false],
      ["run again by them", asked(owner, recovered(owner)), true],
      ["run again by another", asked(owner, recovered(other)), false],
      [
        "run again with their key",
        asked(owner, recovered(owner, "api_key")),
        false,
      ],
      [
        "run again by nobody known",
        asked(owner, { ...inConsole(), recovered_by: null }),
        false,
      ],
      [
        "what a wait of theirs woke",
        agentsOwn({
          method: "wait",
          wait_id: randomUUID(),
          root: rootOf(asked(owner)),
        }),
        true,
      ],
      [
        "what a wait of another's woke",
        agentsOwn({
          method: "wait",
          wait_id: randomUUID(),
          root: rootOf(asked(other)),
        }),
        false,
      ],
      [
        "what a wait of theirs through another agent woke",
        agentsOwn({
          method: "wait",
          wait_id: randomUUID(),
          root: rootOf(asked(owner), via),
        }),
        false,
      ],
      [
        "a comment on GitHub, in work of theirs",
        agentsOwn({ method: "github_mention", mention_id, root: mentionRoot }),
        false,
      ],
      [
        "what a wait of such a turn woke",
        agentsOwn({ method: "wait", wait_id: randomUUID(), root: mentionRoot }),
        false,
      ],
      [
        "what a push of nobody known led to",
        agentsOwn({
          method: "push_decision",
          push_request_id: randomUUID(),
          decision: "approve",
        }),
        false,
      ],
    ];
    for (const [name, by, theirs] of cases) {
      await turn(1, { status: "running", actorId: owner, ...by });
      expect([name, await whose()]).toEqual([name, theirs ? owner : null]);
      // Whom a receipt names as the account's is whom the turn is read as
      // asked by.
      if (theirs) expect([name, await askedBy(1)]).toEqual([name, owner]);
    }
    await turn(1, asked(other));
    expect(await askedBy(1)).toBe(other);
    await turn(1, { requesterKind: "api_key", requesterId: owner });
    expect(await askedBy(1)).toBeNull();
  });

  test("whatever else a turn was given has to be written by them, or by the agent", async () => {
    const other = await member();
    await account(owner, "UOWNER");
    await account(other, "UOTHER");
    const slack = (
      id: string,
      standing: "member" | "guest" | "unknown" = "member",
      team_id = "T1",
    ): TextAuthor => ({ kind: "slack_user", team_id, id, standing });
    const cases: [string, TextAuthor[], boolean][] = [
      ["theirs, on the web", [{ kind: "user", id: owner }], true],
      ["theirs, in Slack", [slack("UOWNER")], true],
      [
        "the agent's",
        [{ kind: "agent", id: slackWorld.agentId }, slack("UOWNER")],
        true,
      ],
      ["another's, on the web", [{ kind: "user", id: other }], false],
      ["another's, in Slack", [slack("UOWNER"), slack("UOTHER")], false],
      ["the same id of another team", [slack("UOWNER", "member", "T2")], false],
      ["theirs as a guest", [slack("UOWNER", "guest")], false],
      ["someone with no account linked", [slack("UNOBODY")], false],
      [
        "a bot's",
        [{ kind: "bot", team_id: "T1", id: "B1", standing: "member" }],
        false,
      ],
      ["nobody known", [UNKNOWN_AUTHOR], false],
      ["not recorded", [UNRECORDED_AUTHOR], false],
    ];
    for (const [name, textAuthors, theirs] of cases) {
      await turn(1, { status: "running", ...asked(owner), textAuthors });
      expect([name, await whose()]).toEqual([name, theirs ? owner : null]);
    }
  });

  test("another's answer to what a turn asked counts as their words", async () => {
    const answer = async (userId: string) => {
      await db.delete(pendingRequests);
      await request({ answeredBy: { actor_user_id: userId } });
    };
    await answer(owner);
    expect(await whose()).toBe(owner);
    await answer(await member());
    expect(await whose()).toBeNull();
  });

  test("another's words keep the account out for as long as the attempt that took them in, and no longer", async () => {
    const other = await member();
    await turn(1, asked(other));
    await turn(2, { status: "running", ...asked(owner) });
    await db
      .update(turns)
      .set({ actorId: owner })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
    expect(await whose()).toBeNull();
    expect(await nextListed(asked(owner), 3, attempt)).toEqual([
      "mcp__tracker__create",
    ]);
    await turn(2, {});
    expect(await nextListed(asked(owner), 3)).toEqual(["mcp__tracker__mine"]);
    attempt = await newAttempt();
    await turn(3, { status: "running", ...asked(owner) });
    expect(await whose()).toBe(owner);

    // The agent goes on by itself: all the session was told counts again.
    await turn(3, asked(owner));
    await turn(4, { status: "running", ...agentsOwn() });
    expect(await whose()).toBeNull();
  });

  test("the agent going on by itself keeps it while nobody else was ever heard", async () => {
    await turn(1, asked(owner));
    attempt = await newAttempt();
    await turn(2, { status: "running", ...agentsOwn() });
    expect(await whose()).toBe(owner);
    expect(await askedBy(2)).toBe(owner);
  });
});

/** A permission request of turn 1 for the server's tool, allowed, or as told. */
async function request(
  set: Partial<typeof pendingRequests.$inferInsert> = {},
): Promise<string> {
  const [of] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  if (of === undefined) throw new Error("no turn");
  const requestId = randomUUID();
  await db.insert(pendingRequests).values({
    requestId,
    sessionId,
    turnId: of.id,
    attemptId: attempt,
    kind: "permission",
    tool: "mcp__tracker__create",
    payload: { kind: "permission", tool: "mcp__tracker__create" },
    inputHash: "hash",
    expiresAt: new Date(),
    answer: { kind: "permission", decision: "allow" },
    answeredAt: new Date(Date.now() - 60_000),
    answeredBy: { actor_user_id: owner },
    answerSurface: "web",
    answerDecisionId: randomUUID(),
    ...set,
  });
  return requestId;
}

describe("an allow the attempt still acts on, given before the account was connected", () => {
  const kept = { sessionAllowSubject: { actor_user_id: "someone" } };

  test("keeps the account out of that attempt alone, and of that server alone", async () => {
    await request({ ...kept, tool: "mcp__tracker2__create" });
    await request({ ...kept, tool: "Bash" });
    // Allowed once: it is spent on the call it was asked for.
    await request();
    await request({
      ...kept,
      answer: { kind: "permission", decision: "deny" },
    });
    expect(await whose()).toBe(owner);

    await request(kept);
    expect(await whose()).toBeNull();
    expect(await nextListed(asked(owner), 2, attempt)).toEqual([
      "mcp__tracker__create",
    ]);
    attempt = await newAttempt();
    await turn(2, { status: "running", ...asked(owner) });
    expect(await whose()).toBe(owner);
  });

  test("does not once it was given for the account as it is connected now", async () => {
    await request({ ...kept, answeredAt: new Date(Date.now() + 60_000) });
    expect(await whose()).toBe(owner);
    // Signed in to again since, it may be another account.
    await setConnection(`user:${owner}`, {
      connectedAt: new Date(Date.now() + 120_000),
      generation: 4,
    });
    expect(await whose()).toBeNull();
  });

  test("does when a parked turn's allow was carried to this attempt", async () => {
    const requestId = await request();
    const parked = attempt;
    attempt = await newAttempt();
    const turnId = await turn(2, { status: "running", ...asked(owner) });
    const grant = (attemptId: string) =>
      db
        .insert(permissionGrants)
        .values({ requestId, sessionId, turnId, attemptId })
        .onConflictDoUpdate({
          target: permissionGrants.requestId,
          set: { attemptId },
        });
    await grant(parked);
    expect(await whose()).toBe(owner);
    await grant(attempt);
    expect(await whose()).toBeNull();
  });
});

test("a call on the account is recorded under it while that connection stands", async () => {
  const read = await state();
  const own = read.personConnection;
  if (own === null) throw new Error("no account");
  const call = async (generation: number) => {
    const id = randomUUID();
    const outcome = await createPostgresWorkspaceMcpEgressStore(db).recordCall({
      id,
      ownerId: read.ownerId,
      sessionId,
      turnId: read.turnId,
      actor: read.actor,
      result: {
        attempt_id: attempt,
        agent_id: read.agentId,
        release_id: read.releaseId,
        server_id: "tracker",
        workspace_server_id: serverId,
        connection_generation: generation,
        connection_owner: "user",
        connection_user_id: own.userId,
        connection_auth_kind: own.authKind,
        tool: "mine",
        place: read.answersIn,
      },
    });
    const [row] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, id));
    return { outcome, result: row?.result };
  };
  expect(await call(own.generation)).toMatchObject({
    outcome: "recorded",
    result: { connection_owner: "user", connection_user_id: owner },
  });
  expect(await call(own.generation - 1)).toEqual({
    outcome: "reconnected",
    result: undefined,
  });
  await setConnection(`user:${owner}`, { state: "none" });
  expect((await call(own.generation)).outcome).toBe("reconnected");
  // The record is the session's from before the call goes out, whatever
  // becomes of the connection, and no other session's.
  expect(await ownAccountsUsedIn(db, [sessionId])).toEqual([owner]);
  expect(await ownAccountsUsedIn(db, [slackWorld.sessionId])).toEqual([]);
  expect(
    await ownAccountsUsedIn(db, [slackWorld.sessionId, sessionId]),
  ).toEqual([owner]);
});

test("whose accounts a session holds is asked at once, however much work it was told of", async () => {
  const { ownerId } = await state();
  let sent = 0;
  const counted = drizzle(client, {
    schema,
    logger: { logQuery: () => void sent++ },
  }) as unknown as Database;
  const held = async () => {
    sent = 0;
    return { people: await ownAccountsHeldIn(counted, sessionId), sent };
  };
  /** The session is told of work that called on `account`, or on the shared. */
  const toldOfWork = async (account?: string) => {
    const workId = await privateSession(owner);
    await insertUnlinkedReceipt(db, {
      id: randomUUID(),
      ownerId,
      requestId: null,
      operation: "call_mcp",
      targetRef: { session_id: workId, turn_id: "1", request_id: null },
      status: "accepted",
      result: {
        connection_owner: account === undefined ? "workspace" : "user",
        connection_user_id: account,
      },
      actor: null,
      createdAt: new Date(Date.now() + 1_000),
    });
    await db.insert(agentWorkReads).values({ sessionId, workId });
  };
  await toldOfWork("one");
  const one = await held();
  expect(one.people).toEqual(["one"]);
  for (const account of ["two", undefined, "three", "one"]) {
    await toldOfWork(account);
  }
  const many = await held();
  expect(many.people.sort()).toEqual(["one", "three", "two"]);
  expect(many.sent).toBe(one.sent);
});

test("why the person's own account was not used is told where it would have come first, and nowhere else", async () => {
  const unused = async () => (await state()).ownAccountUnused;
  await connect(`agent:${slackWorld.agentId}`);
  expect(await unused()).toBeNull();
  await setConnection(`user:${owner}`, {
    state: "needs_reauth",
    reauthReason: "expired",
  });
  expect(await unused()).toEqual({ reason: "sign_in_again" });
  await db
    .delete(workspaceMcpConnections)
    .where(eq(workspaceMcpConnections.subject, `user:${owner}`));
  expect(await unused()).toEqual({
    reason: "not_connected",
    writes: [TOOLS.workspace],
  });
  await setConnection(`agent:${slackWorld.agentId}`, {
    toolList: {
      tools: [{ name: TOOLS.workspace, description: null, readOnly: true }],
      skipped: 0,
      unlistable: null,
      incomplete: null,
      generation: 3,
      readAt: new Date().toISOString(),
    },
  });
  expect(await unused()).toEqual({ reason: "not_connected", writes: [] });
  // Another's words would have kept it out anyway.
  await turn(1, { status: "running", ...asked(await member()) });
  expect(await unused()).toBeNull();
});

test("a turn names each server it called on another account once, from its own calls alone", async () => {
  const { ownerId } = await state();
  const call = (server: string, result: object, turnId = "1") =>
    insertUnlinkedReceipt(db, {
      id: randomUUID(),
      ownerId,
      requestId: null,
      operation: "call_mcp",
      targetRef: { session_id: sessionId, turn_id: turnId, request_id: null },
      status: "accepted",
      result: { server_id: server, ...result },
    });
  const read = async () =>
    (await createPostgresSessionReader(db).getTurn(ownerId, sessionId, "1"))
      ?.own_accounts_unused;
  await call("quiet", { connection_owner: "agent" });
  await call(
    "later",
    { connection_owner: "agent", own_account_unused: "not_connected" },
    "2",
  );
  expect(await read()).toBeUndefined();
  for (let calls = 0; calls < 2; calls += 1) {
    await call("tracker", {
      connection_owner: "workspace",
      own_account_unused: "sign_in_again",
    });
    await call("docs", {
      connection_owner: "agent",
      own_account_unused: "not_connected",
    });
  }
  expect(await read()).toEqual([
    { server: "docs", reason: "not_connected", used: "agent" },
    { server: "tracker", reason: "sign_in_again", used: "workspace" },
  ]);
});

test("a turn's notices stand as its session does: up, gone on from wherever that was asked, then over", async () => {
  const { ownerId } = await state();
  await insertUnlinkedReceipt(db, {
    id: randomUUID(),
    ownerId,
    requestId: null,
    operation: "call_mcp",
    targetRef: { session_id: sessionId, turn_id: "1", request_id: null },
    status: "failed",
    result: {
      server_id: "tracker",
      workspace_server_id: serverId,
      told: { server: "tracker", reason: "reconnect", account: "own" },
    },
  });
  await turn(1, {
    status: "failed",
    terminalReason: "worker_gone",
    ...asked(owner),
  });
  const reader = createPostgresSessionReader(db);
  const notices = async () => {
    const one = await reader.getTurn(ownerId, sessionId, "1");
    const listed = await reader.listTurns(ownerId, sessionId, { limit: 10 });
    expect(listed?.items.find((item) => item.turn_id === "1")?.notices).toEqual(
      one?.notices,
    );
    return one?.notices;
  };
  const account = {
    name: "reconnect_account",
    standing: "up",
    server: "tracker",
    only_you: true,
  } as const;
  expect(await notices()).toEqual([
    { name: "cut_off", standing: "up" },
    account,
  ]);
  // Connected again on their own page: nothing asks them to, until it ends too.
  const since = { connectedAt: new Date(Date.now() + 1_000) };
  await setConnection("workspace", since);
  expect(await notices()).toHaveLength(2);
  await setConnection(`user:${owner}`, since);
  expect(await notices()).toEqual([{ name: "cut_off", standing: "up" }]);
  await setConnection(`user:${owner}`, {
    state: "needs_reauth",
    reauthReason: "expired",
  });
  expect(await notices()).toHaveLength(2);
  // One stopped before it began carried nothing on.
  await turn(2, { status: "cancelled", startedAt: null, ...asked(owner) });
  expect(await notices()).toHaveLength(2);
  // Pressed in Slack: it waits its turn, and the console asks no more.
  await turn(2, { status: "queued", startedAt: null, ...asked(owner) });
  expect(await notices()).toEqual([
    { name: "cut_off", standing: "went_on" },
    account,
  ]);
  await turn(2, { status: "running", ...asked(owner) });
  expect(await notices()).toEqual([{ name: "cut_off", standing: "went_on" }]);
  await db
    .update(sessions)
    .set({ admissionState: "closed" })
    .where(eq(sessions.id, sessionId));
  expect(await notices()).toEqual([{ name: "cut_off", standing: "over" }]);
});

test("an audit read is told whose connection each of a turn's tools used, from the calls on record", async () => {
  const { ownerId } = await state();
  const accounts = (turnId: string, of = ownerId) =>
    auditReads(db).auditMcpAccounts(of, sessionId, turnId);
  const call = (
    turnId: string,
    tool: string,
    connection_owner: string | undefined,
    { server = "tracker", status = "accepted" } = {},
  ) =>
    insertUnlinkedReceipt(db, {
      id: randomUUID(),
      ownerId,
      requestId: null,
      operation: "call_mcp",
      targetRef: { session_id: sessionId, turn_id: turnId, request_id: null },
      status: status as "accepted",
      result: { server_id: server, tool, connection_owner },
      actor: null,
    });
  await turn(1, { ...asked(owner), endedAt: new Date() });
  await turn(2, asked(owner));
  await call("1", "read", "workspace");
  await call("1", "read", "agent");
  // Refused before a connection was chosen: nothing came back on one.
  await call("1", "read", undefined, { status: "failed" });
  await call("1", "open", undefined, { server: "github" });
  expect(await accounts("1")).toEqual({
    tools: [{ server: "tracker", tool: "read", account: "shared" }],
    beforeOrIn: false,
  });

  await call("2", "read", "workspace");
  await call("2", "read", "user");
  await call("2", "old", undefined);
  // Neither is the built-in server whose name it begins with.
  await call("2", "send", undefined, { server: "github_" });
  await call("2", "send", "user", { server: "werft_" });
  expect(await accounts("2")).toEqual({
    tools: [
      { server: "github_", tool: "send", account: "unrecorded" },
      { server: "tracker", tool: "old", account: "unrecorded" },
      { server: "tracker", tool: "read", account: "personal" },
      { server: "werft_", tool: "send", account: "personal" },
    ],
    beforeOrIn: true,
  });
  expect(await accounts("2", randomUUID())).toEqual({
    tools: [],
    beforeOrIn: false,
  });
  // A later turn may read again what an earlier one had kept in a file.
  await turn(3, asked(owner));
  expect(await accounts("3")).toEqual({ tools: [], beforeOrIn: true });
});

test("an audit read of a turn is told of the calls made after it ended, however late, until a later turn starts", async () => {
  const { ownerId } = await state();
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const call = (connection_owner: string, minutes: number, turnId?: string) =>
    insertUnlinkedReceipt(db, {
      id: randomUUID(),
      ownerId,
      requestId: null,
      operation: "call_mcp",
      targetRef: {
        session_id: sessionId,
        turn_id: turnId ?? null,
        request_id: null,
      },
      status: "accepted",
      result: { server_id: "tracker", tool: "read", connection_owner },
      actor: null,
      createdAt: ago(minutes),
    });
  const read = (of: string) =>
    auditReads(db).auditMcpAccounts(ownerId, sessionId, of);
  const readBy = (account: "personal" | "shared") => [
    { server: "tracker", tool: "read", account },
  ];
  await db
    .update(sessions)
    .set({ createdAt: ago(60) })
    .where(eq(sessions.id, sessionId));
  await turn(1, { ...asked(owner), startedAt: ago(50), endedAt: ago(49) });

  // What went on after the turn called on the shared account, then its own.
  await call("workspace", 40);
  expect(await read("1")).toEqual({
    tools: readBy("shared"),
    beforeOrIn: false,
  });
  await call("user", 30);
  const own = { tools: readBy("personal"), beforeOrIn: true };
  expect(await read("1")).toEqual(own);

  // The later turn is after it, and is not told of it as its own call.
  await turn(2, { ...asked(owner), startedAt: ago(20), endedAt: ago(19) });
  expect(await read("1")).toEqual(own);
  expect(await read("2")).toEqual({ tools: [], beforeOrIn: true });
});

test("a turn is not told of a later one's calls, unless that one ran first", async () => {
  const { ownerId } = await state();
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);
  await db
    .update(sessions)
    .set({ createdAt: ago(600) })
    .where(eq(sessions.id, sessionId));
  await turn(1, { ...asked(owner), startedAt: ago(300), endedAt: ago(200) });
  await turn(2, { ...asked(owner), startedAt: ago(190), endedAt: ago(100) });
  await insertUnlinkedReceipt(db, {
    id: randomUUID(),
    ownerId,
    requestId: null,
    operation: "call_mcp",
    targetRef: { session_id: sessionId, turn_id: "2", request_id: null },
    status: "accepted",
    result: { server_id: "tracker", tool: "read", connection_owner: "user" },
    actor: null,
    createdAt: ago(180),
  });
  const read = () => auditReads(db).auditMcpAccounts(ownerId, sessionId, "1");
  expect(await read()).toEqual({ tools: [], beforeOrIn: false });
  await turn(1, { ...asked(owner), startedAt: ago(90), endedAt: ago(80) });
  expect(await read()).toEqual({ tools: [], beforeOrIn: true });
});

test("an audit read is told of a call by an unrecorded connection alone, and of one in a session whose words this one holds", async () => {
  const { ownerId } = await state();
  const accounts = (of: string) =>
    auditReads(db).auditMcpAccounts(ownerId, of, "1");
  const minutes = (n: number) => new Date(Date.now() + n * 60_000);
  const call = (of: string, connection_owner?: string, at = 0) =>
    insertUnlinkedReceipt(db, {
      id: randomUUID(),
      ownerId,
      requestId: null,
      operation: "call_mcp",
      targetRef: { session_id: of, turn_id: "1", request_id: null },
      status: "accepted",
      result: { server_id: "tracker", tool: "read", connection_owner },
      actor: null,
      createdAt: minutes(at),
    });
  await turn(1, asked(owner));
  expect(await accounts(sessionId)).toEqual({ tools: [], beforeOrIn: false });
  await call(sessionId);
  expect(await accounts(sessionId)).toMatchObject({ beforeOrIn: true });
  await call(sessionId, "user");

  // Copied from it before, and copied again: the calls each came after.
  const forkOf = async (source: string, at: number, carried = false) => {
    const id = await privateSession(owner);
    await db
      .update(sessions)
      .set({
        ...(carried ? {} : { forkedFromSessionId: source }),
        createdAt: minutes(at),
      })
      .where(eq(sessions.id, id));
    if (carried) {
      // As a purge leaves it: which session, and none of its words.
      await db.insert(sessionCarriedTurns).values({
        sessionId: id,
        position: 0,
        fromSessionId: source,
        saidAt: minutes(at),
      });
    }
    await db
      .insert(turns)
      .values({ sessionId: id, sequence: 1, message: "go", status: "running" })
      .onConflictDoNothing();
    return id;
  };
  const before = await forkOf(sessionId, -1);
  expect(await accounts(before)).toEqual({ tools: [], beforeOrIn: false });
  expect(await ownAccountsUsedIn(db, [before])).toEqual([]);
  const copied = await forkOf(sessionId, 1);
  const again = await forkOf(copied, 2);
  const carried = await forkOf(sessionId, 1, true);
  const carriedAgain = await forkOf(carried, 2, true);
  const copyOfCarried = await forkOf(carried, 2);
  for (const id of [copied, again, carried, carriedAgain, copyOfCarried]) {
    // Its own turn of the same number called none of them.
    expect(await accounts(id)).toEqual({ tools: [], beforeOrIn: true });
    expect(await ownAccountsUsedIn(db, [id])).toEqual([""]);
  }
});
