import {
  type BlockedPackage,
  type EnvironmentBuild,
  type EnvironmentFacts,
  type EnvironmentFile,
  type EnvironmentKey,
  type EnvironmentPlan,
  environmentBaseHash,
  payloadHash,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { repositoriesOfAgents } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  apiConnectionFields,
  catalogRepositories,
  egressBundleEntries,
  egressBundlePlaces,
  packageAllowances,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  environmentBuildFiles,
  environmentBuilds,
  repositoryEnvironments,
} from "./schema.ts";

/** What a preparation is made under besides its plan. */
export type EnvironmentUnder = { image: string; minReleaseAgeDays: number };

const agentsOf = sql`SELECT used.agent_id FROM (${repositoriesOfAgents}) used
  WHERE used.workspace_id = e.workspace_id AND used.repository_id = e.repository_id`;

// The addresses allowed or blocked for every agent. One agent's own are asked
// about as its session starts.
const network = sql`(SELECT md5(coalesce(string_agg(n.line, E'\n' ORDER BY n.line), '')) FROM (
  SELECT DISTINCT concat_ws('|', n.kind, n.host, n.port, n.methods, n.path_patterns, n.network) AS line
  FROM ${egressBundleEntries} n
  JOIN ${egressBundlePlaces} p ON p.workspace_id = n.workspace_id AND p.bundle_id = n.bundle_id
  WHERE n.workspace_id = e.workspace_id AND p.agent_id IS NULL) n)`;

const allowed = sql`(SELECT md5(coalesce(string_agg(n.line, E'\n' ORDER BY n.line), '')) FROM (
  SELECT DISTINCT concat_ws('|', pa.registry, pa.name, pa.version, pa.reason) AS line
  FROM ${packageAllowances} pa
  WHERE pa.workspace_id = e.workspace_id AND pa.ended_at IS NULL AND pa.until > now()) n)`;

const secretNames = sql`(SELECT coalesce(json_agg(DISTINCT f.env_name), '[]'::json)
  FROM ${apiConnectionFields} f
  WHERE f.workspace_id = e.workspace_id
    AND (f.agent_id IS NULL OR f.agent_id IN (${agentsOf})))`;

const FILES_SHOWN = 20;
/** As people may be told of them: what follows a `?` stays in the table. */
const filesOf = (alias: SQL, verdict: EnvironmentFile["verdict"]) => sql`(
  SELECT coalesce(jsonb_agg(f.shown ORDER BY f.shown ->> 'file'), '[]'::jsonb) FROM (
    SELECT DISTINCT jsonb_build_object('reason', f.reason, 'file',
      regexp_replace(split_part(f.url, '?', 1), '^https?://', '')) AS shown
    FROM ${environmentBuildFiles} f
    WHERE f.build_id = ${alias}.id AND f.verdict = ${verdict}
    ORDER BY 1 LIMIT ${FILES_SHOWN}) f)`;

/** A build without its log, which may be long. */
const buildOf = (alias: SQL) => sql`jsonb_build_object(
  'id', ${alias}.id, 'state', ${alias}.state, 'commitSha', ${alias}.commit_sha,
  'plan', ${alias}.plan, 'baseHash', ${alias}.base_hash, 'image', ${alias}.image,
  'stoppedAt', ${alias}.stopped_at, 'exitCode', ${alias}.exit_code,
  'hosts', ${alias}.hosts, 'blocked', ${alias}.blocked, 'stops', ${alias}.stops, 'arch', ${alias}.arch,
  'sha256', ${alias}.sha256, 'size', ${alias}.size,
  'unverified', ${filesOf(alias, "unverified")}, 'blockedFiles', ${filesOf(alias, "blocked")},
  'discarded', ${alias}.discarded_at IS NOT NULL,
  'startedAt', ${alias}.started_at, 'finishedAt', ${alias}.finished_at)`;

type BuildRow = {
  id: string;
  state: EnvironmentBuild["state"];
  commitSha: string;
  plan: EnvironmentPlan;
  baseHash: string;
  image: string;
  stoppedAt: number | null;
  exitCode: number | null;
  hosts: string[];
  blocked: BlockedPackage[];
  unverified: { file: string }[];
  blockedFiles: {
    file: string;
    reason: NonNullable<EnvironmentFile["reason"]>;
  }[];
  discarded: boolean;
  stops: number;
  arch: string | null;
  sha256: string | null;
  size: number | null;
  startedAt: string;
  finishedAt: string | null;
};

