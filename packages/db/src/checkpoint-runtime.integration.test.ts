import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { listUpgradeSessions } from "./checkpoints/checkpoint-runtime.ts";
import * as schema from "./schema.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("listUpgradeSessions", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeEach(async () => {
    database = await createTempDatabase({ prefix: "uncollected_pointers_it" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterEach(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  // Closed unless `open`: a closed session is listed only for a checkpoint.
  async function session(id: string, open?: { kind: unknown }) {
    const spec = open === undefined ? null : { runtime: { kind: open.kind } };
    await pool.query(
      `INSERT INTO sessions (id, owner_id, repo_url, branch, repository_id, admission_state,
         runtime_spec, spec_source, spec_source_digest, spec_digest)
       VALUES ($1, 'owner', 'https://example.invalid/a.git', 'main', 'repo-a', $2, $3, $3, $4, $4)`,
      [
        id,
        open === undefined ? "closed" : "active",
        spec,
        spec === null ? null : "d".repeat(64),
      ],
    );
  }

  async function checkpoint(
    sessionId: string,
    revision: number,
    options: { runtime?: boolean; collected?: boolean; pointer?: boolean },
  ) {
    await pool.query(
      `INSERT INTO checkpoints (session_id, revision, manifest_ref, manifest_sha256,
         runtime_engine, runtime_sdk_version, runtime_cli_version, runtime_profile_sha256,
         runtime_profile_scheme, collected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        sessionId,
        revision,
        `sessions/${sessionId}/checkpoints/${revision}/manifest.json`,
        "a".repeat(64),
        options.runtime ? "claude" : null,
        options.runtime ? "0.3.270" : null,
        options.runtime ? "2.1.270" : null,
        options.runtime ? "b".repeat(64) : null,
        options.runtime ? 2 : null,
        options.collected ? new Date() : null,
      ],
    );
    if (options.pointer) {
      await pool.query(
        "UPDATE sessions SET checkpoint_revision = $2 WHERE id = $1",
        [sessionId, revision],
      );
    }
  }

  test("lists sessions with an uncollected checkpoint and reads each pointer as a launch would", async () => {
    const [recorded, unrecorded, noPointer, retired, collected, empty] = [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ].map((prefix) => `${prefix}${randomUUID().slice(1)}`) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    for (const id of [
      recorded,
      unrecorded,
      noPointer,
      retired,
      collected,
      empty,
    ]) {
      await session(id);
    }
    await checkpoint(recorded, 0, { collected: true, runtime: false });
    await checkpoint(recorded, 1, { pointer: true, runtime: true });
    await checkpoint(unrecorded, 0, { pointer: true, runtime: false });
    await checkpoint(noPointer, 0, { runtime: true });
    // A start_fresh decision retires the pointer: nothing is restored.
    await checkpoint(retired, 0, { pointer: true, runtime: false });
    await pool.query(
      "UPDATE sessions SET context_reset_checkpoint_revision = 0 WHERE id = $1",
      [retired],
    );
    await checkpoint(collected, 0, { collected: true, runtime: true });

    const closed = { open: false, runtimeKind: null };
    expect(await listUpgradeSessions(db)).toEqual([
      {
        sessionId: recorded,
        pointer: {
          kind: "recorded",
          runtime: {
            engine: "claude",
            sdkVersion: "0.3.270",
            cliVersion: "2.1.270",
            profileDigestScheme: 2,
          },
        },
        ...closed,
      },
      { sessionId: unrecorded, pointer: { kind: "unrecorded" }, ...closed },
      { sessionId: noPointer, pointer: { kind: "none" }, ...closed },
      { sessionId: retired, pointer: { kind: "none" }, ...closed },
    ]);
  }, 60_000);

  test("lists every open session, checkpoint or not, with the runtime kind its spec pins", async () => {
    const [codex, numbered, sealed] = ["a", "b", "c"].map(
      (prefix) => `${prefix}${randomUUID().slice(1)}`,
    ) as [string, string, string];
    await session(codex, { kind: "codex_app_server" });
    await session(numbered, { kind: 7 });
    await session(sealed, { kind: "claude_agent_sdk" });
    await checkpoint(sealed, 0, { pointer: true, runtime: true });
    await session(`d${randomUUID().slice(1)}`);

    expect(await listUpgradeSessions(db)).toEqual([
      {
        sessionId: codex,
        pointer: { kind: "none" },
        open: true,
        runtimeKind: "codex_app_server",
      },
      {
        sessionId: numbered,
        pointer: { kind: "none" },
        open: true,
        runtimeKind: null,
      },
      {
        sessionId: sealed,
        pointer: expect.objectContaining({ kind: "recorded" }),
        open: true,
        runtimeKind: "claude_agent_sdk",
      },
    ]);
  }, 60_000);
});
