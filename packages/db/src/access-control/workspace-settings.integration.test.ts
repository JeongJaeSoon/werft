import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Principal } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import { memberships, users, workspaces } from "../schema.ts";
import { recordProviderUsageIn } from "../sessions/usage-report.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { claimedSession } from "../testing/sessions.ts";
import { createPostgresAuditRetention } from "./authz-decisions.ts";
import {
  createPostgresAuditSlackTextSetting,
  createPostgresChannelReadingSetting,
  createPostgresGitHubSetupSkipSetting,
  createPostgresNewAgentPackagesSetting,
  createPostgresPublicWebReadSetting,
  createPostgresSharedChannelsSetting,
  createPostgresWebSearchSetting,
  createPostgresWorkspaceNameStore,
} from "./workspace-settings.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("two owners and one setting on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "workspace_settings_it" });
    pool = new Pool({ connectionString: database.url, max: 4 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const domains = { kind: "block" as const, domains: ["example.com"] };
  type By = { workspaceId: string; actorUserId: string; principal: Principal };
  const settings = [
    {
      name: "shared channels",
      save: (by: By, change: object) =>
        createPostgresSharedChannelsSetting(db).setSharedChannels({
          ...by,
          change,
        }),
      first: { shared_channel_tools: true },
      second: { shared_channel_calls: false },
      atOnce: [{ shared_channel_tools: false }, { shared_channel_files: true }],
    },
    {
      name: "web search",
      save: (by: By, change: object) =>
        createPostgresWebSearchSetting(db).setWebSearch({ ...by, change }),
      first: { web_search_domains: domains },
      second: { web_search: true },
      atOnce: [{ web_search_domains: null }, { web_search: false }],
    },
    {
      name: "channel reading",
      save: (by: By, change: object) =>
        createPostgresChannelReadingSetting(db).setChannelReading({
          ...by,
          change,
        }),
      first: { channel_search: false },
      second: { channel_history_days: 30 },
      atOnce: [{ channel_history_posts: 20 }, { channel_history_days: 14 }],
    },
  ] as const;

  test.each(settings)(
    "saving different values of $name, in turn and at once, keeps them all",
    async ({ save, first, second, atOnce }) => {
      const workspaceId = randomUUID();
      const owners = [randomUUID(), randomUUID()] as const;
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "Acme" });
      await db.insert(users).values(
        owners.map((id) => ({
          id,
          email: `${id}@example.invalid`,
          displayName: "owner",
        })),
      );
      await db
        .insert(memberships)
        .values(
          owners.map((userId) => ({ workspaceId, userId, role: "owner" })),
        );
      const [one, other] = owners.map((userId) => ({
        workspaceId,
        actorUserId: userId,
        principal: {
          ownerId: workspaceId,
          requestId: "req-1",
          actor: {
            principal: { kind: "user" as const, id: userId },
            userId,
            workspaceId,
            apiKeyId: null,
          },
        },
      })) as [By, By];
      const stored = async () =>
        (
          await db
            .select({ settings: workspaces.settings })
            .from(workspaces)
            .where(eq(workspaces.id, workspaceId))
        )[0]?.settings;

      await save(one, first);
      await save(other, second);
      expect(await stored()).toEqual({ ...first, ...second });

      await Promise.all([save(one, atOnce[0]), save(other, atOnce[1])]);
      expect(await stored()).toEqual({
        ...first,
        ...second,
        ...atOnce[0],
        ...atOnce[1],
      });
    },
  );

  test.each([
    ...settings.map(({ name, save, first }) => ({
      name,
      save: (by: By) => save(by, first),
    })),
    {
      name: "audit Slack text",
      save: (by: By) =>
        createPostgresAuditSlackTextSetting(db).setAuditSlackTextHidden({
          ...by,
          hidden: true,
        }),
    },
    {
      name: "public web read",
      save: (by: By) =>
        createPostgresPublicWebReadSetting(db).setPublicWebRead({
          ...by,
          enabled: true,
        }),
    },
    {
      name: "new agent packages",
      save: (by: By) =>
        createPostgresNewAgentPackagesSetting(db).setNewAgentPackages({
          ...by,
          enabled: false,
        }),
    },
    {
      name: "GitHub setup skipped",
      save: (by: By) =>
        createPostgresGitHubSetupSkipSetting(db).setGitHubSetupSkipped({
          ...by,
          skipped: true,
        }),
    },
    {
      name: "workspace name",
      save: (by: By) =>
        createPostgresWorkspaceNameStore(db).rename({
          ...by,
          name: "Other",
          expectedName: "fixture",
        }),
    },
    {
      name: "audit retention",
      save: ({ actorUserId, ...by }: By) =>
        createPostgresAuditRetention(db).setAuditRetentionDays({
          ...by,
          adminUserId: actorUserId,
          days: 400,
        }),
    },
  ])(
    "a cost report does not wait for a save of $name under way",
    async ({ save }) => {
      const principal = await newWorkspaceAdmin(db);
      const workspaceId = principal.ownerId;
      const owner = { workspaceId, actorUserId: idOf(principal), principal };
      // Two of the settings are the primary owner's.
      await db
        .update(workspaces)
        .set({ primaryOwnerUserId: owner.actorUserId })
        .where(eq(workspaces.id, workspaceId));
      const gateway = testWorkerGateway(db, CATALOG);
      const { sessionId, scope } = await claimedSession(db, gateway, principal);
      const receiptsLock = await pool.connect();
      let saving: Promise<unknown> | undefined;
      try {
        // The save stops at its receipt, holding the workspace's row.
        await receiptsLock.query("BEGIN; LOCK TABLE receipts IN SHARE MODE");
        const pid = await backendPid(drizzle(receiptsLock, { schema }));
        let settled = false;
        saving = save(owner).finally(() => {
          settled = true;
        });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
        const reported = await db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
          return recordProviderUsageIn(tx, {
            exchangeId: randomUUID(),
            sessionId,
            attemptId: scope.attempt_id,
            usage: {
              model: "claude-sonnet-5",
              inputTokens: 1,
              outputTokens: 1,
              cacheCreationInputTokens: 0,
              cacheCreation1hInputTokens: 0,
              cacheReadInputTokens: 0,
              speed: "standard",
              inferenceGeo: "unknown",
              webSearchRequests: 0,
              webFetchRequests: 0,
              codeExecutionRequests: 0,
              estimated: false,
            },
            priceFor: () => ({ costUsd: 0.001, pricedBy: "table" }),
          });
        });
        expect(reported.outcome).toBe("recorded");
      } finally {
        await receiptsLock.query("ROLLBACK");
        receiptsLock.release();
      }
      expect(await saving).toBeTruthy();
    },
  );
});
