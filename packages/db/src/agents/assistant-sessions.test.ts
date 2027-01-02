import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AuthorizationAction, SessionId } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  sessionObjectPrefix,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { turnPlacesWithoutChannels } from "../access-control/session-shares.ts";
import { createPostgresConversationAccess } from "../conversations/conversation-access.ts";
import { createPostgresConversationHandingStore } from "../conversations/handoff-turns.ts";
import {
  createDatabaseIdentityReader,
  createPostgresSessionShareStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, apiKeys, sessionShares, workspaces } from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { finishTurn, testWorkerGateway } from "../testing/gateway.ts";
import { idOf, person } from "../testing/people.ts";
import { claimLaunch } from "../testing/sessions.ts";
import {
  makeFixtureRelease,
  testSessionCatalog,
} from "../testing/spec-pins.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let agentRelease: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  work = dmWork(db, world);
  agentRelease = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
  });
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

const policy = () =>
  createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    sessions: createPostgresSessionShareStore(db),
    conversations: createPostgresConversationAccess(db, {
      members: { subject: async () => null },
      channelMembers: { isMember: async () => false },
    }),
  });

const may = async (
  caller: Caller,
  action: AuthorizationAction,
  sessionId: string,
) =>
  (
    await policy().authorize({
      subject: caller.subject,
      action,
      resource: {
        kind: "session",
        id: sessionId,
        owner_scope: world.workspaceId,
      },
      request_id: randomUUID(),
    })
  ).reason_code;

/** The session of the work a person's talk asked for. */
async function asked(dm: Dm): Promise<SessionId> {
  const { turnId } = await dm.writeOnWeb("look into it");
  await dm.askedForWork(turnId);
  expect(await work.effects(dm).spawn(turnId)).toBe("opened");
  const thread = (await work.threadsOf(dm)).at(-1);
  if (thread === undefined) throw new Error("no thread");
  return thread.session_id as SessionId;
}

const start = (caller: Caller, scope?: "workspace" | "private") =>
  work.createSession(caller, {
    idempotencyKey: randomUUID(),
    body: { message: "look into it" },
    ...(scope && { shareScope: scope }),
  } as unknown as Parameters<typeof work.createSession>[1]);

const scopeOf = async (sessionId: string) =>
  (
    await db
      .select({ scope: sessionShares.scope })
      .from(sessionShares)
      .where(eq(sessionShares.sessionId, sessionId))
  ).map(({ scope }) => scope);

