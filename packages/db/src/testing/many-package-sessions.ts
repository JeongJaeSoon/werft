// Test fixture only: a workspace with thousands of sessions that took packages.
import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createPostgresPackageFindingsStore } from "../index.ts";
import { recordPackageHold } from "../package-security/package-holds.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import {
  agentGitHubSettings,
  agents,
  channelContexts,
  conversations,
  slackInstallations,
  surfaceBindings,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  type PackagesWorld,
  packagesRepository,
  packagesSession,
  packagesWorld,
} from "./package-sessions.ts";
import { routineInput } from "./routines.ts";

const REPOSITORIES = 10;
const PACKAGES = 60;
const VULNERABLE = 40;

/** The columns of `table` but `others`, to copy a row with. */
async function columnsOf(db: Database, table: string, others: string[]) {
  const [row] = rowsOf<{ names: string }>(
    await db.execute(sql`
      SELECT string_agg(quote_ident(attname), ',') AS names FROM pg_attribute
      WHERE attrelid = ${table}::regclass AND attnum > 0 AND NOT attisdropped
        AND attgenerated = ''
        AND attname NOT IN (${sql.join(
          others.map((name) => sql`${name}`),
          sql`, `,
        )})`),
  );
  return row?.names ?? "";
}

/**
 * `count` sessions of one agent over ten repositories, each of 60 packages of
 * which 40 have to be updated, and each refused one that was too new. A third
 * are of a public channel, a fifth their starter's alone; every repository
 * has a routine in that channel.
 */
export async function manyPackageSessions(
  db: Database,
  count: number,
): Promise<PackagesWorld & { repositoryId: string }> {
  const world = await packagesWorld(db);
  const { workspaceId, agentId } = world;
  const [installationId, conversationId] = [randomUUID(), randomUUID()];
  const [teamId, channelId] = ["T0MANY", "C0MANY"];
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId: "A0MANY",
    teamId,
    botUserId: "U0BOT",
    status: "verified",
    verifiedAt: new Date(),
  });
  await db
    .insert(channelContexts)
    .values({ id: randomUUID(), workspaceId, teamId, channelId });
  await db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    installationId,
    externalSurfaceId: channelId,
    surfaceKind: "public_channel",
    membership: "joined",
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
  });
  await db.insert(conversations).values({
    id: conversationId,
    workspaceId,
    agentId,
    kind: "channel",
    teamId,
    channelId,
  });
  const prefix = `many-${randomUUID().slice(0, 8)}`;
  await db
    .update(agents)
    .set({ githubEnabled: true })
    .where(eq(agents.id, agentId));
  await db.insert(agentGitHubSettings).values({
    agentId,
    workspaceId,
    repositories: Array.from(
      { length: REPOSITORIES },
      (_, n) => `${prefix}-${n}`,
    ),
    features: {} as never,
    actionsAllow: [],
  });
  for (let n = 0; n < REPOSITORIES; n += 1) {
    const updatesRepositoryId = await packagesRepository(db, `${prefix}-${n}`);
    await createPostgresRoutineStore(db).create(
      routineInput(
        { workspaceId, agentId, installationId, sessionId: "" },
        { channelId, updatesRepositoryId },
      ),
    );
  }
  const first = await packagesSession(db, world, {
    seen: true,
    repositoryId: `${prefix}-0`,
  });
  await recordPackageHold(db, {
    tokenHash: first.tokenHash,
    registry: "npm",
    package: "young",
    version: "1.0.0",
    publishedAt: new Date(),
    minReleaseAgeDays: 7,
  });
  const session = await columnsOf(db, "sessions", [
    "id",
    "repository_id",
    "parent_conversation_id",
  ]);
  const receipt = await columnsOf(db, "receipts", [
    "id",
    "target_ref",
    "result",
  ]);
  await db.transaction(async (tx) => {
    // Rows by the hundred thousand; what guards them is not under test.
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`
      INSERT INTO sessions (id, repository_id, parent_conversation_id, ${sql.raw(session)})
      SELECT gen_random_uuid(), ${prefix}::text || '-' || n % ${REPOSITORIES}::int,
        CASE WHEN n % 3 = 0 THEN ${conversationId}::uuid END, ${sql.raw(session)}
      FROM sessions, generate_series(1, ${count - 1}::int) n
      WHERE id = ${first.sessionId}::uuid`);
    await tx.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision)
      SELECT s.id, ${workspaceId}, ${workspaceId}::uuid, 'private', 1
      FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM sessions
        WHERE owner_id = ${workspaceId}) s WHERE s.n % 5 = 0`);
    // A session's rows lie together, as its reports write them: a read that
    // looks for them from the first row on is then as slow as it can be.
    await tx.execute(sql`
      INSERT INTO session_package_versions (session_id, registry, name, version, installed_at)
      SELECT s.id, 'npm', 'lib-' || n, '2.3.0', now() - n * interval '1 hour'
      FROM sessions s, generate_series(1, ${PACKAGES}::int) n
      WHERE s.owner_id = ${workspaceId}
      ORDER BY s.id, n`);
    await tx.execute(sql`
      INSERT INTO package_versions (registry, name, version)
      SELECT 'npm', 'lib-' || n, v || '.3.0'
      FROM generate_series(1, 2000) n, generate_series(1, 5) v
      ON CONFLICT DO NOTHING`);
    await tx.execute(sql`
      INSERT INTO receipts (id, target_ref, result, ${sql.raw(receipt)})
      SELECT gen_random_uuid(),
        jsonb_set(r.target_ref, '{session_id}', to_jsonb(s.id::text)),
        jsonb_set(r.result, '{package}',
          to_jsonb('young-' || (row_number() OVER ()) % 300)),
        ${sql.raw(
          receipt
            .split(",")
            .map((name) => `r.${name}`)
            .join(","),
        )}
      FROM (SELECT * FROM receipts WHERE operation = 'fetch_package'
        AND owner_id = ${workspaceId}) r, sessions s
      WHERE s.owner_id = ${workspaceId}`);
  });
  const findings = createPostgresPackageFindingsStore(db);
  await findings.trackRepositories();
  const names = Array.from({ length: 2000 }, (_, n) => `lib-${n + 1}`);
  const commitSha = createHash("sha1").update(prefix).digest("hex");
  for (let n = 0; n < REPOSITORIES; n += 1) {
    const key = { workspaceId, repositoryId: `${prefix}-${n}` };
    await findings.saveLockfiles(key, {
      commitSha,
      versions: names.map((name) => ["npm", name, "2.3.0"]),
      whole: true,
    });
    await findings.saveVulnerable(
      { ...key, commitSha },
      createHash("sha256").update(prefix).digest("hex"),
      names.slice(0, VULNERABLE).map((name) => ({
        registry: "npm",
        name,
        version: "2.3.0",
        severity: "high",
        fixed: "2.3.2",
        advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
      })),
    );
  }
  await db.execute(sql`ANALYZE`);
  return { ...world, repositoryId: `${prefix}-0` };
}
