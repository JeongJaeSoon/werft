import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { StructuredLogger } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { announceLowered } from "../scheduler/isolation-lowered.ts";
import type { OpenPlan } from "../scheduler/launch-plans.ts";
import * as schema from "../schema.ts";
import { events, slackOutbox } from "../schema.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

describe("the line to an agent's managers that a session ran at a lower level", () => {
  let client: PGlite;
  let db: Database;
  let world: RoutineWorld;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await routineWorld(db);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  /** A live member of `workspaceId`, with a Slack account in `team` unless null. */
  const member = async (
    slackUserId: string,
    link: { team: string; status?: "active" | "stale" } | null = {
      team: "T1",
    },
    workspaceId = world.workspaceId,
  ) => {
    const userId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [userId, `${userId}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, userId],
    );
    if (link !== null) {
      await client.query(
        "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'slack_oidc', now())",
        [
          randomUUID(),
          workspaceId,
          userId,
          link.team,
          slackUserId,
          link.status ?? "active",
        ],
      );
    }
    return userId;
  };
  const admin = (userId: string) =>
    client.query(
      "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
      [world.workspaceId, world.agentId, userId],
    );

  const plan = (over: Partial<OpenPlan> = {}): OpenPlan => ({
    id: randomUUID(),
    sessionId: world.sessionId,
    agentId: world.agentId,
    runtime: "standard",
    deviation: "highest_unavailable",
    docker: false,
    ...over,
  });
  const announce = (over: Partial<OpenPlan> = {}, logger?: StructuredLogger) =>
    db.transaction((tx) =>
      announceLowered(tx, slackSessionThreadNotices, plan(over), logger),
    );
  const dms = async () =>
    (await db.select().from(slackOutbox)).filter(
      (row) => row.kind === "agent_admin_dm",
    );
  const loweredLines = async () =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(eq(events.sessionId, world.sessionId))
    ).filter(
      ({ payload }) =>
        (payload as { subtype?: string }).subtype === "isolation_lowered",
    );
  const dmTargets = async () =>
    (await dms()).map((row) => row.channelId).sort();

  test("each owner is told once in their own direct message, with the session it is about", async () => {
    await admin(await member("U0ADMINA"));
    await admin(await member("U0ADMINB"));
    await announce();
    const rows = await dms();
    expect(rows.map((row) => row.channelId).sort()).toEqual([
      "U0ADMINA",
      "U0ADMINB",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId: world.installationId,
        threadTs: "",
        sessionId: null,
        sessionLinkId: null,
        status: "pending",
      });
      expect(row.body).toMatchObject({ session_id: world.sessionId });
      expect(row.body.text).toContain("Dedicated VM · Kata");
    }
    expect(new Set(rows.map((row) => row.dedupeKey)).size).toBe(2);
    // Said again for the same run: nothing more is written.
    await announce();
    await announce({ sessionId: world.sessionId });
    expect(await dms()).toHaveLength(2);
  });

  test("a member who does not administer the agent, and one whose Slack account is not linked in the app's team, are not told", async () => {
    await admin(await member("U0ADMIN"));
    await member("U0MEMBER");
    await admin(await member("U0NOLINK", null));
    await admin(await member("U0ELSEWHERE", { team: "T2" }));
    await admin(await member("U0STALE", { team: "T1", status: "stale" }));
    const gone = await member("U0GONE");
    await admin(gone);
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [gone],
    );
    await announce();
    expect(await dmTargets()).toEqual(["U0ADMIN"]);
  });

  test("an owner whose Slack account is linked under another workspace is not told", async () => {
    const other = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'other', 'Other')",
      [other],
    );
    const userId = await member("U0OTHERWS", null);
    await admin(userId);
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [other, userId],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, status, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T1', 'U0OTHERWS', 'active', 'slack_oidc', now())",
      [randomUUID(), other, userId],
    );
    await admin(await member("U0OURS"));
    await announce();
    expect(await dmTargets()).toEqual(["U0OURS"]);
  });

  test("an agent with no Slack app has no message and no error, and its session still has its line", async () => {
    await admin(await member("U0ADMIN"));
    await client.query("DELETE FROM session_links");
    await client.query("DELETE FROM surface_bindings");
    await client.query("DELETE FROM slack_installations");
    await client.query("DELETE FROM slack_apps");
    await announce();
    expect(await dms()).toEqual([]);
    expect(await loweredLines()).toHaveLength(1);
  });

  test("a plan that is no lowering, or has no agent, tells no one", async () => {
    await admin(await member("U0ADMIN"));
    await announce({ deviation: null });
    await announce({ runtime: "default", deviation: "standard_unavailable" });
    await announce({ agentId: null });
    expect(await dms()).toEqual([]);
  });

  test("the agent launching at the highest level in between moves the run, and its owners are told again", async () => {
    await admin(await member("U0ADMIN"));
    await announce();
    await announce();
    expect(await dms()).toHaveLength(1);
    // The highest runtime came back and a launch used it, then went again.
    await client.query(
      `INSERT INTO launch_plans (session_id, agent_id, outcome, level, runtime, decided_by, installed_standard, installed_highest, worker_launch_id)
       VALUES ($1, $2, 'launch', 'highest', 'highest', 'agent_setting', true, true, $3)`,
      [world.sessionId, world.agentId, `exec-${randomUUID()}`],
    );
    await announce();
    expect(await dms()).toHaveLength(2);
    await announce();
    expect(await dms()).toHaveLength(2);
  });

  test("a plan for the highest level that no launch used does not move the run", async () => {
    await admin(await member("U0ADMIN"));
    await announce();
    await client.query(
      `INSERT INTO launch_plans (session_id, agent_id, outcome, level, runtime, decided_by, installed_standard, installed_highest)
       VALUES ($1, $2, 'launch', 'highest', 'highest', 'agent_setting', true, true)`,
      [world.sessionId, world.agentId],
    );
    await announce();
    expect(await dms()).toHaveLength(1);
  });

  test("a message that fails to be written leaves the reservation and the session's line as they were", async () => {
    const warned: Array<Record<string, unknown> | undefined> = [];
    const logger = {
      warn: (_message: string, fields?: Record<string, unknown>) =>
        warned.push(fields),
    } as unknown as StructuredLogger;
    await db.transaction(async (tx) => {
      await announceLowered(
        tx,
        {
          enqueueIsolationLoweredDms: async (inner) => {
            // A statement the table refuses aborts the transaction it is in.
            await inner.execute("SELECT 1 FROM no_such_table");
            return 0;
          },
        },
        plan(),
        logger,
      );
      // The transaction is still usable after the failed savepoint.
      await tx.execute("SELECT 1");
    });
    expect(warned).toHaveLength(1);
    expect(await loweredLines()).toHaveLength(1);
  });

  describe("when it is sent", () => {
    const claimed = async () =>
      (
        await createPostgresSlackOutboxStore(db).claim({
          limit: 10,
          leaseMs: 30_000,
        })
      ).filter((claim) => claim.kind === "agent_admin_dm");

    test("an owner still is one: it is claimed, to their Slack user, with no thread", async () => {
      await admin(await member("U0ADMIN"));
      await announce();
      expect(
        (await claimed()).map((claim) => [claim.channelId, claim.threadTs]),
      ).toEqual([["U0ADMIN", ""]]);
    });

    test("an owner who stopped being one before it was sent is not sent it, and it is closed", async () => {
      const userId = await member("U0ADMIN");
      await admin(userId);
      await announce();
      await client.query("DELETE FROM agent_admins WHERE user_id = $1", [
        userId,
      ]);
      expect(await claimed()).toEqual([]);
      expect(
        await createPostgresSlackOutboxStore(db).closeUnaddressed(),
      ).toMatchObject([{ kind: "agent_admin_dm", channelId: "U0ADMIN" }]);
    });

    test("an image from before the kind does not close it: its address check holds for the row", async () => {
      await admin(await member("U0ADMIN"));
      await announce();
      // The session clause of that image's address check, as it was: a row
      // with a session goes only to the thread of a link that takes it.
      const [row] = (
        await client.query<{ addressed: boolean }>(
          `SELECT (o.session_id IS NULL OR o.kind = 'approval_dm' OR EXISTS (
            SELECT 1 FROM session_links l WHERE l.session_id = o.session_id
              AND l.installation_id = o.installation_id
              AND l.channel_id = o.channel_id AND l.thread_id = o.thread_ts
          )) AS addressed FROM slack_outbox o WHERE o.kind = 'agent_admin_dm'`,
        )
      ).rows;
      expect(row?.addressed).toBe(true);
    });

    test("one whose Slack account was unlinked, or who left the workspace, is not sent it either", async () => {
      const unlinked = await member("U0UNLINKED");
      await admin(unlinked);
      const left = await member("U0LEFT");
      await admin(left);
      await announce();
      await client.query(
        "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked' WHERE user_id = $1",
        [unlinked],
      );
      await client.query(
        "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
        [left],
      );
      expect(await claimed()).toEqual([]);
    });
  });
});
