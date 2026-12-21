import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool, type PoolClient } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

type Write = [sql: string, params: string[]];

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

integration("the primary owner under concurrent writes, on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "primary_owner" });
    pool = new Pool({ connectionString: database.url, max: 4 });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function admin(workspaceId: string): Promise<string> {
    const id = randomUUID();
    await pool.query(
      "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'admin')",
      [id, `${id}@example.invalid`],
    );
    await pool.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
      [workspaceId, id],
    );
    return id;
  }

  /** A workspace with two live admins and nobody named yet. */
  async function workspace(): Promise<{ id: string; admin: string }> {
    const id = randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [id, `ws-${id.slice(0, 8)}`],
    );
    const named = await admin(id);
    await admin(id);
    return { id, admin: named };
  }

  const name = (place: string, userId: string): Write => [
    "UPDATE workspaces SET primary_owner_user_id = $2 WHERE id = $1",
    [place, userId],
  ];
  const disable = (place: string, userId: string): Write => [
    "UPDATE memberships SET disabled_at = now() WHERE workspace_id = $1 AND user_id = $2",
    [place, userId],
  ];
  const demote = (place: string, userId: string): Write => [
    "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
    [place, userId],
  ];
  const suspend = (_place: string, userId: string): Write => [
    "UPDATE users SET disabled_at = now() WHERE id = $1",
    [userId],
  ];

  const attempt = async (client: PoolClient, write: Write | string) => {
    try {
      if (typeof write === "string") await client.query(write);
      else await client.query(write[0], write[1]);
      return "ok";
    } catch (error) {
      return String((error as { code?: string }).code);
    }
  };

  /**
   * Two transactions each make one write, and each takes the check it would
   * make at commit while the other is still open: the moment the other cannot
   * be seen. The second write waits for the first when the rows are held; the
   * check then runs after the first commit.
   */
  async function overlap(first: Write, second: Write): Promise<void> {
    const one = await pool.connect();
    const two = await pool.connect();
    try {
      await one.query("BEGIN");
      await two.query("BEGIN");
      expect(await attempt(one, first)).toBe("ok");
      const secondWrite = attempt(two, second);
      const ranAtOnce = await Promise.race([
        secondWrite.then(() => true),
        sleep(400).then(() => false),
      ]);
      await attempt(one, "SET CONSTRAINTS ALL IMMEDIATE");
      if (ranAtOnce) await attempt(two, "SET CONSTRAINTS ALL IMMEDIATE");
      await attempt(one, "COMMIT");
      await secondWrite;
      if (!ranAtOnce) await attempt(two, "SET CONSTRAINTS ALL IMMEDIATE");
      await attempt(two, "COMMIT");
    } finally {
      for (const client of [one, two]) {
        await client.query("ROLLBACK").catch(() => undefined);
        client.release();
      }
    }
  }

  async function state(place: string, userId: string) {
    const { rows } = await pool.query<{
      named: boolean;
      live: boolean;
      dangling: number;
    }>(
      `SELECT
         (w.primary_owner_user_id = $2) AS named,
         EXISTS (
           SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
           WHERE m.workspace_id = w.id AND m.user_id = $2
             AND m.role = 'admin' AND m.disabled_at IS NULL AND u.disabled_at IS NULL
         ) AS live,
         (SELECT count(*)::int FROM workspaces x
           WHERE x.id = w.id AND x.primary_owner_user_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
             WHERE m.workspace_id = x.id AND m.user_id = x.primary_owner_user_id
               AND m.role = 'admin' AND m.disabled_at IS NULL AND u.disabled_at IS NULL
           )) AS dangling
       FROM workspaces w WHERE w.id = $1`,
      [place, userId],
    );
    return rows[0];
  }

  const turnOffs: Array<[string, typeof disable]> = [
    ["disabled", disable],
    ["demoted", demote],
    ["suspended", suspend],
  ];

  for (const [what, turnOff] of turnOffs) {
    for (const nameFirst of [true, false]) {
      test(`naming a person and having them ${what} at once, ${nameFirst ? "the naming" : "the turning off"} first: one of the two takes effect, and nobody is named who is no live admin`, async () => {
        const ws = await workspace();
        const [first, second] = nameFirst
          ? [name(ws.id, ws.admin), turnOff(ws.id, ws.admin)]
          : [turnOff(ws.id, ws.admin), name(ws.id, ws.admin)];
        await overlap(first, second);
        const after = await state(ws.id, ws.admin);
        expect(after?.dangling).toBe(0);
        // Exactly one of the two writes committed.
        expect(after?.named === true).not.toBe(after?.live === false);
      });
    }
  }
});
