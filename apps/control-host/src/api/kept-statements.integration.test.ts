import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { createLogger } from "@werft-ai/observability";
import {
  callerFor,
  createSessionService,
  type SessionService,
} from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { testCatalog } from "../testing/catalog.ts";
import { releaseIn, sessionReleases, TEST_OWNER } from "../testing/releases.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { createApiPool } from "./pool.ts";

// The verdicts of the session API on a connection that has kept the plans of
// its largest statements: what is reused is how to look, never what was seen.

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("session requests on kept statements", () => {
  let database: TempDatabase;
  let pool: Pool;
  let service: SessionService;
  let shares: ReturnType<typeof schema.createPostgresSessionShareStore>;
  // The one who started the session, and the one whose requests are watched.
  const starter = { user: randomUUID(), key: randomUUID() };
  const reader = { user: randomUUID(), key: randomUUID() };
  const scopes = ["sessions:read", "sessions:write"] as const;
  const caller = (person: typeof reader) =>
    callerFor(
      {
        kind: "api_key",
        id: person.key,
        owner_id: TEST_OWNER,
        workspace_id: TEST_OWNER,
        scopes: [...scopes],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: person.user, kind: "personal", issuerId: person.user },
    );
  let session: string;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "kept_statements" });
    pool = createApiPool(database.url, createLogger());
    // One connection, so every request meets the plans the ones before left.
    pool.options.max = 1;
    const db = drizzle(pool, { schema: tables }) as unknown as Database;
    const releaseId = await releaseIn(db);
    shares = schema.createPostgresSessionShareStore(db);
    for (const { user: id, key } of [starter, reader]) {
      await db
        .insert(schema.users)
        .values({ id, email: `${id}@example.invalid`, displayName: "Member" });
      await db
        .insert(schema.memberships)
        .values({ workspaceId: TEST_OWNER, userId: id, role: "member" });
      await joinFixtureTeam(db, TEST_OWNER, id);
      await db.insert(schema.apiKeys).values({
        id: key,
        keyHash: createHash("sha256").update(randomUUID()).digest(),
        ownerId: TEST_OWNER,
        workspaceId: TEST_OWNER,
        scopes: [...scopes],
        kind: "personal",
        name: "kept statements",
        createdByUserId: id,
      });
    }
    const catalog = testCatalog({
      repositories: {
        "sample-app": {
          url: "https://git.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    });
    const limits = {
      storageLimitBytes: 1e12,
      sessionCostLimitUsd: 100,
      sessionTokenLimit: null,
    };
    const inputs = schema.createPostgresSessionUnitOfWork(db);
    service = createSessionService({
      place: { observe: async () => {} },
      authorization: wireAuthorization({
        db,
        apiUrl: "http://slack.invalid/api",
        appStore: {} as never,
        secrets: () => ({}) as never,
        logger: createLogger(),
      }).authorization,
      catalog,
      controls: schema.createPostgresSessionControl(db),
      reader: schema.createPostgresSessionReader(db),
      inputs,
      limits,
      releases: sessionReleases(db, catalog),
    });
    const accepted = await inputs.acceptInputAtomic({
      limits,
      principal: caller(starter),
      idempotencyKey: randomUUID(),
      payloadHash: "hash",
      agentReleaseId: releaseId,
      model: "model-a",
      repository: {
        id: "sample-app",
        url: "https://git.invalid/app.git",
        branch: "main",
      },
      message: "hello",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    session = accepted.response.session_id;
    // Past the five runs after which PostgreSQL may keep one plan for all.
    for (let run = 0; run < 8; run += 1) {
      await read();
      await write();
    }
  });

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  const read = () => service.getSession(caller(reader), session);
  const write = () =>
    service.appendMessage(caller(reader), session, {
      idempotencyKey: randomUUID(),
      body: { message: "again", mode: "enqueue" },
    });
  const refused = (work: Promise<unknown>) =>
    work.then(
      () => false,
      (error: { code?: string }) => error.code,
    );
  const shareWith = async (person: typeof reader) =>
    expect(
      await shares.set({
        principal: caller(starter),
        ownerId: TEST_OWNER,
        workspaceId: TEST_OWNER,
        sessionId: session,
        scope: "people",
        userIds: [person.user],
        teamIds: [],
        updatedBy: starter.user,
        receiptId: randomUUID(),
      }),
    ).toMatchObject({ outcome: "changed" });
  const plans = async () =>
    (
      await pool.query<{ kept: number; shared: number }>(
        `SELECT count(*)::int AS kept,
                count(*) FILTER (WHERE generic_plans > 0)::int AS shared
           FROM pg_prepared_statements`,
      )
    ).rows[0];

  test("a session no longer shared with a person refuses the next request, and shared again answers the next", async () => {
    expect((await plans())?.shared).toBeGreaterThan(5);
    await shareWith(starter);
    expect(await refused(read())).toBe("NOT_FOUND");
    expect(await refused(write())).toBe("NOT_FOUND");
    await shareWith(reader);
    expect(await refused(read())).toBe(false);
    expect(await refused(write())).toBe(false);
  });

  test("requests go on after every table has got a column", async () => {
    const before = await plans();
    const { rows } = await pool.query<{ name: string }>(
      "SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace",
    );
    expect(rows.length).toBeGreaterThan(100);
    for (const { name } of rows) {
      await pool.query(`ALTER TABLE "${name}" ADD COLUMN added_meanwhile int`);
    }
    await read();
    await write();
    expect(await plans()).toEqual(before);
  });
});
