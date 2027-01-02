import { createHash } from "node:crypto";
import {
  ENVIRONMENT_FILES_MAX,
  type EnvironmentRunStore,
  hashToken,
  isRuledEnvironment,
  type PreparationRun,
} from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import {
  and,
  eq,
  isNotNull,
  isNull,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { egressProxiesSince } from "../sessions/index.ts";
import { endEnvironmentBuild } from "./build-end.ts";
import {
  environmentBuildFiles,
  environmentBuildPackages,
  environmentBuilds,
} from "./schema.ts";

/** Enough to say where a preparation reached for; a loop makes no row longer. */
const HOSTS_KEPT = 20;
const BLOCKED_KEPT = 20;
const ROWS_AT_ONCE = 2_000;
/**
 * Nobody is asked sooner after the worker told: a proxy says it runs every ten
 * seconds, so one that started just before is among those waited for.
 */
const ASKED_AFTER = sql`interval '15 seconds'`;

const RUN = {
  id: environmentBuilds.id,
  workspaceId: environmentBuilds.workspaceId,
  repositoryId: environmentBuilds.repositoryId,
  commitSha: environmentBuilds.commitSha,
  plan: environmentBuilds.plan,
  fetched: sql<boolean>`${environmentBuilds.fetchedAt} IS NOT NULL`,
};

// Two answers to one request, of one proxy or two: which of them a command
// went by is not known.
const disagreeing = sql`SELECT 1 FROM ${environmentBuildFiles} f
  WHERE f.build_id = ${environmentBuilds.id} AND f.verdict = 'compared'
  GROUP BY f.method, f.url, f.user_agent, f.accept
  HAVING count(DISTINCT (f.status, split_part(f.location, '?', 1), f.told, f.sha256)) > 1`;
const filesWith = (verdict: "blocked" | "unverified") =>
  sql`SELECT 1 FROM ${environmentBuildFiles} f
    WHERE f.build_id = ${environmentBuilds.id} AND f.verdict = ${verdict}`;
const tooManyFiles = sql`(SELECT count(*) FROM ${environmentBuildFiles} f
  WHERE f.build_id = ${environmentBuilds.id}) > ${ENVIRONMENT_FILES_MAX}`;

const running = (which: SQL | undefined) =>
  and(which, eq(environmentBuilds.state, "running"));
const withHosts = (more: readonly string[]) =>
  sql`ARRAY(SELECT DISTINCT unnest(${environmentBuilds.hosts} || ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(more)}::jsonb))) ORDER BY 1 LIMIT ${HOSTS_KEPT})`;
const byToken = (hash: Uint8Array) =>
  running(eq(environmentBuilds.tokenHash, Buffer.from(hash)));

export const createPostgresEnvironmentRunStore = (
  db: Database,
): EnvironmentRunStore => ({
  async claim(nonceHash) {
    const token = mint("environmentToken");
    const traceId = mint("egressTraceId");
    const [run] = await db
      .update(environmentBuilds)
      .set({
        claimedAt: DB_NOW,
        tokenHash: hashToken(token),
        traceHash: hashToken(traceId),
      })
      .where(
        and(
          running(eq(environmentBuilds.nonceHash, Buffer.from(nonceHash))),
          isNull(environmentBuilds.claimedAt),
        ),
      )
      .returning({ ...RUN, baseHash: environmentBuilds.baseHash });
    if (run === undefined) return null;
    const { baseHash, ...claimed } = run;
    return { ...claimed, token, traceId, ruled: isRuledEnvironment(baseHash) };
  },

  async run(tokenHash) {
    const [run] = await db
      .select(RUN)
      .from(environmentBuilds)
      .where(byToken(tokenHash));
    return (run satisfies PreparationRun | undefined) ?? null;
  },

  async fetched(tokenHash) {
    const shut = await db
      .update(environmentBuilds)
      .set({ fetchedAt: DB_NOW })
      .where(byToken(tokenHash))
      .returning({ id: environmentBuilds.id });
    return shut.length > 0;
  },

  async took(tokenHash, packages) {
    // Of one that ended too: the report follows the download.
    const [build] = await db
      .select({ id: environmentBuilds.id })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.tokenHash, Buffer.from(tokenHash)));
    if (build === undefined) return false;
    for (let at = 0; at < packages.length; at += ROWS_AT_ONCE) {
      await db
        .insert(environmentBuildPackages)
        .values(
          packages
            .slice(at, at + ROWS_AT_ONCE)
            .map((taken) => ({ buildId: build.id, ...taken })),
        )
        .onConflictDoNothing();
    }
    return true;
  },

  async held(tokenHash, block) {
    const { blocked } = environmentBuilds;
    const one = sql`${JSON.stringify([block])}::jsonb`;
    const [build] = await db
      .update(environmentBuilds)
      .set({
        blocked: sql`CASE WHEN ${blocked} @> ${one} OR jsonb_array_length(${blocked}) >= ${BLOCKED_KEPT} THEN ${blocked} ELSE ${blocked} || ${one} END`,
      })
      .where(byToken(tokenHash))
      .returning({ id: environmentBuilds.id });
    return build !== undefined;
  },

  async traced(traceHash) {
    const [build] = await db
      .select({ id: environmentBuilds.id })
      .from(environmentBuilds)
      .where(eq(environmentBuilds.traceHash, Buffer.from(traceHash)));
    return build !== undefined;
  },

  async bind(traceHash, client) {
    const [build] = await db
      .update(environmentBuilds)
      .set({
        client: sql`coalesce(${environmentBuilds.client}, ${client}::text)`,
      })
      .where(running(eq(environmentBuilds.traceHash, Buffer.from(traceHash))))
      .returning({ client: environmentBuilds.client });
    if (build === undefined) return null;
    return build.client === client ? "bound" : "elsewhere";
  },

  async asking(traceHash, client) {
    const [build] = await db
      .select({
        id: environmentBuilds.id,
        workspaceId: environmentBuilds.workspaceId,
        baseHash: environmentBuilds.baseHash,
      })
      .from(environmentBuilds)
      .where(
        running(
          and(
            eq(environmentBuilds.traceHash, Buffer.from(traceHash)),
            eq(environmentBuilds.client, client),
          ),
        ),
      );
    if (build === undefined) return null;
    const { baseHash, ...asking } = build;
    return isRuledEnvironment(baseHash) ? asking : null;
  },

  async sawFiles(proxy, id, files) {
    const open = running(
      sql`${environmentBuilds.id} = ${id} AND NOT ${proxy}::uuid = ANY(${environmentBuilds.witnesses})`,
    );
    const hosts = files.flatMap(({ verdict, url }) =>
      verdict === "unverified" ? [new URL(url).hostname] : [],
    );
    // An earlier release that hears the last proxy knows these two alone.
    const [build] = await db
      .update(environmentBuilds)
      .set({
        hosts: withHosts(hosts),
        refused: sql`${environmentBuilds.refused} OR ${files.some(({ verdict }) => verdict === "blocked")}`,
      })
      .where(open)
      .returning({ id: environmentBuilds.id });
    if (build === undefined) return false;
    if (files.length === 0) return true;
    await db
      .insert(environmentBuildFiles)
      .values(
        files.map((file) => ({
          buildId: id,
          digest: createHash("sha256")
            .update(JSON.stringify(Object.entries(file).sort()))
            .digest("hex"),
          ...file,
        })),
      )
      .onConflictDoNothing();
    return true;
  },

  async finish(tokenHash, outcome) {
    const ended = await db
      .update(environmentBuilds)
      .set({
        reportedAt: DB_NOW,
        log: outcome.log,
        arch: outcome.arch,
        ...(outcome.kind === "made"
          ? { sha256: outcome.sha256, size: outcome.size }
          : { stoppedAt: outcome.at, exitCode: outcome.exitCode }),
      })
      .where(
        and(
          running(byToken(tokenHash)),
          isNotNull(environmentBuilds.fetchedAt),
          // No proxy could say what it refused one it never saw.
          isNotNull(environmentBuilds.client),
          isNull(environmentBuilds.reportedAt),
        ),
      )
      .returning({ id: environmentBuilds.id });
    return ended.length > 0;
  },

  async asked(proxy) {
    const { claimedAt, reportedAt, witnesses } = environmentBuilds;
    const ago = (at: SQLWrapper) =>
      sql<number>`extract(epoch FROM clock_timestamp() - ${at}) * 1000`.mapWith(
        Number,
      );
    const [build] = await db
      .select({
        id: environmentBuilds.id,
        client: sql<string>`${environmentBuilds.client}`,
        forMs: ago(claimedAt),
        endedMs: ago(reportedAt),
      })
      .from(environmentBuilds)
      .where(
        running(
          sql`${reportedAt} <= now() - ${ASKED_AFTER} AND NOT ${proxy}::uuid = ANY(${witnesses})`,
        ),
      );
    return build ?? null;
  },

  async witnessed(proxy, { id, complete, hosts, refused }) {
    const { hosts: kept, witnesses } = environmentBuilds;
    const [build] = await db
      .update(environmentBuilds)
      .set({
        witnesses: sql`array_append(${witnesses}, ${proxy}::uuid)`,
        hosts: withHosts(hosts),
        refused: sql`${environmentBuilds.refused} OR ${refused}`,
      })
      .where(
        running(
          sql`${environmentBuilds.id} = ${id} AND ${environmentBuilds.reportedAt} IS NOT NULL AND NOT ${proxy}::uuid = ANY(${witnesses})`,
        ),
      )
      .returning({
        claimedAt: environmentBuilds.claimedAt,
        witnesses,
      });
    if (build === undefined || build.claimedAt === null) return;
    if (!complete) {
      // A command may have failed for want of what the proxy could not give.
      await endEnvironmentBuild(db, id, sql`false`);
      return;
    }
    const ran = await egressProxiesSince(db, build.claimedAt);
    // Without the one that answers, the list is not all of them.
    if (!ran.includes(proxy)) return;
    if (!ran.every((one) => build.witnesses.includes(one))) return;
    await db
      .update(environmentBuilds)
      .set({
        // A preparation whose commands all passed is kept only now: some pass
        // without the file they were refused. The worst of what it asked for
        // decides, and then how the commands went.
        state: sql`CASE
          WHEN ${environmentBuilds.blocked} <> '[]'::jsonb OR EXISTS (${filesWith("blocked")}) THEN 'failed'
          WHEN cardinality(${kept}) > 0 OR ${environmentBuilds.refused} OR EXISTS (${filesWith("unverified")})
            OR EXISTS (${disagreeing}) OR ${tooManyFiles} THEN 'outside'
          WHEN ${environmentBuilds.sha256} IS NULL THEN 'failed' ELSE 'ready' END`,
        finishedAt: DB_NOW,
        stops: 0,
      })
      .where(running(eq(environmentBuilds.id, id)));
  },
});
