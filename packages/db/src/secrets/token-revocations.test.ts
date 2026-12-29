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
import { acting, idOf, joinTeam, newTeam, person } from "../testing/people.ts";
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
      disable: () =>
        createPostgresMemberStore(db).setAccess({
          decision: allowFor(acting(admin)),
          actor: acting(admin),
          userId: idOf(member),
          scope: "membership",
          disabled: true,
          reason: null,
          receiptId: randomUUID(),
        }),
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
      outcomes: async () =>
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
        ).map(({ result }) => (result as { outcome: string }).outcome),
      account: (subject: string, email: string) =>
        db.execute(sql`
          UPDATE workspace_mcp_connections SET account = jsonb_build_object(
            'generation', generation, 'email', ${email}::text, 'service', false)
          WHERE server_id = ${serverId}::uuid AND subject LIKE ${subject}`),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  const agentSubject = (w: World) =>
    ({ kind: "agent", agentId: w.agentId }) as const;

  test.each<[string, (w: World) => Promise<[string, unknown]>]>([
    [
      "a member is disabled",
      async (w) => [await w.signIn(w.member), await w.disable()],
    ],
    [
      "a connection is taken off",
      async (w) => [
        await w.signIn(w.admin, WORKSPACE_MCP_WORKSPACE),
        await w.service.disconnect(w.admin, w.serverId),
      ],
    ],
    [
      "an agent is deleted",
      async (w) => [
        await w.signIn(w.admin, agentSubject(w)),
        await createPostgresAgentStore(db, "disabled").archive({
          principal: w.admin,
          workspaceId: w.workspaceId,
          agentId: w.agentId,
          deletedBy: idOf(w.admin),
        }),
      ],
    ],
    [
      "an agent goes to another team",
      async (w) => {
        const token = await w.signIn(w.admin, agentSubject(w));
        const teamId = await newTeam(db, w.admin);
        await joinTeam(db, w.admin, teamId, w.member, "manager");
        const moved = await createPostgresManagingTeamStore(db).set({
          actor: acting(w.admin),
          receiptId: randomUUID(),
          agentId: w.agentId,
          teamId,
          keep: {},
        });
        expect(moved.outcome).toBe("set");
        return [token, moved];
      },
    ],
  ])(
    "as %s, the service is told once, and nothing of the token is left",
    async (_case, end) => {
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
  });
});
