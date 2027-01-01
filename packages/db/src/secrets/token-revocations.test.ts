import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AgentId } from "@werft-ai/contracts";
import {
  type Caller,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  OutboundRefusedError,
  SecretKey,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpOAuthPin,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceMcpStore } from "../extensions/mcp/workspace-mcp.ts";
import {
  createPostgresAgentStore,
  createPostgresManagingTeamStore,
  createPostgresMemberStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { mcpTokenRevocations, receipts, secretValues } from "../schema.ts";
import {
  mcpPin,
  mcpServer,
  mcpSignIn,
  personOf,
  REVOKE_URL,
} from "../testing/departing-member.ts";
import { allowFor } from "../testing/member-manage-allow.ts";
import {
  acting,
  idOf,
  joinTeam,
  newTeam,
  newWorkspaceAdmin,
  person,
} from "../testing/people.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresMcpTokenRevocationStore } from "./token-revocations.ts";

describe("telling a service to revoke the token of a connection that ended", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  /** A server in a workspace of its own, and what the service answers. */
  async function world(pin?: Partial<WorkspaceMcpOAuthPin>) {
    const workspaceId = randomUUID();
    await fixtureRelease(db, workspaceId);
    const [agent] = await db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(eq(schema.agents.workspaceId, workspaceId));
    if (!agent) throw new Error("no agent");
    const admin = await person(db, workspaceId, "owner");
    const member = await person(db, workspaceId, "member");
    const serverId = await mcpServer(db, key, admin, mcpPin(pin));
    const answers: { status: number } = { status: 200 };
    const told: string[] = [];
    const logged: unknown[] = [];
    const store = createPostgresWorkspaceMcpStore(db, key);
    const service = createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store,
      tokenRevocations: createPostgresMcpTokenRevocationStore(db, key),
      secretStoreOn: true,
      remote: {
        allowsUrl: () => true,
        async http({ url, body }) {
          expect(url).toBe(REVOKE_URL);
          told.push(new URLSearchParams(body).get("token") ?? "");
          if (answers.status >= 500) {
            throw new OutboundRefusedError("answered", "The server failed", {
              status: answers.status,
            });
          }
          return { status: answers.status, headers: new Headers(), text: "" };
        },
      },
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: (id) => `https://console.example.com/mcp/${id}/callback`,
      logger: { warn: (...line) => void logged.push(line) },
    });
    const mine = eq(mcpTokenRevocations.workspaceId, workspaceId);
    return {
      workspaceId,
      agentId: agent.id as AgentId,
      admin,
      member,
      serverId,
      answers,
      told,
      logged,
      store,
      service,
      signIn: (
        by: Caller,
        subject: Parameters<typeof mcpSignIn>[4] = personOf(by),
      ) => mcpSignIn(db, key, serverId, by, subject),
      disable: (on: Database = db) =>
        createPostgresMemberStore(on).setAccess({
          decision: allowFor(acting(admin)),
          actor: acting(admin),
          userId: idOf(member),
          scope: "membership",
          disabled: true,
          reason: null,
          receiptId: randomUUID(),
        }),
      archive: (on: Database = db) =>
        createPostgresAgentStore(on, "disabled").archive({
          principal: admin,
          workspaceId,
          agentId: agent.id,
          deletedBy: idOf(admin),
        }),
      /** Gives the agent to a team that `member` manages. */
      move: async (on: Database = db) => {
        const teamId = await newTeam(db, admin);
        await joinTeam(db, admin, teamId, member, "manager");
        const moved = await createPostgresManagingTeamStore(on).set({
          actor: acting(admin),
          receiptId: randomUUID(),
          agentId: agent.id,
          teamId,
          keep: {},
        });
        expect(moved.outcome).toBe("set");
      },
      left: () => db.select().from(mcpTokenRevocations).where(mine),
      /** As if so long had passed since the token was set aside. */
      pass: (interval: string) =>
        db
          .update(mcpTokenRevocations)
          .set({
            createdAt: sql`${mcpTokenRevocations.createdAt} - ${interval}::interval`,
            nextAt: sql`${mcpTokenRevocations.nextAt} - ${interval}::interval`,
          })
          .where(mine),
      said: async (field: "outcome" | "subject") =>
        (
          await db
            .select({ result: receipts.result })
            .from(receipts)
            .where(
              and(
                eq(receipts.ownerId, workspaceId),
                eq(receipts.operation, "revoke_mcp_token"),
              ),
            )
        ).map(({ result }) => (result as Record<string, string>)[field]),
      async outcomes() {
        return this.said("outcome");
      },
      account: (subject: string, email: string, of: string = serverId) =>
        db.execute(sql`
          UPDATE workspace_mcp_connections SET account = jsonb_build_object(
            'generation', generation, 'email', ${email}::text, 'service', false)
          WHERE server_id = ${of}::uuid AND subject LIKE ${subject}`),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const agentSubject = (w: World) =>
    ({ kind: "agent", agentId: w.agentId }) as const;

  const agentRef = (w: World) => `agent:${w.agentId}`;

  test.each<
    [string, (w: World) => string, (w: World) => Promise<[string, unknown]>]
  >([
    [
      "a member is disabled",
      (w) => `user:${idOf(w.member)}`,
      async (w) => [await w.signIn(w.member), await w.disable()],
    ],
    [
      "a connection is taken off",
      () => "workspace",
      async (w) => [
        await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE),
        await w.service.disconnect(w.admin, w.serverId),
      ],
    ],
    [
      "an agent is deleted",
      agentRef,
      async (w) => [
        await w.signIn(w.admin, agentSubject(w)),
        await w.archive(),
      ],
    ],
    [
      "an agent goes to another team",
      agentRef,
      async (w) => [await w.signIn(w.admin, agentSubject(w)), await w.move()],
    ],
  ])(
    "as %s, the service is told once, and nothing of the token is left",
    async (_case, subject, end) => {
      const w = await world();
      const [token] = await end(w);
      // Set aside or gone, it is no connection's.
      expect(
        await db
          .select({ id: secretValues.id })
          .from(secretValues)
          .where(
            and(
              eq(secretValues.workspaceId, w.workspaceId),
              sql`${secretValues.purpose} IN ('mcp_access_token', 'mcp_refresh_token')`,
            ),
          ),
      ).toEqual([]);
      await w.service.revokeDue();
      await w.service.revokeDue();
      expect(w.told).toEqual([token]);
      expect(await w.left()).toEqual([]);
      expect(await w.outcomes()).toEqual(["revoked"]);
      // Who reads it goes by whose it says it was.
      expect(await w.said("subject")).toEqual([subject(w)]);
    },
  );

  test("a service that cannot be asked now is asked again for a day; then the token is deleted and left for a check", async () => {
    const w = await world();
    const token = await w.signIn(w.member);
    await w.disable();
    w.answers.status = 503;
    await w.service.revokeDue();
    await w.service.revokeDue();
    // Not at once again.
    expect(w.told).toHaveLength(1);
    await w.pass("1 hour");
    await w.service.revokeDue();
    expect(w.told).toHaveLength(2);
    expect(await w.outcomes()).toEqual([]);
    await w.pass("23 hours");
    await w.service.revokeDue();
    expect(w.told).toHaveLength(2);
    expect(await w.outcomes()).toEqual(["gave_up"]);
    expect(await w.left()).toMatchObject([
      { memberUserId: idOf(w.member), token: null, ciphertext: null },
    ]);
    expect(JSON.stringify(w.logged)).not.toContain(token);
  });

  test("one that recovers within the day has it revoked", async () => {
    const w = await world();
    await w.signIn(w.member);
    await w.disable();
    w.answers.status = 429;
    await w.service.revokeDue();
    // Still asked for: nobody has it to cut off by hand.
    const [waiting] = await w.left();
    expect(
      await createPostgresMemberStore(db).confirmTokenRevoked({
        decision: allowFor(acting(w.admin)),
        actor: acting(w.admin),
        userId: idOf(w.member),
        revocationId: waiting?.id ?? "",
        receiptId: randomUUID(),
      }),
    ).toEqual({ outcome: "not_found" });
    w.answers.status = 200;
    await w.pass("2 minutes");
    await w.service.revokeDue();
    expect(await w.left()).toEqual([]);
    expect(await w.outcomes()).toEqual(["revoked"]);
  });

  test.each([
    ["refuses", {}, 1, "refused"],
    ["has no way to be asked", { revocationEndpoint: null }, 0, "no_way"],
  ] as const)(
    "one that %s is not asked again: the token is deleted at once, and an owner says it was cut off",
    async (_case, pin, asked, outcome) => {
      const w = await world(pin);
      const token = await w.signIn(w.member);
      await w.disable();
      w.answers.status = 400;
      await w.service.revokeDue();
      await w.pass("1 hour");
      await w.service.revokeDue();
      expect(w.told).toHaveLength(asked);
      expect(await w.outcomes()).toEqual([outcome]);
      const [left] = await w.left();
      if (!left) throw new Error("nothing is left to check");
      expect(left).toMatchObject({ token: null, ciphertext: null });

      const confirm = (by: Caller) =>
        createPostgresMemberStore(db).confirmTokenRevoked({
          decision: allowFor(acting(by)),
          actor: acting(by),
          userId: idOf(w.member),
          revocationId: left.id,
          receiptId: randomUUID(),
        });
      const elsewhere = await newWorkspaceAdmin(db);
      expect(await confirm(elsewhere)).toEqual({ outcome: "not_found" });
      const colleague = await person(db, w.workspaceId, "member");
      expect(await confirm(colleague)).toEqual({ outcome: "actor_inactive" });
      expect(await confirm(w.admin)).toEqual({ outcome: "confirmed" });
      expect(await confirm(w.admin)).toEqual({ outcome: "not_found" });
      const [said] = await db
        .select({ actor: receipts.actor, result: receipts.result })
        .from(receipts)
        .where(
          and(
            eq(receipts.ownerId, w.workspaceId),
            eq(receipts.operation, "confirm_mcp_token_revoked"),
          ),
        );
      expect(JSON.stringify(said?.actor)).toContain(idOf(w.admin));
      const written = await db
        .select()
        .from(receipts)
        .where(eq(receipts.ownerId, w.workspaceId));
      expect(JSON.stringify([written, w.logged])).not.toContain(token);
    },
  );

  test("what an agent's or the workspace's connection leaves unrevoked is in the audit log alone", async () => {
    const w = await world();
    await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
    w.answers.status = 400;
    const done = await w.service.disconnect(w.admin, w.serverId);
    expect(done.revoked).toBe(false);
    expect(await w.left()).toEqual([]);
    expect(await w.outcomes()).toEqual(["refused"]);
  });

  describe("another live connection to the same service", () => {
    const after = async (w: World) => {
      await w.disable();
      await w.service.revokeDue();
      expect(await w.left()).toEqual([]);
      return { told: w.told.length, outcomes: await w.outcomes() };
    };
    const KEPT = { told: 0, outcomes: ["same_account"] };
    const REVOKED = { told: 1, outcomes: ["revoked"] };
    const NO_WAY = { told: 0, outcomes: ["no_way"] };

    test("of the same account keeps the service from being told, whoever connected it", async () => {
      const w = await world();
      await w.signIn(w.member);
      await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
      await w.account("%", "Ops@example.com");
      await w.account("workspace", "ops@example.com");
      expect(await after(w)).toEqual(KEPT);
      expect(
        await w.store.credentialOf(
          w.workspaceId,
          w.serverId,
          WORKSPACE_MCP_WORKSPACE,
        ),
      ).not.toBeNull();
    });

    test("of another account does not, though the same person connected it", async () => {
      const w = await world();
      await w.signIn(w.member);
      await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
      await db.execute(sql`
        UPDATE workspace_mcp_connections SET connected_by_user_id = ${idOf(w.member)}::uuid
        WHERE server_id = ${w.serverId}::uuid`);
      await w.account("user:%", "one@example.com");
      await w.account("workspace", "two@example.com");
      expect(await after(w)).toEqual(REVOKED);
    });

    test.each([
      ["the same person connected is taken for the same", "member", KEPT],
      ["nobody is known to have connected is too", null, KEPT],
      ["another person connected is not", "admin", REVOKED],
    ] as const)(
      "of an account not told: one %s",
      async (_case, by, expected) => {
        const w = await world();
        await w.signIn(w.member);
        await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
        await db.execute(sql`
        UPDATE workspace_mcp_connections
        SET connected_by_user_id = ${by === null ? null : idOf(w[by])}::uuid
        WHERE server_id = ${w.serverId}::uuid AND subject = 'workspace'`);
        expect(await after(w)).toEqual(expected);
      },
    );

    test.each([
      ["of the same account leaves nothing to cut off by hand", "one", KEPT, 0],
      [
        "of another account leaves theirs to be cut off by hand",
        "two",
        NO_WAY,
        1,
      ],
    ] as const)(
      "where the service has no way to be asked, one %s",
      async (_case, shared, expected, left) => {
        const w = await world({ revocationEndpoint: null });
        await w.signIn(w.member);
        await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
        await w.account("user:%", "one@example.com");
        await w.account("workspace", `${shared}@example.com`);
        await w.disable();
        await w.service.revokeDue();
        expect(await w.left()).toHaveLength(left);
        expect({ told: w.told.length, outcomes: await w.outcomes() }).toEqual(
          expected,
        );
      },
    );

    test("signed in by the same person leaves a token they typed in to be cut off by hand", async () => {
      const w = await world();
      await db.execute(sql`
        UPDATE workspace_mcp_servers SET accepted_auth_kinds = '{bearer,oauth}'
        WHERE id = ${w.serverId}::uuid`);
      const typed = await w.store.setBearerToken({
        principal: w.member,
        actorUserId: idOf(w.member),
        subject: personOf(w.member),
        workspaceId: w.workspaceId,
        serverId: w.serverId,
        token: randomUUID(),
      });
      expect(typed.outcome).toBe("saved");
      await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
      await db.execute(sql`
        UPDATE workspace_mcp_connections SET connected_by_user_id = ${idOf(w.member)}::uuid
        WHERE server_id = ${w.serverId}::uuid AND subject = 'workspace'`);
      await w.disable();
      await w.service.revokeDue();
      expect(await w.left()).toMatchObject([
        { memberUserId: idOf(w.member), token: null, nextAt: null },
      ]);
      expect({ told: w.told.length, outcomes: await w.outcomes() }).toEqual(
        NO_WAY,
      );
    });

    test.each([
      ["https://auth.example.com/", "https://auth.example.com"],
      ["https://auth.example.com", "https://auth.example.com/"],
    ])(
      "of another server that signs in at the same place, written %s and %s, is of the same account",
      async (theirs, shared) => {
        const w = await world({ issuer: theirs });
        const other = await mcpServer(
          db,
          key,
          w.admin,
          mcpPin({ issuer: shared }),
        );
        await w.signIn(w.member);
        await mcpSignIn(db, key, other, w.admin, WORKSPACE_MCP_WORKSPACE);
        await w.account("%", "ops@example.com");
        await w.account("%", "ops@example.com", other);
        expect(await after(w)).toEqual(KEPT);
      },
    );

    test("whose account is known only from the sign-in before is of an account not told", async () => {
      const w = await world();
      await w.signIn(w.member);
      await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE);
      await w.account("user:%", "now@example.com");
      await w.account("workspace", "before@example.com");
      await db.execute(sql`
        UPDATE workspace_mcp_connections SET generation = generation + 1,
          connected_by_user_id = ${idOf(w.member)}::uuid
        WHERE server_id = ${w.serverId}::uuid AND subject = 'workspace'`);
      expect(await after(w)).toEqual(KEPT);
    });

    test("is none of those that end with it", async () => {
      const w = await world({ revocationEndpoint: null });
      const other = await mcpServer(
        db,
        key,
        w.admin,
        mcpPin({ revocationEndpoint: null }),
      );
      await w.signIn(w.member);
      await mcpSignIn(db, key, other, w.member);
      await w.account("%", "one@example.com");
      await w.account("%", "one@example.com", other);
      await w.disable();
      expect(await w.outcomes()).toEqual(["no_way", "no_way"]);
      expect(await w.left()).toHaveLength(2);

      const alone = await world({ revocationEndpoint: null });
      await alone.signIn(alone.admin, WORKSPACE_MCP_WORKSPACE);
      await alone.service.disconnect(alone.admin, alone.serverId);
      expect(await alone.outcomes()).toEqual(["no_way"]);
    });
  });

  test.each<[string, (w: World, on: Database) => Promise<unknown>]>([
    [
      "a member's",
      async (w, on) => {
        const begunOnly = await mcpServer(db, key, w.admin);
        await w.signIn(w.member);
        await createPostgresWorkspaceMcpStore(db, key).beginFlow({
          principal: w.member,
          actorUserId: idOf(w.member),
          subject: WORKSPACE_MCP_WORKSPACE,
          workspaceId: w.workspaceId,
          serverId: begunOnly,
          flowId: randomUUID(),
          stateSha256: randomBytes(32),
          expiresAt: new Date(Date.now() + 60_000),
          verifier: randomUUID(),
          expectedClientId: "client-1",
          registered: null,
        });
        await w.disable(on);
      },
    ],
    [
      "a deleted agent's",
      async (w, on) => {
        await w.signIn(w.admin, agentSubject(w));
        await w.archive(on);
      },
    ],
    [
      "a moved agent's",
      async (w, on) => {
        await w.signIn(w.admin, agentSubject(w));
        await w.move(on);
      },
    ],
  ])(
    "the servers are held before any connection of theirs as %s end",
    async (_case, end) => {
      const w = await world();
      const held: string[] = [];
      const logged = drizzle(client, {
        schema,
        logger: {
          logQuery(query) {
            const [, table] =
              /from "workspace_mcp_(\w+)".* for update/.exec(query) ?? [];
            if (table) held.push(table);
          },
        },
      }) as unknown as Database;
      await end(w, logged);
      expect(held).toContain("connections");
      expect(held[0]).toBe("servers");
      expect(await w.left()).toHaveLength(1);
    },
  );
});
