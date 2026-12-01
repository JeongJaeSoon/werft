import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

type Write = [sql: string, params: string[]];

const demote = (workspaceId: string, userId: string): Write => [
  "UPDATE memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2",
  [workspaceId, userId],
];
const disable = (workspaceId: string, userId: string): Write => [
  "UPDATE memberships SET disabled_at = now() WHERE workspace_id = $1 AND user_id = $2",
  [workspaceId, userId],
];
const suspend = (_workspaceId: string, userId: string): Write => [
  "UPDATE users SET disabled_at = now() WHERE id = $1",
  [userId],
];

integration(
  "the last live admin under concurrent writes, on PostgreSQL",
  () => {
    let database: TempDatabase;
    let pool: Pool;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "keep_admin" });
      pool = new Pool({ connectionString: database.url, max: 4 });
    }, 120_000);

    afterAll(async () => {
      await pool?.end();
      await database?.drop();
    });

    async function workspace(): Promise<string> {
      const id = randomUUID();
      await pool.query(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
        [id, `ws-${id.slice(0, 8)}`],
      );
      return id;
    }

    async function admin(...workspaceIds: string[]): Promise<string> {
      const id = randomUUID();
      await pool.query(
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'admin')",
        [id, `${id}@example.invalid`],
      );
      for (const workspaceId of workspaceIds) {
        await pool.query(
          "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
          [workspaceId, id],
        );
      }
      return id;
    }

    const liveAdmins = async (workspaceId: string) =>
      Number(
        (
          await pool.query<{ n: string }>(
            "SELECT count(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 AND m.role = 'admin' AND m.disabled_at IS NULL AND u.disabled_at IS NULL",
            [workspaceId],
          )
        ).rows[0]?.n,
      );

    /**
     * Two connections each take a write in their own transaction, then commit
     * at once. Each outcome is "committed" or the error's SQLSTATE.
     */
    async function race(first: Write[], second: Write[]): Promise<string[]> {
      const one = await pool.connect();
      const two = await pool.connect();
      try {
        for (const [client, writes] of [
          [one, first],
          [two, second],
        ] as const) {
          await client.query("BEGIN");
          for (const [sql, params] of writes) await client.query(sql, params);
        }
        const settled = await Promise.allSettled([
          one.query("COMMIT"),
          two.query("COMMIT"),
        ]);
        return settled.map((outcome) =>
          outcome.status === "fulfilled"
            ? "committed"
            : String((outcome.reason as { code?: string }).code),
        );
      } finally {
        for (const client of [one, two]) {
          await client.query("ROLLBACK").catch(() => undefined);
          client.release();
        }
      }
    }

    const pairs: Array<[string, typeof demote, typeof demote]> = [
      ["demote and demote", demote, demote],
      ["demote and disable", demote, disable],
      ["disable and suspend", disable, suspend],
      ["demote and suspend", demote, suspend],
      ["suspend and suspend", suspend, suspend],
    ];

    for (const [what, left, right] of pairs) {
      test(`two admins turned off at once (${what}): one commits, the other is refused, and nothing deadlocks`, async () => {
        for (let round = 0; round < 5; round++) {
          const ws = await workspace();
          const a = await admin(ws);
          const b = await admin(ws);
          const outcomes = await race([left(ws, a)], [right(ws, b)]);
          expect(outcomes.sort()).toEqual(["23514", "committed"]);
          expect(await liveAdmins(ws)).toBe(1);
        }
      });
    }

    test("two suspensions of admins of the same two workspaces lock them in one order: no deadlock", async () => {
      for (let round = 0; round < 5; round++) {
        const first = await workspace();
        const second = await workspace();
        const a = await admin(first, second);
        const b = await admin(second, first);
        const outcomes = await race([suspend("", a)], [suspend("", b)]);
        expect(outcomes.sort()).toEqual(["23514", "committed"]);
        expect(await liveAdmins(first)).toBe(1);
        expect(await liveAdmins(second)).toBe(1);
      }
    });

    test("a demotion racing a promotion of a member leaves a live admin either way", async () => {
      const ws = await workspace();
      const a = await admin(ws);
      const b = await admin(ws);
      const member = randomUUID();
      await pool.query(
        "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'member')",
        [member, `${member}@example.invalid`],
      );
      await pool.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
        [ws, member],
      );
      const outcomes = await race(
        [demote(ws, a)],
        [
          demote(ws, b),
          [
            "UPDATE memberships SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2",
            [ws, member],
          ],
        ],
      );
      expect(outcomes).toEqual(["committed", "committed"]);
      expect(await liveAdmins(ws)).toBe(1);
    });

    test("handing the last admin's place to a member while the member is suspended leaves a live admin", async () => {
      for (let round = 0; round < 5; round++) {
        const ws = await workspace();
        const outgoing = await admin(ws);
        const incoming = randomUUID();
        await pool.query(
          "INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'x', 'member')",
          [incoming, `${incoming}@example.invalid`],
        );
        await pool.query(
          "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
          [ws, incoming],
        );
        const outcomes = await race(
          [
            [
              "UPDATE memberships SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2",
              [ws, incoming],
            ],
            demote(ws, outgoing),
          ],
          [suspend(ws, incoming)],
        );
        expect(outcomes.sort()).toEqual(["23514", "committed"]);
        expect(await liveAdmins(ws)).toBe(1);
      }
    });

    async function waitForLockWait() {
      for (let waited = 0; ; waited += 20) {
        const { rows } = await pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        );
        if ((rows[0]?.n ?? 0) >= 1) return;
        if (waited > 5_000)
          throw new Error("the second transaction never waited");
        await Bun.sleep(20);
      }
    }

    const madeLive: Array<[string, (ws: string, userId: string) => Write[]]> = [
      [
        "inserted as an admin",
        (ws, userId) => [
          [
            "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')",
            [ws, userId],
          ],
        ],
      ],
      [
        "inserted as a member, then promoted",
        (ws, userId) => [
          [
            "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
            [ws, userId],
          ],
          [
            "UPDATE memberships SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2",
            [ws, userId],
          ],
        ],
      ],
      [
        "inserted off, then enabled",
        (ws, userId) => [
          [
            "INSERT INTO memberships (workspace_id, user_id, role, disabled_at) VALUES ($1, $2, 'admin', now())",
            [ws, userId],
          ],
          [
            "UPDATE memberships SET disabled_at = NULL WHERE workspace_id = $1 AND user_id = $2",
            [ws, userId],
          ],
        ],
      ],
    ];

    test("an admin row made live for an account and that account's suspension: whichever commits second is refused", async () => {
      for (const [how, made] of madeLive) {
        for (const suspensionFirst of [true, false]) {
          const ws = await workspace();
          const outgoing = await admin(ws);
          // An account with no membership yet: a suspension cannot see the row
          // the other transaction is adding for it.
          const incoming = await admin();
          const handOver: Write[] = [
            ...made(ws, incoming),
            demote(ws, outgoing),
          ];
          const suspension: Write[] = [suspend(ws, incoming)];
          const [early, late] = suspensionFirst
            ? [suspension, handOver]
            : [handOver, suspension];
          const one = await pool.connect();
          const two = await pool.connect();
          try {
            await one.query("BEGIN");
            for (const [sql, params] of early) await one.query(sql, params);
            await two.query("BEGIN");
            const second = (async () => {
              for (const [sql, params] of late) await two.query(sql, params);
              await two.query("COMMIT");
            })().then(
              () => "committed",
              (error: { code?: string }) => String(error.code),
            );
            await waitForLockWait();
            await one.query("COMMIT");
            expect({ how, suspensionFirst, second: await second }).toEqual({
              how,
              suspensionFirst,
              second: "23514",
            });
          } finally {
            for (const client of [one, two]) {
              await client.query("ROLLBACK").catch(() => undefined);
              client.release();
            }
          }
          expect(await liveAdmins(ws)).toBe(1);
        }
      }
    });
  },
);
