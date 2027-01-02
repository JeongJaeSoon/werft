import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  createPostgresMcpAccountAskStore,
  insertAccountNeed,
  openAccountAsk,
} from "../extensions/mcp/account-asks.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { slackOutbox } from "../schema.ts";
import {
  STOP_REACHES,
  type StoppableThread,
  stoppableThread,
} from "../testing/emergency-stops.ts";
import { waitsOn } from "../testing/lock-wait.ts";
import { idOf, person } from "../testing/people.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { attachAskedSession } from "./account-ask-pass.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * A stop and a send of the same post on connections of their own: whichever
 * takes the post first, it does not go out after the stop, and neither waits
 * on the other in a cycle. PGlite runs one statement at a time.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("[보안] an emergency stop beside sends on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let at: StoppableThread;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "stop_posts_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 16,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
    at = await stoppableThread(db);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  beforeEach(async () => {
    await db.delete(slackOutbox);
  });

  const outbox = () => createPostgresSlackOutboxStore(db);
  const stateOf = async (id: string) => {
    const [row] = await db
      .select({ status: slackOutbox.status, code: slackOutbox.errorCode })
      .from(slackOutbox)
      .where(eq(slackOutbox.id, id));
    return row;
  };
  const ENDED = { status: "failed", code: "emergency_stopped" } as const;

  /** Runs `then` with a connection that holds what `held` took, then commits. */
  async function holding(
    held: string[],
    then: (pid: number, commit: () => Promise<void>) => Promise<void>,
  ) {
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      const { rows } = await other.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      for (const statement of held) await other.query(statement);
      await then(rows[0]?.pid as number, async () => {
        await other.query("COMMIT");
      });
    } finally {
      await other.query("ROLLBACK").catch(() => {});
      other.release();
    }
  }

  test.each(["agent", "workspace"] as const)(
    "a send that meets a stop of the %s at its post waits, and does not go",
    async (reach) => {
      const row = await at.post("reply", { claimed: true });
      await holding(
        [
          // As the stop writes them: its own row, then the posts.
          reach === "agent"
            ? `UPDATE agents SET status = 'paused', emergency_stopped_at = now(),
                 emergency_stop_reason = 'a drill',
                 emergency_stopped_by = (SELECT id FROM users LIMIT 1)
               WHERE id = '${at.agentId}'`
            : `UPDATE workspaces SET
                 settings = jsonb_set(settings, '{kill_switch}', 'true')
               WHERE id = '${at.workspaceId}'`,
          `SELECT 1 FROM slack_outbox WHERE id = '${row.id}' FOR UPDATE`,
        ],
        async (pid, commit) => {
          let settled = false;
          const sending = outbox()
            .beginSend(row)
            .finally(() => {
              settled = true;
            });
          expect(await waitsOn(db, pid, () => settled)).toBe(true);
          await commit();
          expect(await sending).toBe(false);
        },
      );
      expect(await stateOf(row.id)).toEqual(ENDED);
      await at.turnOn(reach);
    },
    30_000,
  );

  test("work a person allowed that meets a stop of the channel waits, and does not start", async () => {
    const [requester, serverId] = [
      idOf(await person(db, at.workspaceId, "member")),
      randomUUID(),
    ];
    await pool.query(
      `INSERT INTO workspace_mcp_servers (id, workspace_id, name, url,
         auth_kind, network, connection_layers)
       VALUES ($1, $2, 'calendar', 'https://mcp.example.com', 'bearer', 'public', '{user}')`,
      [serverId, at.workspaceId],
    );
    await insertAccountNeed(
      db,
      { sessionId: at.sessionId, turn: 1, serverId },
      {
        workspaceId: at.workspaceId,
        agentId: at.agentId,
        requesterUserId: requester,
        slack: {
          requesterSlackUserId: "U0ASKER",
          teamId: "T1",
          channelId: at.channelId,
          threadTs: "100.1",
        },
      },
    );
    const [ask] = await db.select().from(schema.mcpAccountAsks);
    if (!ask) throw new Error("no need");
    await openAccountAsk(db, ask.id, ["allow"]);
    await createPostgresMcpAccountAskStore(db).choose({
      id: ask.id,
      choice: "allow",
    });
    const { sessionId } = await newPartitionedSession(db, "stop-allowed");
    await holding(
      [
        `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
           emergency_stop_reason = 'a drill'
         WHERE id = '${at.bindingId}'`,
      ],
      async (pid, commit) => {
        let settled = false;
        const starting = db
          .transaction((tx) =>
            attachAskedSession(tx as unknown as Database, {
              askId: ask.id,
              sessionId,
              userId: requester,
            }),
          )
          .then(
            () => "started",
            (error: Error) => error.message,
          )
          .finally(() => {
            settled = true;
          });
        expect(await waitsOn(db, pid, () => settled)).toBe(true);
        await commit();
        expect(await starting).toContain("is stopped");
      },
    );
    expect(await db.select().from(schema.threadPersonalSessions)).toHaveLength(
      0,
    );
    await at.turnOn("channel");
  }, 30_000);

  test.each(STOP_REACHES)(
    "a stop of the %s that meets a send at its post waits, and ends its retry",
    async (reach) => {
      const row = await at.post("reply", { claimed: true });
      await holding(
        [
          `UPDATE slack_outbox SET status = 'sending', attempts = 1
           WHERE id = '${row.id}'`,
        ],
        async (pid, commit) => {
          let settled = false;
          const stopping = at.stop(reach).finally(() => {
            settled = true;
          });
          expect(await waitsOn(db, pid, () => settled)).toBe(true);
          await commit();
          await stopping;
        },
      );
      await outbox().settle(row, {
        status: "pending",
        errorCode: "http_503",
        retryInMs: 0,
      });
      expect(await stateOf(row.id)).toEqual(ENDED);
      await at.turnOn(reach);
    },
    30_000,
  );

  test.each(STOP_REACHES)(
    "a stop of the %s beside many sends leaves none to go later",
    async (reach) => {
      const rows = [];
      for (let made = 0; made < 24; made += 1) {
        rows.push(await at.post("reply", { claimed: true }));
      }
      const [, ...began] = await Promise.all([
        at.stop(reach),
        ...rows.map((row) => outbox().beginSend(row)),
      ]);
      expect(began).toHaveLength(24);
      const left = await db
        .select({ status: slackOutbox.status, code: slackOutbox.errorCode })
        .from(slackOutbox)
        .where(
          inArray(
            slackOutbox.id,
            rows.map(({ id }) => id),
          ),
        );
      for (const { status, code } of left) {
        expect(["failed", "sending"]).toContain(status);
        expect(code).toBe("emergency_stopped");
      }
      await at.turnOn(reach);
      // A channel's own line may be taken, and is let go as its send begins.
      for (const row of await outbox().claim({ limit: 50, leaseMs: 60_000 })) {
        expect(row.kind).toBe("emergency_stop_notice");
        expect(await outbox().beginSend(row)).toBe(false);
      }
    },
    30_000,
  );
});
