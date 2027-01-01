import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresEgressForwardRead,
  createPostgresTelemetryIngestStore,
  createPostgresWorkerUnitOfWork,
  purgeEndedWorkerCredentials,
} from "../index.ts";
import { sessionOfPackagesToken } from "../package-security/packages-token.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { newPartitionedSession } from "../testing/sessions.ts";

let client: PGlite;
let db: Database;
let sessionId: string;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  ({ sessionId } = await newPartitionedSession(db, "ended-tokens"));
});
afterAll(async () => {
  await client.close();
});

const hashOf = (token: string) =>
  new Uint8Array(createHash("sha256").update(token).digest());

const PURPOSES = ["gateway", "egress_report", "provider", "packages"] as const;

/** An attempt with one token per purpose, its ends told in SQL. */
async function attempt(
  expires: string,
  revoked = "NULL",
): Promise<Record<(typeof PURPOSES)[number], Uint8Array>> {
  const id = `att-${randomUUID()}`;
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     SELECT $1, id, 'exec-' || $1, lease_epoch, execution_generation,
       auth_revision, 'running', now() + interval '1 hour'
     FROM sessions WHERE id = $2`,
    [id, sessionId],
  );
  for (const purpose of PURPOSES) {
    await client.query(
      `INSERT INTO worker_credentials
         (token_hash, attempt_id, purpose, binding, expires_at, revoked_at)
       VALUES ($1, $2, $3, CASE WHEN $3 <> 'gateway' THEN 'bound' END,
         ${expires}, ${revoked})`,
      [hashOf(`${id} ${purpose}`), id, purpose],
    );
  }
  return Object.fromEntries(
    PURPOSES.map((purpose) => [purpose, hashOf(`${id} ${purpose}`)]),
  ) as Record<(typeof PURPOSES)[number], Uint8Array>;
}

const kept = async (tokenHash: Uint8Array) =>
  (
    await client.query(
      "SELECT 1 FROM worker_credentials WHERE token_hash = $1",
      [tokenHash],
    )
  ).rows.length === 1;

/** What each way in says to a token. */
async function told(tokens: Awaited<ReturnType<typeof attempt>>) {
  const work = createPostgresWorkerUnitOfWork(db);
  const forward = createPostgresEgressForwardRead(db);
  const asked = { host: "example.com", port: 443, entryRules: true } as const;
  return {
    worker: await work.resolveCredential(tokens.gateway),
    provider: (
      await work.authorizeEgressAtomic({
        tokenHash: tokens.provider,
        purpose: "provider",
      })
    ).outcome,
    forward: (await forward.find({ ...asked, tokenHash: tokens.egress_report }))
      .outcome,
    packages: await sessionOfPackagesToken(db, tokens.packages, {
      ended: "refused",
    }),
  };
}

const REFUSED = {
  worker: null,
  provider: "invalid_token",
  forward: "invalid_token",
  packages: null,
} as const;

describe("the worker tokens that ended", () => {
  test("go seven days after they expired or were revoked, whichever came first; a live one and one that ended since stay", async () => {
    const WEEK = "interval '7 days'";
    const gone = {
      expired: await attempt(`now() - ${WEEK}`),
      revoked: await attempt("now() + interval '1 day'", `now() - ${WEEK}`),
      expiredFirst: await attempt(`now() - ${WEEK}`, "now()"),
    };
    const stays = {
      live: await attempt("now() + interval '1 hour'"),
      expired: await attempt(`now() - ${WEEK} + interval '1 minute'`),
      revoked: await attempt(
        "now() + interval '1 day'",
        `now() - ${WEEK} + interval '1 minute'`,
      ),
    };
    const before = await told(gone.expired);
    expect(before).toEqual(REFUSED);

    expect(await purgeEndedWorkerCredentials(db)).toBe(3 * PURPOSES.length);

    for (const tokens of Object.values(gone)) {
      for (const hash of Object.values(tokens)) {
        expect(await kept(hash)).toBe(false);
      }
      // Refused as before, by every way in, late reports too.
      expect(await told(tokens)).toEqual(REFUSED);
      expect(
        await sessionOfPackagesToken(db, tokens.packages, { ended: "taken" }),
      ).toBeNull();
      expect(
        await createPostgresTelemetryIngestStore(db).attemptOfCredential(
          tokens.gateway,
        ),
      ).toBeNull();
    }
    for (const tokens of Object.values(stays)) {
      for (const hash of Object.values(tokens)) {
        expect(await kept(hash)).toBe(true);
      }
    }
    expect(await told(stays.revoked)).toEqual(REFUSED);
    expect(await told(stays.live)).toMatchObject({
      worker: { kind: "session", sessionId },
      packages: { sessionId },
    });
    expect(await purgeEndedWorkerCredentials(db)).toBe(0);
  });

  test("more than one batch of them goes in one run, and no other table loses or changes a row", async () => {
    await attempt("now() - interval '8 days'");
    // A cost and an audit record of that very attempt.
    await client.query(
      `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model,
         input_tokens, output_tokens, cache_creation_input_tokens,
         cache_creation_1h_input_tokens, cache_read_input_tokens, estimated,
         cost_usd, priced_by)
       SELECT 'ex-1', session_id, id, 'model', 1, 2, 3, 0, 4, false, 0.5, 'table'
       FROM attempts LIMIT 1`,
    );
    await client.query(
      `INSERT INTO tool_call_audits (owner_id, session_id, turn_id, attempt_id,
         call_key, phase, tool_name, decision, basis, source, record_version)
       SELECT 'owner', session_id, 1, id, 'call-1', 'decided', 'Bash', 'allow',
         'trusted_tool', 'worker_report', 1
       FROM attempts LIMIT 1`,
    );
    await client.query(
      `INSERT INTO worker_credentials (token_hash, attempt_id, purpose, expires_at, revoked_at)
       SELECT sha256(n::text::bytea), (SELECT id FROM attempts LIMIT 1),
         'gateway', now() - interval '30 days', now() - interval '30 days'
       FROM generate_series(1, 10001) n`,
    );
    const contents = async () => {
      const { rows } = await client.query<{ name: string }>(
        `SELECT table_name AS name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
           AND table_name <> 'worker_credentials' ORDER BY 1`,
      );
      const read: Record<string, string> = {};
      for (const { name } of rows) {
        const { rows: found } = await client.query<{ digest: string }>(
          `SELECT count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), ',' ORDER BY md5(t::text))), '') AS digest
           FROM "${name}" t`,
        );
        read[name] = found[0]?.digest ?? "";
      }
      return read;
    };
    const before = await contents();
    expect(before.provider_usage).toStartWith("1 ");
    expect(before.tool_call_audits).toStartWith("1 ");
    expect(await purgeEndedWorkerCredentials(db)).toBe(
      10_001 + PURPOSES.length,
    );
    expect(await contents()).toEqual(before);
  });
});
