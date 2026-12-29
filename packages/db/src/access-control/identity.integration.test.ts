import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

async function withPool<T>(
  url: string,
  fn: (pool: Pool) => Promise<T>,
): Promise<T> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

async function seedWorkspace(
  pool: Pool,
  slug: string,
): Promise<{ workspaceId: string; userId: string }> {
  const workspaceId = randomUUID();
  const userId = randomUUID();
  await pool.query(
    `INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, $2)`,
    [workspaceId, slug],
  );
  await pool.query(
    `INSERT INTO users (id, email, password_hash, display_name)
     VALUES ($1, $2, 'argon2id$placeholder', $2)`,
    [userId, `${slug}@example.invalid`],
  );
  await pool.query(
    `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'admin')`,
    [workspaceId, userId],
  );
  return { workspaceId, userId };
}

function sqlState(error: unknown): string | undefined {
  return (error as { code?: string }).code;
}

integration("identity tables on PostgreSQL", () => {
  test("the (id, owner_id, workspace_id) key lets a referencing row be pinned to its session's workspace", async () => {
    const database = await createTempDatabase({ prefix: "identity_fk" });
    try {
      await withPool(database.url, async (pool) => {
        const a = await seedWorkspace(pool, "ws-a");
        const b = await seedWorkspace(pool, "ws-b");
        const sessionId = randomUUID();
        await pool.query(
          `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id, created_by_user_id)
             VALUES ($1, 'svc-a', 'https://example.invalid/r.git', 'main', $2, $3)`,
          [sessionId, a.workspaceId, a.userId],
        );
        // Stands in for the I3 session_links / I2 dispatch tables that will
        // carry this FK; the migration only has to make it possible.
        await pool.query(`
            CREATE TABLE session_scoped_probe (
              session_id uuid NOT NULL,
              owner_id text NOT NULL,
              workspace_id uuid NOT NULL,
              FOREIGN KEY (session_id, owner_id, workspace_id)
                REFERENCES sessions (id, owner_id, workspace_id)
            )
          `);
        await pool.query(
          `INSERT INTO session_scoped_probe VALUES ($1, 'svc-a', $2)`,
          [sessionId, a.workspaceId],
        );
        for (const [owner, workspace] of [
          ["svc-a", b.workspaceId],
          ["svc-b", a.workspaceId],
        ] as const) {
          const violation = await pool
            .query(`INSERT INTO session_scoped_probe VALUES ($1, $2, $3)`, [
              sessionId,
              owner,
              workspace,
            ])
            .then(
              () => undefined,
              (error: unknown) => error,
            );
          expect(sqlState(violation)).toBe("23503");
        }
        // The contract for a referencing table whose workspace_id may be
        // null: MATCH SIMPLE skips the whole check on a null, so it must
        // say MATCH FULL, which then refuses a partly-null reference.
        await pool.query(`
          CREATE TABLE session_scoped_nullable_probe (
            session_id uuid NOT NULL,
            owner_id text NOT NULL,
            workspace_id uuid,
            FOREIGN KEY (session_id, owner_id, workspace_id)
              REFERENCES sessions (id, owner_id, workspace_id) MATCH FULL
          )
        `);
        const partial = await pool
          .query(
            `INSERT INTO session_scoped_nullable_probe VALUES ($1, 'svc-b', NULL)`,
            [sessionId],
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(sqlState(partial)).toBe("23503");
      });
    } finally {
      await database.drop();
    }
  }, 60_000);

  test("identity tables enforce their vocabularies and uniqueness", async () => {
    const database = await createTempDatabase({ prefix: "identity_rules" });
    try {
      await withPool(database.url, async (pool) => {
        const { workspaceId, userId } = await seedWorkspace(pool, "ws");
        const attempts: Array<[string, string, unknown[]]> = [
          [
            "23505",
            `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, 'ws@example.invalid', 'h', 'dup')`,
            [randomUUID()],
          ],
          [
            "23505",
            `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
            [workspaceId, userId],
          ],
          [
            "23514",
            `INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'guest')`,
            [workspaceId, randomUUID()],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
               VALUES ($1, $2, 'user', $3, ARRAY['session.read', 'session.delete'], 'session', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
               VALUES ($1, $2, 'user', $3, ARRAY[]::text[], 'session', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id, scopes)
               VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', 'x', 'workspace', $4, ARRAY['sessions:owner'])`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at, accepted_at, revoked_at)
               VALUES ($1, $2, 'x@example.invalid', 'member', sha256('t'::bytea), $3, now(), now(), now())`,
            [randomUUID(), workspaceId, userId],
          ],
          [
            "23514",
            `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, 'Mixed@example.invalid', 'h', 'x')`,
            [randomUUID()],
          ],
          [
            "23514",
            `INSERT INTO api_keys (id, key_hash, owner_id, kind, scopes) VALUES ($1, sha256('k2'::bytea), 'o', 'operator', ARRAY['sessions:owner'])`,
            [randomUUID()],
          ],
          [
            "23514",
            `INSERT INTO api_keys (id, key_hash, owner_id, kind, scopes) VALUES ($1, sha256('k3'::bytea), 'o', 'operator', ARRAY[['sessions:read']])`,
            [randomUUID()],
          ],
          [
            "23514",
            `INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at)
             VALUES ($1, $2, 'Mixed@example.invalid', 'member', sha256('m'::bytea), $3, now())`,
            [randomUUID(), workspaceId, userId],
          ],
          // grants: unknown resource kind, unknown audience kind, action not
          // admitted by the resource kind, nested array, negative revision,
          // workspace ref naming another workspace.
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['memory.read'], 'team', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', 'x', 'agent', 'y')`,
            [randomUUID(), workspaceId, userId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'workspace', $4, 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY[['session.read']], 'session', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id, revision)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', 'x', 'workspace', $4, -1)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['workspace.read'], 'workspace', $4, 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, randomUUID()],
          ],
          // audience naming another workspace while the resource is fine
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, randomUUID()],
          ],
          // nested scopes array
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id, scopes)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', 'x', 'workspace', $4, ARRAY[['sessions:read']])`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          // empty and oversized ids (opaqueId 1..128, refs 1..512)
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', '', ARRAY['session.read'], 'session', 'x', 'workspace', $3)`,
            [randomUUID(), workspaceId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read'], 'session', repeat('x', 513), 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
          [
            "23514",
            `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, service_principal_id, actions, resource_kind, resource_id, audience_kind, audience_id)
             VALUES ($1, $2, 'user', $3, repeat('s', 129), ARRAY['session.read'], 'session', 'x', 'workspace', $4)`,
            [randomUUID(), workspaceId, userId, workspaceId],
          ],
        ];
        for (const [expected, sql, params] of attempts) {
          const error = await pool.query(sql, params).then(
            () => undefined,
            (error: unknown) => error,
          );
          expect(sqlState(error)).toBe(expected);
        }

        const ok = await pool.query<{ id: string }>(
          `INSERT INTO grants (id, workspace_id, actor_kind, actor_id, actions, resource_kind, resource_id, audience_kind, audience_id, scopes)
             VALUES ($1, $2, 'user', $3, ARRAY['session.read', 'session.submit'], 'session', 'x', 'workspace', $4, ARRAY['sessions:read'])
             RETURNING id`,
          [randomUUID(), workspaceId, userId, workspaceId],
        );
        expect(ok.rows).toHaveLength(1);
        // A derived release id is opaque text, and since 0139 it must name
        // a release that exists. Stopped, so the pin trigger (live sessions
        // only) leaves the answer to the foreign key.
        const unpinned = await pool
          .query(
            `INSERT INTO sessions (id, owner_id, repo_url, branch, workspace_id, agent_release_id, status)
             VALUES ($1, 'svc', 'https://example.invalid/r.git', 'main', $2, 'sha256:' || encode(sha256('r'::bytea), 'hex'), 'stopped')`,
            [randomUUID(), workspaceId],
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(sqlState(unpinned)).toBe("23503");
        const tokens = await pool
          .query(
            `INSERT INTO web_sessions (id, user_id, token_hash, expires_at) VALUES ($1, $2, sha256('c'::bytea), now() + interval '1 day'), ($3, $2, sha256('c'::bytea), now() + interval '1 day')`,
            [randomUUID(), userId, randomUUID()],
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        expect(sqlState(tokens)).toBe("23505");

        // A second live invite for the same address is refused until the
        // first is accepted or revoked; a revoked one no longer blocks.
        const invite = async (token: string) =>
          pool
            .query(
              `INSERT INTO invites (id, workspace_id, email, role, token_hash, invited_by, expires_at)
               VALUES ($1, $2, 'new@example.invalid', 'member', sha256($3::bytea), $4, now() + interval '1 day')`,
              [randomUUID(), workspaceId, token, userId],
            )
            .then(
              () => undefined,
              (error: unknown) => error,
            );
        expect(await invite("t1")).toBeUndefined();
        expect(sqlState(await invite("t2"))).toBe("23505");
        await pool.query(
          `UPDATE invites SET revoked_at = now() WHERE email = 'new@example.invalid'`,
        );
        expect(await invite("t3")).toBeUndefined();
      });
    } finally {
      await database.drop();
    }
  }, 60_000);
});