describe("a session of the assistant", () => {
  test("is read, controlled and answered by its person and by no one else, a workspace owner included", async () => {
    const dm = await world.person();
    const sessionId = await asked(dm);
    const { caller } = work.effects(dm);
    const others = [
      work.effects(await world.person()).caller,
      await person(db, world.workspaceId, "owner"),
    ];
    for (const action of [
      "session.read",
      "session.control",
      "session.submit",
      "session.approve",
      "session.share",
    ] as const) {
      expect([action, await may(caller, action, sessionId)]).toEqual([
        action,
        "ok",
      ]);
      for (const other of others) {
        expect([action, await may(other, action, sessionId)]).toEqual([
          action,
          "not_found",
        ]);
      }
    }
    const [place] = await turnPlacesWithoutChannels(
      db,
      (turnRowId) =>
        sql`${turnRowId} IN (SELECT id FROM turns WHERE session_id = ${sessionId}::uuid)`,
    );
    expect(place).toMatchObject({
      place: "private_session",
      holderUserId: dm.userId,
    });
  });

  test("is read past its person by the primary owner alone, who says why, and so is the talk", async () => {
    const { workspaceId } = world;
    const [owner, primary] = [
      await person(db, workspaceId, "owner"),
      await person(db, workspaceId, "owner"),
    ];
    await db
      .update(workspaces)
      .set({ primaryOwnerUserId: idOf(primary) })
      .where(eq(workspaces.id, workspaceId));
    const dm = await world.person();
    const colleague = work.effects(await world.person()).caller;
    const sessionId = await asked(dm);
    const audit = async (caller: Caller, why: boolean) =>
      Promise.all(
        [
          { kind: "session" as const, id: sessionId },
          { kind: "conversation" as const, id: dm.conversationId },
        ].map(
          async (resource) =>
            (
              await policy().authorize({
                subject: {
                  ...caller.subject,
                  ...(why && {
                    justification: "a report of a leak",
                    justification_category: "security_incident" as const,
                    justification_reference: "case 1",
                  }),
                },
                action: "session.audit_read",
                resource: { ...resource, owner_scope: workspaceId },
                request_id: randomUUID(),
              })
            ).reason_code,
        ),
      );
    expect(await audit(primary, true)).toEqual(["ok", "ok"]);
    expect(await audit(primary, false)).toEqual([
      "justification_required",
      "justification_required",
    ]);
    for (const other of [owner, colleague]) {
      expect(await audit(other, true)).not.toContain("ok");
    }
    // What there is to read is listed by its number, and nothing is told of it.
    const { items } = await createPostgresSessionShareStore(db).auditTargets({
      workspaceId,
      ownerId: workspaceId,
      userId: dm.userId,
      viewer: {
        userId: idOf(primary),
        apiKeyId: null,
        agentIds: [world.agentId],
      },
      limit: 10,
    });
    expect(new Set(items.map(({ id }) => id))).toEqual(
      new Set<string>([sessionId, dm.conversationId]),
    );
    expect(JSON.stringify(items)).not.toContain("look into it");
  });

  test("[보안] is worked on by a worker that reaches nothing of another person's", async () => {
    const gateway = testWorkerGateway(db, testSessionCatalog());
    const working = async (words: string) => {
      const dm = await world.person();
      const { sessionId } = await work.askedFor(dm, words);
      const { claimed, worker } = await claimLaunch(db, gateway, sessionId);
      return { sessionId, worker, store: claimed.object_store.access };
    };
    const [mine, theirs] = [
      await working("sort my letters"),
      await working("plan my trip"),
    ];
    await expect(
      gateway.nextInput(mine.worker.principal, theirs.worker.scope),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const next = await gateway.nextInput(
      mine.worker.principal,
      mine.worker.scope,
    );
    expect(JSON.stringify(next)).toContain("sort my letters");
    expect(JSON.stringify(next)).not.toContain("plan my trip");
    const files = await gateway.authorizeObjectAccess({
      token: mine.store.token,
    });
    expect(files.scope).toBe(sessionObjectPrefix(mine.sessionId));
    // Its one session done, it is handed no other to go on with.
    await finishTurn(gateway, mine.worker, next.input?.turn_id ?? "");
    expect(
      (await gateway.nextInput(mine.worker.principal, mine.worker.scope)).input,
    ).toBeNull();
  });

  test("is private whatever its start asks for", async () => {
    const { caller } = work.effects(await world.person());
    for (const scope of [undefined, "workspace", "private"] as const) {
      const { session_id } = await start(caller, scope);
      expect(await scopeOf(session_id)).toEqual(["private"]);
    }
  });

  test("is never opened to anyone, by a share or by a write past it", async () => {
    const dm = await world.person();
    const colleague = await world.person();
    const sessionId = await asked(dm);
    const { set } = createPostgresSessionShareStore(db);
    const change = {
      principal: work.effects(dm).caller,
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      sessionId,
      updatedBy: dm.userId,
      receiptId: randomUUID(),
      userIds: [] as string[],
      teamIds: [],
    };
    for (const to of [
      { scope: "workspace" as const },
      { scope: "people" as const, userIds: [colleague.userId] },
    ]) {
      expect(await set({ ...change, ...to })).toEqual({
        outcome: "private_fixed",
      });
    }
    expect((await set({ ...change, scope: "private" })).outcome).toBe(
      "unchanged",
    );
    await expect(
      client.query(
        "UPDATE session_shares SET scope = 'workspace' WHERE session_id = $1",
        [sessionId],
      ),
    ).rejects.toMatchObject({
      constraint: "session_shares_keep_assistant_private",
    });
    expect(await scopeOf(sessionId)).toEqual(["private"]);
  });

  test("is started by a person and never by a key, their own included", async () => {
    const owner = await person(db, world.workspaceId, "owner");
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      kind: "personal",
      name: "key",
      scopes: ["sessions:write"],
      createdByUserId: idOf(owner),
    });
    const key = callerFor(
      {
        kind: "api_key",
        id: keyId,
        owner_id: world.workspaceId,
        workspace_id: world.workspaceId,
        scopes: ["sessions:write"],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: idOf(owner), kind: "personal" },
    );
    await expect(start(key)).rejects.toThrow("agent_private");
    expect((await start(owner)).session_id).toBeString();
  });
});