/** The last day anything blocked may be had, where each has one. */
function blockedUntil({
  blocked,
  blockedFiles,
}: BuildRow): EnvironmentBuild["blockedUntil"] {
  if (blocked.length + blockedFiles.length === 0) return null;
  const days = blocked.flatMap(({ until }) => until ?? []).sort();
  const last = days.at(-1);
  return last === undefined ||
    days.length < blocked.length ||
    blockedFiles.length > 0
    ? "unknown"
    : new Date(last);
}

const builtOf = ({ unverified, ...row }: BuildRow) => ({
  ...row,
  unverifiedFiles: unverified.map(({ file }) => file),
  blockedUntil: blockedUntil({ unverified, ...row }),
  planHash: row.plan.hash,
  startedAt: new Date(row.startedAt),
  finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt),
});
export type StoredBuild = ReturnType<typeof builtOf>;

export type StoredEnvironment = EnvironmentKey & {
  /** Null until the registered branch was read. */
  plan: EnvironmentPlan | null;
  commitSha: string | null;
  askedAt: Date | null;
  wantedAt: Date;
  secretNames: string[];
  /** Some agent that uses it may take public packages. */
  packages: boolean;
  /** The image the scheduler prepares on. */
  image: string | null;
  baseHash(under: EnvironmentUnder): string;
  latest: StoredBuild | null;
  /** What sessions start from. */
  ready: StoredBuild | null;
};

const buildBy = (only: SQL) => sql`(SELECT ${buildOf(sql`b`)}
  FROM ${environmentBuilds} b
  WHERE b.workspace_id = e.workspace_id AND b.repository_id = e.repository_id AND ${only}
  ORDER BY b.started_at DESC, b.id LIMIT 1)`;

/** The environments `which` picks of `e`, of repositories still connected. */
export async function readEnvironments(
  db: Database,
  which: SQL,
): Promise<StoredEnvironment[]> {
  const rows = rowsOf<{
    workspace_id: string;
    repository_id: string;
    plan: EnvironmentPlan | null;
    commit_sha: string | null;
    asked_at: Date | string | null;
    wanted_at: Date | string;
    image: string | null;
    network: string;
    allowed: string;
    secret_names: string[];
    packages: boolean;
    latest: BuildRow | null;
    ready: BuildRow | null;
  }>(
    await db.execute(sql`
      SELECT e.workspace_id, e.repository_id,
        CASE WHEN e.branch = c.branch THEN e.plan END AS plan, e.commit_sha,
        e.asked_at, e.wanted_at, e.image,
        ${network} AS network, ${allowed} AS allowed,
        ${secretNames} AS secret_names,
        EXISTS (SELECT 1 FROM ${agents} a WHERE a.id IN (${agentsOf})
          AND a.packages_enabled AND a.status = 'active') AS packages,
        ${buildBy(sql`true`)} AS latest,
        ${buildBy(sql`b.state = 'ready' AND b.discarded_at IS NULL`)} AS ready
      FROM ${repositoryEnvironments} e
      JOIN ${catalogRepositories} c ON c.id = e.repository_id
        AND c.removed_at IS NULL
      WHERE ${which}
      ORDER BY e.workspace_id, e.repository_id`),
  );
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    repositoryId: row.repository_id,
    plan: row.plan,
    commitSha: row.commit_sha,
    askedAt: row.asked_at === null ? null : new Date(row.asked_at),
    wantedAt: new Date(row.wanted_at),
    secretNames: row.secret_names,
    packages: row.packages,
    image: row.image,
    baseHash: ({ image, minReleaseAgeDays }) =>
      environmentBaseHash(
        payloadHash({
          image,
          minReleaseAgeDays,
          network: row.network,
          allowed: row.allowed,
        }),
      ),
    latest: row.latest && builtOf(row.latest),
    ready: row.ready && builtOf(row.ready),
  }));
}

/** What the scheduler weighs, of those with something to prepare. */
export const factsOf = (
  { plan, commitSha, ...of }: StoredEnvironment,
  under: EnvironmentUnder,
): EnvironmentFacts[] =>
  plan === null || commitSha === null || !of.packages
    ? []
    : [
        {
          workspaceId: of.workspaceId,
          repositoryId: of.repositoryId,
          plan,
          commitSha,
          baseHash: of.baseHash(under),
          askedAt: of.askedAt,
          wantedAt: of.wantedAt,
          latest: of.latest,
          secretNames: of.secretNames,
        },
      ];
