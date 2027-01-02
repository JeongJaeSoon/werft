import {
  type EnvironmentPackage,
  environmentFits,
  type SessionEnvironmentStore,
  secretsNamedIn,
} from "@werft-ai/platform";
import { and, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import {
  recordSessionPackages,
  sessionPackagesSwitch,
} from "../package-security/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, workerLaunches } from "../schema.ts";
import { sessionConfigKeys } from "../sessions/index.ts";
import { readEnvironments } from "./facts.ts";
import {
  environmentBuildFiles,
  environmentBuildPackages,
  environmentBuilds,
  repositoryEnvironments,
} from "./schema.ts";

const ofRepository = (workspaceId: string, repositoryId: string) =>
  and(
    eq(repositoryEnvironments.workspaceId, workspaceId),
    eq(repositoryEnvironments.repositoryId, repositoryId),
  );

export const createPostgresSessionEnvironmentStore = (
  db: Database,
): SessionEnvironmentStore => ({
  async find({
    sessionId,
    attemptId,
    repositoryId,
    minReleaseAgeDays,
    arch: asking,
  }) {
    // What the session's agent may use now, as a read of its own config asks.
    const key = (await sessionConfigKeys(db, sessionId)).find(
      (one) => one.repositoryId === repositoryId,
    );
    if (key === undefined) return null;
    if (!(await sessionPackagesSwitch(db, sessionId)).enabled) return null;
    const [runs] = await db
      .select({ image: workerLaunches.image })
      .from(attempts)
      .innerJoin(
        workerLaunches,
        eq(workerLaunches.executionId, attempts.executionId),
      )
      .where(
        and(eq(attempts.id, attemptId), eq(attempts.sessionId, sessionId)),
      );
    if (runs?.image == null) return null;
    const [held] = await readEnvironments(
      db,
      sql`e.workspace_id = ${key.workspaceId}::uuid AND e.repository_id = ${repositoryId}`,
    );
    const ready = held?.ready;
    if (
      held === undefined ||
      ready == null ||
      ready.arch === null ||
      ready.sha256 === null ||
      ready.size === null ||
      held.plan === null ||
      held.plan.commands.length === 0 ||
      // A name taken by a secret since: its value is not in what was made.
      secretsNamedIn(held.plan, held.secretNames).length > 0
    ) {
      return null;
    }
    const session = {
      baseHash: held.baseHash({ image: runs.image, minReleaseAgeDays }),
      arch: asking ?? ready.arch,
    };
    if (!environmentFits({ ...ready, arch: ready.arch }, session)) {
      // Another CPU came: the next preparation may meet it.
      if (session.arch !== ready.arch) {
        await db
          .update(repositoryEnvironments)
          .set({ askedAt: sql`now()` })
          .where(
            and(
              ofRepository(key.workspaceId, repositoryId),
              sql`${ready.startedAt.toISOString()}::timestamptz < now() - interval '1 day'`,
            ),
          );
      }
      return null;
    }
    const packages = await db
      .select({
        registry: environmentBuildPackages.registry,
        name: environmentBuildPackages.name,
        version: environmentBuildPackages.version,
        early: environmentBuildPackages.early,
      })
      .from(environmentBuildPackages)
      .where(eq(environmentBuildPackages.buildId, ready.id));
    const files = await db
      .select({
        url: environmentBuildFiles.url,
        verdict: environmentBuildFiles.verdict,
      })
      .from(environmentBuildFiles)
      .where(eq(environmentBuildFiles.buildId, ready.id));
    return {
      id: ready.id,
      workspaceId: key.workspaceId,
      sha256: ready.sha256,
      size: ready.size,
      madeAt: ready.finishedAt ?? ready.startedAt,
      packages: packages as EnvironmentPackage[],
      listed: files.flatMap(({ url, verdict }) =>
        verdict === "listed" ? [url] : [],
      ),
      compares: files.some(({ verdict }) => verdict === "compared"),
    };
  },

  async compared(id) {
    const { claimedAt, reportedAt } = environmentBuilds;
    const [build] = await db
      .select({
        setupMs:
          sql<number>`extract(epoch FROM ${reportedAt} - ${claimedAt}) * 1000`.mapWith(
            Number,
          ),
      })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.id, id));
    const { buildId, digest, ...file } = getTableColumns(environmentBuildFiles);
    const files = await db
      .select(file)
      .from(environmentBuildFiles)
      .where(
        and(
          eq(environmentBuildFiles.buildId, id),
          eq(environmentBuildFiles.verdict, "compared"),
        ),
      );
    return { files, setupMs: build?.setupMs ?? 0 };
  },

  async discard(id) {
    await db
      .update(environmentBuilds)
      .set({ discardedAt: DB_NOW })
      .where(
        and(
          eq(environmentBuilds.id, id),
          isNull(environmentBuilds.discardedAt),
        ),
      );
  },

  async repositoryOf(id) {
    const [build] = await db
      .select({ repositoryId: environmentBuilds.repositoryId })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.id, id));
    return build?.repositoryId ?? null;
  },

  async wanted({ sessionId, repositoryId }) {
    // Moved at most once an hour.
    await db
      .update(repositoryEnvironments)
      .set({ wantedAt: sql`now()` })
      .where(
        and(
          eq(repositoryEnvironments.repositoryId, repositoryId),
          sql`${repositoryEnvironments.workspaceId} = (SELECT ${sessions.workspaceId} FROM ${sessions} WHERE ${sessions.id} = ${sessionId})`,
          sql`${repositoryEnvironments.wantedAt} < now() - interval '1 hour'`,
        ),
      );
  },

  used: (sessionId, { packages }) =>
    recordSessionPackages(db, sessionId, packages),
});