test("[보안] a session of the assistant is read with its person's own key, and with nobody else's, an owner's included", async () => {
  const dm = await world.person();
  const sessionId = await asked(dm);
  const keyOf = async (creatorId: string) => {
    const keyId = randomUUID();
    await db.insert(apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(randomUUID()),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      kind: "personal",
      name: "key",
      scopes: ["sessions:read"],
      createdByUserId: creatorId,
    });
    return callerFor(
      {
        kind: "api_key",
        id: keyId,
        owner_id: world.workspaceId,
        workspace_id: world.workspaceId,
        scopes: ["sessions:read"],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId, kind: "personal" },
    );
  };
  const owner = await person(db, world.workspaceId, "owner");
  const colleague = await world.person();
  expect(await may(await keyOf(dm.userId), "session.read", sessionId)).toBe(
    "ok",
  );
  for (const other of [colleague.userId, idOf(owner)]) {
    expect(await may(await keyOf(other), "session.read", sessionId)).toBe(
      "not_found",
    );
  }
});

describe("the assistant and other agents", () => {
  test("a turn of the assistant hands no work on, and an agent's may", async () => {
    const turnOf = async (of: typeof world) => {
      const { turnId } = await (await of.person()).writeOnWeb("ask them");
      return createPostgresConversationHandingStore(
        db,
        of.secretKey,
      ).handingTurn(turnId);
    };
    expect(await turnOf(world)).toMatchObject({ assistant: true });
    expect(await turnOf(await dmTalkWorld(db))).toMatchObject({
      assistant: false,
      // No one it may hand work on for: nothing is kept of what was asked.
      asker: null,
      askedText: null,
    });
  });

  test.each([
    ["api_keys", "agent_id", "", ""],
    ["agent_handoffs", "receiver_agent_id", "", ""],
    ["agent_github_settings", "agent_id", "", ""],
    ["surface_bindings", "agent_id", ", surface", ", 'slack'"],
    ["conversations", "agent_id", ", kind", ", 'channel'"],
    ["memory_folders", "agent_id", ", kind", ", 'everyone'"],
    ["memory_folders", "agent_id", ", kind", ", 'team'"],
    ["workspace_mcp_connections", "subject", "", ""],
    ["api_connection_keys", "subject", "", ""],
  ])(
    "the assistant has no row in %s by its %s",
    async (table, column, more, values) => {
      const [other] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.activeReleaseId, agentRelease));
      const written = (agentId: string) =>
        client
          .query(
            `INSERT INTO ${table} (${column}${more}) VALUES ('${column === "subject" ? "agent:" : ""}${agentId}'${values})`,
          )
          .then(
            () => "written",
            ({ constraint, code }: { constraint?: string; code: string }) =>
              constraint ?? code,
          );
      // The other agent's row is short of the rest of its columns alone.
      expect(await written(world.agentId)).toMatch(/_not_(of|to)_assistant$/);
      expect(await written(other?.id ?? "")).not.toMatch(/assistant/);
    },
  );
});
