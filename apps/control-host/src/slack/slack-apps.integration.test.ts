import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createSlackAppService,
  createSlackConfigTokens,
  SlackApiError,
} from "@werft-ai/chat-slack";
import { createFakeSlackConfigApi } from "@werft-ai/chat-slack/testing/slack";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentAdmins,
  agentIdentities,
  agentReleases,
  agents,
  agentVersions,
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
  memberships,
  receipts,
  secretValues,
  slackAppKind,
  slackApps,
  slackConfigTokens,
  slackInstallations,
  users,
  workspaces,
} from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "@werft-ai/db/testing/spec-pins";
import {
  type AgentAuthority,
  callerFor,
  createAuthorizationPolicy,
  type SecretAudit,
  SecretKey,
  SessionServiceError,
  type SurfaceConfigTokenStore,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;
const ORIGIN = "https://console.example.ts.net";

integration("Slack apps and the config token on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "slack_apps_it" });
    pool = new Pool({ connectionString: database.url, max: 6 });
    db = drizzle(pool, { schema });
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function workspace() {
    const id = randomUUID();
    await db
      .insert(workspaces)
      .values({ id, slug: `ws-${id.slice(0, 8)}`, name: "Acme" });
    return id;
  }

  async function person(workspaceId: string, role: WorkspaceRole) {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: `${role} person`,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    const principal = callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );
    const audit: SecretAudit = {
      principal,
      receiptId: randomUUID(),
    };
    return { userId, principal, audit };
  }

  async function agent(
    workspaceId: string,
    released = true,
    role = "Writes the release notes",
  ) {
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId.slice(0, 8)}`,
      name: "Release notes",
    });
    if (!released) return agentId;
    const versionId = randomUUID();
    await db.insert(agentVersions).values({
      id: versionId,
      agentId,
      versionNo: 1,
      card: {
        role,
        instructions: "i",
        model: "m",
        capabilities: { tools: [], mcp: null, forbidden: [] },
      },
      contentSha256: "0".repeat(64),
    });
    const releaseId = `rel-${randomUUID()}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId,
      versionId,
      cardSha256: "0".repeat(64),
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
    });
    await db
      .update(agents)
      .set({ activeReleaseId: releaseId, activationRevision: 1 })
      .where(eq(agents.id, agentId));
    return agentId;
  }

  const fakeSlack = () =>
    createFakeSlackConfigApi({
      appIdPrefix: `A${randomBytes(4).toString("hex").toUpperCase()}X`,
    });

  function slowSlack(delayMs: number) {
    const slack = fakeSlack();
    const rotate = slack.api.rotateConfigToken;
    slack.api.rotateConfigToken = async (refresh) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return rotate(refresh);
    };
    return slack;
  }

  async function registered(
    store: SurfaceConfigTokenStore,
    slack: ReturnType<typeof createFakeSlackConfigApi>,
  ) {
    const workspaceId = await workspace();
    const owner = await person(workspaceId, "owner");
    const tokens = createSlackConfigTokens({ store, api: slack.api });
    expect(
      await tokens.register(workspaceId, slack.issueRefresh(), owner.audit),
    ).toMatchObject({ outcome: "stored" });
    return { workspaceId, owner, tokens };
  }

  describe("config token", () => {
    test("two people putting in a workspace's first token at once: one is stored, the other is told to try again shortly", async () => {
      const store = createPostgresSlackConfigTokenStore(db, key);
      for (let round = 0; round < 5; round += 1) {
        const slack = slowSlack(500);
        const tokens = createSlackConfigTokens({ store, api: slack.api });
        const workspaceId = await workspace();
        const owners = [
          await person(workspaceId, "owner"),
          await person(workspaceId, "owner"),
        ];
        const outcomes = await Promise.all(
          owners.map(({ audit }) =>
            tokens.register(workspaceId, slack.issueRefresh(), audit).then(
              ({ outcome }) => outcome,
              (error: { code?: string }) => error.code,
            ),
          ),
        );
        expect(outcomes.sort()).toEqual(["BACKEND_UNAVAILABLE", "stored"]);
        expect((await store.describe(workspaceId)).state).toBe("active");
      }
    });

    test("two processes needing a rotation at once make one Slack call and keep one row", async () => {
      const slack = slowSlack(150);
      const { workspaceId } = await registered(
        createPostgresSlackConfigTokenStore(db, key),
        slack,
      );
      await createPostgresSlackConfigTokenStore(db, key).expireAccess(
        workspaceId,
        new Date(),
      );
      slack.state.calls.length = 0;
      const first = createSlackConfigTokens({
        store: createPostgresSlackConfigTokenStore(db, key),
        api: slack.api,
      });
      const second = createSlackConfigTokens({
        store: createPostgresSlackConfigTokenStore(db, key),
        api: slack.api,
      });
      const [a, b] = await Promise.all([
        first.accessToken(workspaceId),
        second.accessToken(workspaceId),
      ]);
      expect(a.token).toBe(b.token);
      expect(slack.state.calls).toEqual([{ method: "tooling.tokens.rotate" }]);
      expect(
        await db
          .select()
          .from(slackConfigTokens)
          .where(eq(slackConfigTokens.workspaceId, workspaceId)),
      ).toHaveLength(1);
      expect(
        await db
          .select({ id: secretValues.id })
          .from(secretValues)
          .where(eq(secretValues.workspaceId, workspaceId)),
      ).toHaveLength(1);
    });

    test("no transaction holds the token row while Slack is asked", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId } = await registered(store, slack);
      await store.expireAccess(workspaceId, new Date());
      const rotate = slack.api.rotateConfigToken;
      const lockedDuringCall: string[] = [];
      slack.api.rotateConfigToken = async (refresh) => {
        // NOWAIT fails at once if any open transaction holds either row.
        for (const sql of [
          "SELECT 1 FROM slack_config_tokens WHERE workspace_id = $1 FOR UPDATE NOWAIT",
          "SELECT 1 FROM secret_values WHERE workspace_id = $1 FOR UPDATE NOWAIT",
        ]) {
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query(sql, [workspaceId]);
          } catch (error) {
            lockedDuringCall.push(String(error));
          } finally {
            await client.query("ROLLBACK");
            client.release();
          }
        }
        return rotate(refresh);
      };
      await createSlackConfigTokens({ store, api: slack.api }).accessToken(
        workspaceId,
      );
      expect(lockedDuringCall).toEqual([]);
    });

    test("an answer that cannot be stored asks for a new paste and keeps no value", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId } = await registered(store, slack);
      await store.expireAccess(workspaceId, new Date());
      let attempts = 0;
      const failing: SurfaceConfigTokenStore = {
        ...store,
        complete: async () => {
          attempts += 1;
          throw new Error("connection reset");
        },
      };
      const error = await createSlackConfigTokens({
        store: failing,
        api: slack.api,
      })
        .accessToken(workspaceId)
        .catch((caught) => caught);
      expect(error).toBeInstanceOf(SessionServiceError);
      expect(error).toMatchObject({
        code: "CONFIG_TOKEN_INVALID",
        details: { reason_code: "needs_reentry" },
      });
      expect(attempts).toBe(3);
      expect(await store.describe(workspaceId)).toEqual({
        state: "needs_reentry",
        secret: null,
        expiresAt: null,
        issuer: null,
      });
      expect(
        await db
          .select({ id: secretValues.id })
          .from(secretValues)
          .where(eq(secretValues.workspaceId, workspaceId)),
      ).toEqual([]);
    });

    test("a lease left by a process that died mid-rotation turns the slot needs_reentry", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId } = await registered(store, slack);
      const at = new Date();
      const later = (ms: number) => new Date(at.getTime() + ms);
      const due = later(13 * 3600_000);
      expect(
        await store.claim(workspaceId, {
          now: due,
          freshUntil: due,
          leaseUntil: new Date(due.getTime() + 30_000),
        }),
      ).toMatchObject({ outcome: "claimed" });
      const meanwhile = new Date(due.getTime() + 1_000);
      expect(
        await store.claim(workspaceId, {
          now: meanwhile,
          freshUntil: meanwhile,
          leaseUntil: new Date(meanwhile.getTime() + 30_000),
        }),
      ).toMatchObject({ outcome: "busy" });
      const after = new Date(due.getTime() + 31_000);
      expect(
        await store.claim(workspaceId, {
          now: after,
          freshUntil: after,
          leaseUntil: new Date(after.getTime() + 30_000),
        }),
      ).toEqual({ outcome: "needs_reentry" });
      expect(await store.describe(workspaceId)).toMatchObject({
        state: "needs_reentry",
        secret: null,
      });
    });

    test("a refused paste leaves the stored token as it was", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId, owner, tokens } = await registered(store, slack);
      const before = await store.describe(workspaceId);
      const error = await tokens
        .register(workspaceId, "not-a-token-slack-knows", {
          ...owner.audit,
          receiptId: randomUUID(),
        })
        .catch((caught) => caught);
      expect(error).toMatchObject({
        code: "CONFIG_TOKEN_INVALID",
        details: { reason_code: "rejected" },
      });
      expect(await store.describe(workspaceId)).toEqual(before);
      expect(before.state).toBe("active");
    });

    test("the stored row and receipts never hold either token", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId, tokens } = await registered(store, slack);
      const { token } = await tokens.accessToken(workspaceId);
      const dumped = await pool.query(
        `SELECT
           (SELECT json_agg(t)::text FROM slack_config_tokens t WHERE workspace_id = $1) AS meta,
           (SELECT json_agg(s)::text FROM secret_values s WHERE workspace_id = $1) AS secret,
           (SELECT json_agg(r)::text FROM receipts r WHERE owner_id = $1::text) AS receipts`,
        [workspaceId],
      );
      const text = JSON.stringify(dumped.rows[0]);
      expect(text).not.toContain(token);
      for (const refresh of slack.state.refreshTokens) {
        expect(text).not.toContain(refresh);
      }
    });

    test("a deleted token keeps its row without the value, and a new paste starts a new row", async () => {
      const slack = fakeSlack();
      const store = createPostgresSlackConfigTokenStore(db, key);
      const { workspaceId, owner, tokens } = await registered(store, slack);
      expect(
        await store.delete(workspaceId, {
          ...owner.audit,
          receiptId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "deleted" });
      const rows = () =>
        db
          .select()
          .from(slackConfigTokens)
          .where(eq(slackConfigTokens.workspaceId, workspaceId));
      const [gone] = await rows();
      expect(gone?.deletedAt).toBeInstanceOf(Date);
      expect(gone?.deletedBy).toBe(owner.audit.principal.actor?.userId ?? "");
      expect(
        await db
          .select({ id: secretValues.id })
          .from(secretValues)
          .where(eq(secretValues.workspaceId, workspaceId)),
      ).toEqual([]);
      expect((await store.describe(workspaceId)).state).toBe("unset");
      expect(
        await store.delete(workspaceId, {
          ...owner.audit,
          receiptId: randomUUID(),
        }),
      ).toEqual({ outcome: "not_found" });

      expect(
        await tokens.register(workspaceId, slack.issueRefresh(), {
          ...owner.audit,
          receiptId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "stored" });
      const after = await rows();
      expect(after).toHaveLength(2);
      expect(after.filter((row) => row.deletedAt === null)).toHaveLength(1);
      expect((await store.describe(workspaceId)).state).toBe("active");
    });
  });

  describe("agent apps", () => {
    const store = () => createPostgresSlackAppStore(db, key);
    test("settings survive a new store and reject another workspace or a demoted actor", async () => {
      const workspaceId = await workspace();
      const otherWorkspaceId = await workspace();
      const agentId = await agent(workspaceId, false);
      const owner = await person(workspaceId, "owner");
      // Keeps the workspace with a live owner once `owner` is demoted.
      await person(workspaceId, "owner");
      const actor = {
        principal: owner.principal,
        action: "binding.manage" as const,
      };
      expect(await store().getSettings(workspaceId, agentId)).toEqual({
        mention_only: true,
      });
      expect(
        await store().putSettings({
          workspaceId,
          agentId,
          actor,
          settings: { mention_only: false },
        }),
      ).toBe("saved");
      expect(await store().getSettings(workspaceId, agentId)).toEqual({
        mention_only: false,
      });
      expect(await store().getSettings(otherWorkspaceId, agentId)).toBeNull();
      await db
        .update(memberships)
        .set({ role: "member" })
        .where(eq(memberships.userId, owner.userId));
      expect(
        await store().putSettings({
          workspaceId,
          agentId,
          actor,
          settings: { mention_only: true },
        }),
      ).toBe("outranked");
      expect(await store().getSettings(workspaceId, agentId)).toEqual({
        mention_only: false,
      });
    });

    describe("allowed bots saved from the console", () => {
      const receiptsOf = (workspaceId: string) =>
        db
          .select()
          .from(receipts)
          .where(eq(receipts.ownerId, workspaceId))
          .then((rows) =>
            rows
              .filter((row) => row.operation === "set_slack_allowed_bots")
              .map((row) => ({
                ...row,
                result: row.result as {
                  count_before: number;
                  count_after: number;
                  removed: string[];
                },
              })),
          );
      const put = (
        workspaceId: string,
        agentId: string,
        actor: Parameters<
          ReturnType<typeof store>["putAllowedBots"]
        >[0]["actor"],
        add: string[],
        ...remove: string[]
      ) =>
        store().putAllowedBots({
          workspaceId,
          agentId,
          actor,
          change: { add, remove },
        });

      test("adding and removing a bot leaves one receipt each, naming the user", async () => {
        const workspaceId = await workspace();
        const agentId = await agent(workspaceId, false);
        const owner = await person(workspaceId, "owner");
        const actor = {
          principal: owner.principal,
          action: "binding.manage" as const,
        };

        expect(await put(workspaceId, agentId, actor, ["U0A", "U0B"])).toEqual({
          allowedBotUserIds: ["U0A", "U0B"],
        });
        expect(await put(workspaceId, agentId, actor, [], "U0A")).toEqual({
          allowedBotUserIds: ["U0B"],
        });

        const rows = (await receiptsOf(workspaceId)).sort((a, b) =>
          a.result.count_after < b.result.count_after ? 1 : -1,
        );
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
          status: "succeeded",
          actor: { actor_user_id: owner.userId },
          result: {
            agent_id: agentId,
            added: ["U0A", "U0B"],
            removed: [],
            count_before: 0,
            count_after: 2,
            by: "web",
          },
        });
        expect(rows[1]).toMatchObject({
          actor: { actor_user_id: owner.userId },
          result: {
            added: [],
            removed: ["U0A"],
            count_before: 2,
            count_after: 1,
          },
        });
      });

      test("a change that changes nothing leaves no receipt", async () => {
        const workspaceId = await workspace();
        const agentId = await agent(workspaceId, false);
        const owner = await person(workspaceId, "owner");
        const actor = {
          principal: owner.principal,
          action: "binding.manage" as const,
        };
        await put(workspaceId, agentId, actor, ["U0A", "U0B"]);
        await put(workspaceId, agentId, actor, ["U0A", "U0B"]);
        await put(workspaceId, agentId, actor, [], "U0C");
        await put(workspaceId, agentId, actor, [], "U0A", "U0B");
        await put(workspaceId, agentId, actor, [], "U0A", "U0B");
        expect(await receiptsOf(workspaceId)).toHaveLength(2);
      });

      test("a refused actor leaves no receipt and no change; an unknown agent is not found", async () => {
        const workspaceId = await workspace();
        const agentId = await agent(workspaceId, false);
        const member = await person(workspaceId, "member");
        const owner = await person(workspaceId, "owner");
        const actor = {
          principal: member.principal,
          action: "binding.manage" as const,
        };
        const ownerActor = {
          principal: owner.principal,
          action: "binding.manage" as const,
        };
        expect(await put(workspaceId, agentId, actor, ["U0A"])).toBe(
          "outranked",
        );
        expect(await put(workspaceId, randomUUID(), ownerActor, ["U0A"])).toBe(
          "not_found",
        );
        expect(await receiptsOf(workspaceId)).toHaveLength(0);
        expect(
          (await store().getAllowedBots(workspaceId, agentId))
            ?.allowedBotUserIds,
        ).toEqual([]);
      });

      test("a save waits for the row lock, then builds on the list the other save left", async () => {
        const workspaceId = await workspace();
        const agentId = await agent(workspaceId, false);
        const owner = await person(workspaceId, "owner");
        const actor = {
          principal: owner.principal,
          action: "binding.manage" as const,
        };
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked: () => void = () => {};
        const holding = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const other = db.transaction(async (tx) => {
          await tx
            .update(agents)
            .set({ slackAllowedBotUserIds: ["U0A"] })
            .where(eq(agents.id, agentId));
          locked();
          await gate;
        });
        await holding;
        const save = put(workspaceId, agentId, actor, ["U0B"]);
        // Release only once the save is queued on the row lock.
        for (let tries = 0; ; tries++) {
          const waiting = await db.execute(
            sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );
          if (waiting.rows.length > 0) break;
          if (tries > 100)
            throw new Error("the save never waited for the lock");
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        release();
        await other;
        // Without the lock the save would have read [] and dropped the other's.
        expect(await save).toEqual({ allowedBotUserIds: ["U0A", "U0B"] });
        const [row] = await receiptsOf(workspaceId);
        expect(row?.result).toMatchObject({
          count_before: 1,
          count_after: 2,
          removed: [],
        });
      });
    });

    test("event registration status is stored without affecting another workspace", async () => {
      const slack = fakeSlack();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const { apps } = service(slack);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      const events = {
        state: "verified" as const,
        checked_at: "2026-10-25T00:00:00.000Z",
      };
      await store().setEvents(workspaceId, created.slack_app.id, events);
      expect(
        (await store().findForAgent(workspaceId, agentId))?.events,
      ).toEqual({ ...events, url: null });
      await store().setEvents(await workspace(), created.slack_app.id, {
        state: "failed",
        checked_at: events.checked_at,
        error: "events_registration_failed",
      });
      expect(
        (await store().findForAgent(workspaceId, agentId))?.events,
      ).toEqual({ ...events, url: null });
    });

    test("a Request URL sent again or moved keeps a verified app verified, and a pending app pending", async () => {
      const slack = fakeSlack();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const { apps } = service(slack);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      const id = created.slack_app.id;
      const url = `https://events.example.test/v1/slack/events/${agentId}`;
      const read = async () =>
        (await store().findForAgent(workspaceId, agentId))?.events;
      // Verified before the URL was stored: the URL is taken as this one.
      await store().setEvents(workspaceId, id, {
        state: "verified",
        checked_at: "2026-10-25T00:00:00.000Z",
      });
      await store().registerEventsUrl(
        workspaceId,
        id,
        url,
        "2026-10-28T00:00:00.000Z",
      );
      expect(await read()).toEqual({
        state: "verified",
        checked_at: "2026-10-25T00:00:00.000Z",
        url,
      });
      await store().registerEventsUrl(
        workspaceId,
        id,
        url,
        "2026-10-28T00:01:00.000Z",
      );
      expect((await read())?.state).toBe("verified");
      // Slack moves a verified URL without checking the new one.
      const moved = `https://moved.example.test/v1/slack/events/${agentId}`;
      await store().registerEventsUrl(
        workspaceId,
        id,
        moved,
        "2026-10-28T00:02:00.000Z",
      );
      expect(await read()).toEqual({
        state: "verified",
        checked_at: "2026-10-25T00:00:00.000Z",
        url: moved,
      });
      // An app Slack never checked stays pending wherever its URL goes.
      await store().setEvents(workspaceId, id, {
        state: "pending",
        checked_at: "2026-10-28T00:03:00.000Z",
      });
      const again = `https://again.example.test/v1/slack/events/${agentId}`;
      await store().registerEventsUrl(
        workspaceId,
        id,
        again,
        "2026-10-28T00:04:00.000Z",
      );
      expect(await read()).toEqual({
        state: "pending",
        checked_at: "2026-10-28T00:04:00.000Z",
        url: again,
      });
    });

    test("a signed receipt verifies a pending subscription once, clears its error and outlasts a later failure", async () => {
      const slack = fakeSlack();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const { apps } = service(slack);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      await store().setEvents(workspaceId, created.slack_app.id, {
        state: "failed",
        checked_at: null,
        error: "events_registration_failed",
      });
      const verified = {
        state: "verified" as const,
        checked_at: "2026-10-26T18:15:12.000Z",
      };
      await store().setEventsUnlessVerified(
        await workspace(),
        created.slack_app.id,
        verified,
      );
      expect(
        (await store().findForAgent(workspaceId, agentId))?.events?.state,
      ).toBe("failed");
      await store().setEventsUnlessVerified(
        workspaceId,
        created.slack_app.id,
        verified,
      );
      for (const later of [
        { state: "verified" as const, checked_at: "2026-10-26T18:16:00.000Z" },
        {
          state: "failed" as const,
          checked_at: "2026-10-26T18:16:00.000Z",
          error: "events_registration_failed",
        },
      ]) {
        await store().setEventsUnlessVerified(
          workspaceId,
          created.slack_app.id,
          later,
        );
      }
      expect(
        (await store().findForAgent(workspaceId, agentId))?.events,
      ).toEqual({ ...verified, url: null });
    });

    test("a receipt mark moves at most once a minute, in its own workspace only, and leaves the state and updated_at", async () => {
      const slack = fakeSlack();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const { apps } = service(slack);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      const id = created.slack_app.id;
      const read = () => store().findForAgent(workspaceId, agentId);
      const before = await read();
      const at = new Date("2026-11-24T01:00:00.000Z");
      await store().markEventsReceived(await workspace(), id, at);
      expect((await read())?.events?.last_received_at).toBeUndefined();
      await store().markEventsReceived(workspaceId, id, at);
      await store().markEventsReceived(
        workspaceId,
        id,
        new Date(at.getTime() + 60_000),
      );
      expect((await read())?.events?.last_received_at).toBe(at.toISOString());
      const later = new Date(at.getTime() + 60_001);
      await store().markEventsReceived(workspaceId, id, later);
      const after = await read();
      expect(after?.events?.last_received_at).toBe(later.toISOString());
      expect([after?.events?.state, after?.events?.checked_at]).toEqual([
        before?.events?.state,
        before?.events?.checked_at,
      ]);
      expect(after?.updatedAt).toEqual(before?.updatedAt);
      await store().setEvents(workspaceId, id, {
        state: "pending",
        checked_at: null,
      });
      expect((await read())?.events?.last_received_at).toBe(
        later.toISOString(),
      );
    });
    const begin = (
      workspaceId: string,
      agentId: string,
      actor: Parameters<
        ReturnType<typeof createPostgresSlackAppStore>["beginAgentApp"]
      >[0]["actor"],
      options: { staleBefore?: Date; replaceUncertain?: boolean } = {},
    ) =>
      store().beginAgentApp({
        workspaceId,
        agentId,
        actor,
        redirectUrl: `${ORIGIN}/agents/${agentId}/slack/callback`,
        newId: randomUUID(),
        staleBefore: options.staleBefore ?? new Date(Date.now() - 60_000),
        replaceUncertain: options.replaceUncertain ?? false,
      });

    function service(slack = fakeSlack()) {
      const tokens = createSlackConfigTokens({
        store: createPostgresSlackConfigTokenStore(db, key),
        api: slack.api,
      });
      const authority: AgentAuthority = {
        agentOf: async (_workspace, resource) =>
          resource.kind === "agent" ? resource.id : null,
        relationTo: async () => null,
      };
      return {
        slack,
        tokens,
        apps: createSlackAppService({
          authorization: createAuthorizationPolicy({ agents: authority }),
          apps: store(),
          tokens,
          api: slack.api,
          consoleOrigin: ORIGIN,
        }),
      };
    }

    async function withToken(
      slack: ReturnType<typeof createFakeSlackConfigApi>,
    ) {
      const workspaceId = await workspace();
      const owner = await person(workspaceId, "owner");
      await createSlackConfigTokens({
        store: createPostgresSlackConfigTokenStore(db, key),
        api: slack.api,
      }).register(workspaceId, slack.issueRefresh(), owner.audit);
      return { workspaceId, owner };
    }

    test("the row is written creating before Slack is asked, and a lost answer leaves it", async () => {
      const { slack, apps } = service();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      let rowsWhenAsked: unknown[] = [];
      slack.state.next.create = async () => {
        rowsWhenAsked = await db
          .select({ state: slackApps.state, appId: slackApps.appId })
          .from(slackApps)
          .where(eq(slackApps.agentId, agentId));
        throw new SlackApiError("apps.manifest.create", "timeout", false);
      };
      await expect(
        apps.createAgentApp(owner.principal, agentId, {
          replace_uncertain: false,
        }),
      ).rejects.toMatchObject({ code: "BACKEND_UNAVAILABLE" });
      expect(rowsWhenAsked).toEqual([{ state: "creating", appId: null }]);
      const retried = await apps
        .createAgentApp(owner.principal, agentId, {
          replace_uncertain: false,
        })
        .catch((caught) => caught);
      expect(retried).toMatchObject({
        code: "SLACK_APP_CREATING",
        details: { uncertain: false },
      });
      expect(
        slack.state.calls.filter((c) => c.method === "apps.manifest.create"),
      ).toHaveLength(1);
    });

    test("an uncertain creation is replaced only when asked, leaving the old row abandoned", async () => {
      const workspaceId = await workspace();
      const agentId = await agent(workspaceId);
      const first = await begin(workspaceId, agentId, null);
      expect(first.outcome).toBe("begun");
      const future = new Date(Date.now() + 120_000);
      expect(
        await begin(workspaceId, agentId, null, { staleBefore: future }),
      ).toMatchObject({ outcome: "creating", uncertain: true });
      const replaced = await begin(workspaceId, agentId, null, {
        staleBefore: future,
        replaceUncertain: true,
      });
      expect(replaced.outcome).toBe("begun");
      const rows = await db
        .select({ id: slackApps.id, state: slackApps.state })
        .from(slackApps)
        .where(eq(slackApps.agentId, agentId));
      expect(rows.map((row) => row.state).sort()).toEqual([
        "abandoned",
        "creating",
      ]);
    });

    test("the same agent again returns the same Slack app, and its secrets are sealed under the app", async () => {
      const { slack, apps } = service();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      const again = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      expect(created.created).toBe(true);
      expect(again.created).toBe(false);
      expect(again.slack_app.app_id).toBe(created.slack_app.app_id);
      expect(created.slack_app).toMatchObject({
        state: "created",
        created_by_token_user: "U0ISSUER",
        secrets: {
          slack_signing_secret: { configured: true },
          slack_client_secret: { configured: true },
          slack_bot_token: { configured: false },
        },
      });
      const owners = await db
        .select({
          ownerRef: secretValues.ownerRef,
          purpose: secretValues.purpose,
        })
        .from(secretValues)
        .where(eq(secretValues.workspaceId, workspaceId));
      expect(owners.filter((row) => row.ownerRef !== "workspace")).toEqual(
        expect.arrayContaining([
          {
            ownerRef: `slack_app:${created.slack_app.id}`,
            purpose: "slack_signing_secret",
          },
          {
            ownerRef: `slack_app:${created.slack_app.id}`,
            purpose: "slack_client_secret",
          },
        ]),
      );
      expect(
        slack.state.calls.filter((c) => c.method === "apps.manifest.create"),
      ).toHaveLength(1);
    });

    test("two requests for one agent's app at once begin one creation", async () => {
      const workspaceId = await workspace();
      const agentId = await agent(workspaceId);
      const results = await Promise.all([
        begin(workspaceId, agentId, null),
        begin(workspaceId, agentId, null),
      ]);
      expect(results.map((result) => result.outcome).sort()).toEqual([
        "begun",
        "creating",
      ]);
    });

    test("an agent whose card role is empty is described by its own description", async () => {
      const workspaceId = await workspace();
      const agentId = await agent(workspaceId, true, "");
      const manifestRole = async () =>
        (await store().manifestAgent(workspaceId, agentId))?.role;
      expect(await manifestRole()).toBe("");
      await db
        .update(agents)
        .set({ description: "Summarizes releases" })
        .where(eq(agents.id, agentId));
      expect(await manifestRole()).toBe("Summarizes releases");
    });

    test("an agent with no active release, or another workspace's agent, gets no app", async () => {
      const workspaceId = await workspace();
      expect(
        await begin(workspaceId, await agent(workspaceId, false), null),
      ).toEqual({ outcome: "agent_not_active" });
      const other = await workspace();
      expect(await begin(workspaceId, await agent(other), null)).toEqual({
        outcome: "agent_not_found",
      });
      expect(await begin(workspaceId, "not-a-uuid", null)).toEqual({
        outcome: "agent_not_found",
      });
    });

    test("the actor's right is read again: a member is outranked, the agent's manager is not", async () => {
      const workspaceId = await workspace();
      const agentId = await agent(workspaceId);
      const member = await person(workspaceId, "member");
      expect(
        await begin(workspaceId, agentId, {
          principal: member.principal,
          action: "binding.manage" as const,
        }),
      ).toEqual({ outcome: "outranked" });
      await db
        .insert(agentAdmins)
        .values({ workspaceId, agentId, userId: member.userId });
      expect(
        await begin(workspaceId, agentId, {
          principal: member.principal,
          action: "binding.manage" as const,
        }),
      ).toMatchObject({ outcome: "begun" });
    });

    test("an app id is found only in its own workspace", async () => {
      const workspaceId = await workspace();
      const agentId = await agent(workspaceId);
      const begun = await begin(workspaceId, agentId, null);
      if (begun.outcome !== "begun") throw new Error(begun.outcome);
      const other = await workspace();
      expect(await store().find(other, begun.app.id)).toBeNull();
      expect(await slackAppKind(db, other, begun.app.id)).toBeNull();
      expect(await slackAppKind(db, workspaceId, begun.app.id)).toBe("agent");
      expect(await slackAppKind(db, workspaceId, "not-a-uuid")).toBeNull();
      expect(
        await store().deleteApp({
          workspaceId: other,
          slackAppId: begun.app.id,
          actor: null,
        }),
      ).toEqual({ outcome: "not_found" });
    });

    test("deleting drops the app's secrets and keeps the row as deleted", async () => {
      const { slack, apps } = service();
      const { workspaceId, owner } = await withToken(slack);
      const agentId = await agent(workspaceId);
      const created = await apps.createAgentApp(owner.principal, agentId, {
        replace_uncertain: false,
      });
      const deleted = await apps.deleteApp(
        owner.principal,
        workspaceId,
        created.slack_app.id,
      );
      expect(deleted.slack_app).toMatchObject({
        state: "deleted",
        secrets: {
          slack_signing_secret: { configured: false },
          slack_client_secret: { configured: false },
        },
      });
      expect(slack.state.apps.size).toBe(0);
      const [row] = await db
        .select()
        .from(slackApps)
        .where(eq(slackApps.id, created.slack_app.id));
      expect(row).toMatchObject({
        state: "deleted",
        signingSecretRef: null,
        clientSecretRef: null,
      });
    });

    const beginLink = (
      workspaceId: string,
      actor: Parameters<
        ReturnType<typeof store>["beginLinkApp"]
      >[0]["actor"] = null,
    ) =>
      store().beginLinkApp({
        workspaceId,
        actor,
        redirectUrl: `${ORIGIN}/settings/linked-accounts/slack`,
        newId: randomUUID(),
        staleBefore: new Date(Date.now() - 60_000),
        replaceUncertain: false,
      });

    test("two link app requests at once begin one creation, named after the workspace", async () => {
      const workspaceId = await workspace();
      const results = await Promise.all([
        beginLink(workspaceId),
        beginLink(workspaceId),
      ]);
      expect(results.map((result) => result.outcome).sort()).toEqual([
        "begun",
        "creating",
      ]);
      const begun = results.find((result) => result.outcome === "begun");
      expect(begun).toMatchObject({
        app: { kind: "link", agentId: null, state: "creating" },
      });
      expect(await store().linkAppNaming(workspaceId)).toMatchObject({
        workspaceName: "Acme",
      });
      expect(await beginLink(randomUUID())).toEqual({
        outcome: "workspace_not_found",
      });
    });

    test("an explicit link app request reads the actor's role again: a member is outranked", async () => {
      const workspaceId = await workspace();
      const member = await person(workspaceId, "member");
      expect(
        await beginLink(workspaceId, {
          principal: member.principal,
          action: "workspace.manage",
        }),
      ).toEqual({ outcome: "outranked" });
      const admin = await person(workspaceId, "owner");
      expect(
        await beginLink(workspaceId, {
          principal: admin.principal,
          action: "workspace.manage",
        }),
      ).toMatchObject({ outcome: "begun" });
    });

    test("the link app's client is opened only once it is created", async () => {
      const slack = fakeSlack();
      const { workspaceId } = await withToken(slack);
      const begun = await beginLink(workspaceId);
      if (begun.outcome !== "begun") throw new Error("not begun");
      expect(await store().linkAppClient(workspaceId)).toBeNull();
      const created = {
        appId: `${slack.state.userId}LINK`,
        clientId: "1000.9",
        clientSecret: randomBytes(16).toString("hex"),
        signingSecret: randomBytes(16).toString("hex"),
      };
      await store().finishCreate({
        workspaceId,
        slackAppId: begun.app.id,
        created,
        tokenUserId: "U0ISSUER",
      });
      expect(await store().linkAppClient(workspaceId)).toMatchObject({
        app: { id: begun.app.id, kind: "link", clientId: "1000.9" },
        clientSecret: created.clientSecret,
      });
      expect(await store().linkAppClient(await workspace())).toBeNull();
      expect(await slackAppKind(db, workspaceId, begun.app.id)).toBe("link");
    });
  });

  test("the made apps list keeps the live agent and link apps, the link app first, with each agent's install", async () => {
    const workspaceId = await workspace();
    const row = async (
      kind: "agent" | "link" | "manual",
      state: "creating" | "created" | "deleting" | "failed" | "deleted",
      agentId: string | null = null,
    ) => {
      const id = randomUUID();
      await db.insert(slackApps).values({
        id,
        workspaceId,
        kind,
        agentId,
        state,
        appId: state === "creating" ? null : `A${id.slice(0, 8).toUpperCase()}`,
        clientId: state === "creating" ? null : `1.${id.slice(0, 8)}`,
        redirectUrl: "https://example.invalid/slack/callback",
      });
      return id;
    };
    const named = async (name: string) => {
      const id = await agent(workspaceId);
      await db.update(agents).set({ name }).where(eq(agents.id, id));
      return id;
    };
    const installed = async (agentId: string, status: "active" | "revoked") => {
      const installationId = randomUUID();
      await db.insert(slackInstallations).values({
        id: installationId,
        workspaceId,
        appId: `A${installationId.slice(0, 8).toUpperCase()}`,
        teamId: "T1",
      });
      await db.insert(agentIdentities).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        provider: "slack_bot",
        installationId,
        externalPrincipalId: "U1",
        credentialRef: `slack_app:${installationId}/slack_bot_token`,
        status,
        ...(status === "revoked" ? { revokedAt: new Date() } : {}),
      });
    };
    const zed = await named("Zed");
    const alpha = await named("Alpha");
    const beta = await named("Beta");
    const gone = await named("Gone");
    const zedApp = await row("agent", "created", zed);
    const alphaApp = await row("agent", "creating", alpha);
    const betaApp = await row("agent", "created", beta);
    // Listed with what is left in Slack instead.
    await row("agent", "deleting", gone);
    await row("agent", "failed", gone);
    await row("agent", "deleted", gone);
    await row("manual", "created");
    const link = await row("link", "created");
    await installed(zed, "active");
    await installed(beta, "revoked");
    const other = await workspace();
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId: other,
      kind: "link",
      state: "created",
      appId: "AOTHERLINK",
      clientId: "1.other",
      redirectUrl: "https://example.invalid/slack/callback",
    });
    // Summaries come from one query over every listed app: each must land
    // on its own app and purpose, and another workspace's slot on none.
    const secret = (
      ws: string,
      appId: string,
      purpose: string,
      last4: string,
    ) =>
      db.insert(secretValues).values({
        id: randomUUID(),
        workspaceId: ws,
        ownerRef: `slack_app:${appId}`,
        purpose,
        secretVersion: 1,
        keyVersion: 1,
        nonce: Buffer.alloc(12),
        ciphertext: Buffer.alloc(16),
        last4,
      });
    await secret(workspaceId, zedApp, "slack_bot_token", "zbot");
    await secret(workspaceId, link, "slack_signing_secret", "lsig");
    await secret(other, alphaApp, "slack_bot_token", "oops");

    const made = await createPostgresSlackAppStore(db, key).listMade(
      workspaceId,
    );
    expect(
      made.map((entry) => [entry.app.id, entry.app.state, entry.agent]),
    ).toEqual([
      [link, "created", null],
      [
        alphaApp,
        "creating",
        expect.objectContaining({ id: alpha, name: "Alpha", installed: false }),
      ],
      [
        betaApp,
        "created",
        expect.objectContaining({ id: beta, name: "Beta", installed: false }),
      ],
      [
        zedApp,
        "created",
        expect.objectContaining({ id: zed, name: "Zed", installed: true }),
      ],
    ]);
    expect(made[3]?.agent?.slug).toBe(`a-${zed.slice(0, 8)}`);
    expect(made[0]?.app.secrets.slack_bot_token).toBeNull();
    expect(
      made.map(({ app }) =>
        Object.fromEntries(
          Object.entries(app.secrets).map(([purpose, summary]) => [
            purpose,
            summary?.last4 ?? null,
          ]),
        ),
      ),
    ).toEqual([
      {
        slack_signing_secret: "lsig",
        slack_client_secret: null,
        slack_bot_token: null,
      },
      {
        slack_signing_secret: null,
        slack_client_secret: null,
        slack_bot_token: null,
      },
      {
        slack_signing_secret: null,
        slack_client_secret: null,
        slack_bot_token: null,
      },
      {
        slack_signing_secret: null,
        slack_client_secret: null,
        slack_bot_token: "zbot",
      },
    ]);
  });
});
