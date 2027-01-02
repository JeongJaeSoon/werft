import { isIP } from "node:net";
import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  PACKAGE_FILE_HOSTS,
} from "@werft-ai/contracts";
import type {
  EgressForwardFinding,
  EgressForwardRead,
  SessionGitHubApi,
  WorkspaceAddress,
} from "@werft-ai/platform";
import {
  apiConnectionHeaderOf,
  egressHostsOpening,
  openedByOwnRow,
} from "@werft-ai/platform";
import { READ_ONLY_METHODS } from "@werft-ai/system/entry-rules";
import {
  and,
  type Column,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  recordEgressStopRefusal,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { agentIdOfRelease, releaseOfAssistant } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import {
  agentApiConnectionFields,
  envNameUnusable,
} from "../extensions/index.ts";
import {
  attemptReadsOnly,
  githubApiAt,
  sessionGitHubApi,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  apiConnectionHosts,
  apiConnections,
  attempts,
  egressBundleEntries,
  egressBundlePlaces,
  sessions,
  turns,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { placedFor, plainAllow } from "./egress-bundle-match.ts";
import { egressStopped, lastHandedTurn } from "./egress-turn.ts";
import { attemptHoldsConditions } from "./fence.ts";

const narrowed = (entry: {
  methods: unknown[] | null;
  pathPatterns: unknown[];
}): boolean => entry.methods !== null || entry.pathPatterns.length > 0;

/** Whether the session's workspace or its agent has public web read on. */
export const publicWebReadOf = (workspaceId: Column, agentId: SQL) =>
  sql<boolean>`(EXISTS (SELECT 1 FROM ${workspaces} WHERE ${workspaces.id} = ${workspaceId} AND ${workspaces.settings} -> 'public_web_read' = 'true'::jsonb) OR EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agentId} AND ${agents.publicWebRead}))`;

/** What is set for one address, for one agent. */
type AddressSettings = {
  /**
   * The entries placed for it: the agent's own first, so its allow's network
   * is the one told, and the exact host's before a wildcard's.
   */
  entries: ReadonlyArray<
    Pick<
      typeof egressBundleEntries.$inferSelect,
      "id" | "host" | "kind" | "methods" | "pathPatterns" | "network"
    >
  >;
  /** The GitHub API it goes to in the App's name; null when it does not. */
  github: SessionGitHubApi | null;
  /** The fields of the connections whose keys go there. */
  fields: ReadonlyArray<
    Parameters<typeof apiConnectionHeaderOf>[0] & { opensAddress: boolean }
  >;
};

/**
 * The address judged for a proxy that holds an entry's methods and paths:
 * a block of the whole address shuts it; with an allow it is listed, and when
 * any entry names methods or paths every entry for it goes along, for the
 * proxy to judge each request by. An API connection a workspace owner
 * registered opens its own address where no entry names it; one an agent's
 * manager registered opens none. A GitHub API is opened the same way to
 * a session that goes there in the App's name. With no allow it is otherwise
 * unlisted, unless public web read is on and the host is a name: then it
 * opens read-only and with no connection's key, its narrowed blocks still
 * holding. Whether the name's addresses are public is the proxy's to judge,
 * as for any public row.
 */
export async function findForEntryRules(
  db: Database,
  where: {
    workspaceId: string;
    sessionId: string;
    agentId: string | null;
    host: string;
    port: number;
    apiConnections: boolean;
    publicWebRead: boolean;
  },
): Promise<EgressForwardFinding> {
  const entries = await entriesAt(db, where);
  const { agentId } = where;
  const asks =
    where.apiConnections && agentId !== null && !entries.some(blocksWhole);
  const github = asks
    ? await sessionGitHubApi(db, where.sessionId, where)
    : null;
  const fields =
    asks && (github === null || github.enterpriseRoot === null)
      ? await agentApiConnectionFields(db, {
          workspaceId: where.workspaceId,
          agentId,
          address: where,
        })
      : [];
  const found = findAmong({ entries, github, fields }, where);
  return asks
    ? withPackageFiles(db, found, entries, { ...where, agentId })
    : found;
}

/** The address as the whole workspace has it, for a preparation that is every agent's. */
export async function findForWorkspace(
  db: Database,
  where: { workspaceId: string; host: string; port: number },
): Promise<WorkspaceAddress> {
  const entries = await entriesAt(db, { ...where, agentId: null });
  const [keyed] = await db
    .select({ one: sql`1` })
    .from(apiConnectionHosts)
    .innerJoin(
      apiConnections,
      eq(apiConnections.id, apiConnectionHosts.connectionId),
    )
    .where(
      and(
        eq(apiConnectionHosts.workspaceId, where.workspaceId),
        eq(apiConnectionHosts.host, where.host),
        eq(apiConnectionHosts.port, where.port),
        isNull(apiConnections.agentId),
      ),
    )
    .limit(1);
  const ofKey = keyed !== undefined || (await githubApiAt(db, where)) !== null;
  return {
    found: ofKey
      ? { outcome: "unlisted" }
      : findAmong(
          { entries, github: null, fields: [] },
          { ...where, publicWebRead: false },
        ),
    blocks: entries.filter(({ kind }) => kind === "block").map(ruleOf),
  };
}

const ruleOf = (entry: AddressSettings["entries"][number]) => ({
  kind: entry.kind,
  methods: entry.methods,
  pathPatterns: entry.pathPatterns,
});

/**
 * Adds what the address is to a session that may use a secret registered to
 * read the registry whose downloads come from it. What an entry allows there
 * stands, and so does what one blocks. Nothing is added where every read goes
 * already, nor where a key goes to the address itself.
 */
async function withPackageFiles(
  db: Database,
  found: EgressForwardFinding,
  entries: AddressSettings["entries"],
  where: { workspaceId: string; agentId: string; host: string; port: number },
): Promise<EgressForwardFinding> {
  const registry = registryOf(where.host);
  if (registry === undefined || where.port !== HTTPS_PORT) return found;
  if (
    found.outcome === "listed" &&
    (found.rules === undefined ||
      found.allowedBy === ALLOWED_BY_PUBLIC_WEB_READ)
  ) {
    return found;
  }
  const asked = { ...where, host: registry };
  if ((await entriesAt(db, asked)).some(blocksWhole)) return found;
  const levels = (
    await agentApiConnectionFields(db, { ...where, address: asked })
  )
    .filter(
      (field) =>
        field.opensAddress &&
        reads(field) &&
        (field.openedBy.length === 0 || field.openedBy.some(reads)) &&
        apiConnectionHeaderOf(field) !== null &&
        !envNameUnusable(field.envName),
    )
    .map((field) => (field.agentId === null ? "workspace" : "agent"));
  if (levels.length === 0) return found;
  const downloads = {
    kind: "allow" as const,
    methods: ["GET", "HEAD"],
    pathPatterns: [],
  };
  return {
    ...found,
    packageFiles: {
      levels: [...new Set(levels)],
      instead:
        found.outcome === "listed"
          ? { ...found, rules: [downloads, ...(found.rules ?? [])] }
          : {
              outcome: "listed",
              workspaceId: where.workspaceId,
              network: "public",
              allowedBy: registry,
              rules: [downloads, ...entries.map(ruleOf)],
            },
    },
  };
}

const reads = ({ methods }: { methods: string[] | null }) =>
  methods === null || methods.includes("GET");
const HTTPS_PORT = 443;
const registryOf = (host: string): string | undefined =>
  Object.keys(PACKAGE_FILE_HOSTS).find(
    (registry) => PACKAGE_FILE_HOSTS[registry] === host,
  );

/** What is allowed or blocked at the address for the agent, its own first. */
function entriesAt(
  db: Database,
  where: {
    workspaceId: string;
    agentId: string | null;
    host: string;
    port: number;
  },
) {
  return db
    .select({
      id: egressBundleEntries.id,
      host: egressBundleEntries.host,
      kind: egressBundleEntries.kind,
      methods: egressBundleEntries.methods,
      pathPatterns: egressBundleEntries.pathPatterns,
      network: egressBundleEntries.network,
    })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(
      and(
        eq(egressBundleEntries.workspaceId, where.workspaceId),
        inArray(egressBundleEntries.host, egressHostsOpening(where.host)),
        eq(egressBundleEntries.port, where.port),
        placedFor(where.agentId),
      ),
    )
    .orderBy(
      sql`${egressBundlePlaces.agentId} NULLS LAST`,
      sql`${egressBundleEntries.host} = ${where.host} DESC`,
      egressBundleEntries.id,
    );
}

const blocksWhole = (entry: AddressSettings["entries"][number]): boolean =>
  entry.kind === "block" && !narrowed(entry);

/** `findForEntryRules` over settings already read. */
function findAmong(
  { entries: placed, github, fields: going }: AddressSettings,
  where: { workspaceId: string; host: string; publicWebRead: boolean },
): EgressForwardFinding {
  // A bundle placed on the workspace and on the agent names its entry twice.
  const entries = [
    ...new Map(placed.map((entry) => [entry.id, entry])).values(),
  ];
  if (entries.some(blocksWhole)) {
    return { outcome: "unlisted", blocked: true };
  }
  // No allow opens the host its repositories' git credentials go to, so the
  // API stands there by itself; what an entry blocks stays shut.
  if (github !== null && github.enterpriseRoot !== null) {
    const blocks = entries.filter((entry) => entry.kind === "block");
    return {
      outcome: "listed",
      workspaceId: where.workspaceId,
      network: github.network,
      connectionOnly: true,
      enterpriseApi: true,
      connectionHeaders: ["authorization"],
      ...(blocks.length === 0
        ? {}
        : {
            rules: [
              { kind: "allow", methods: null, pathPatterns: [] },
              ...blocks.map(ruleOf),
            ],
          }),
    };
  }
  const fields = going.filter((field) => apiConnectionHeaderOf(field) !== null);
  const headers = [
    ...fields.flatMap((field) => apiConnectionHeaderOf(field) ?? []),
    ...(github === null ? [] : ["authorization"]),
  ];
  const connection =
    headers.length === 0
      ? {}
      : { connectionHeaders: [...new Set(headers)].sort() };
  if (
    entries.length === 0 &&
    (github !== null || fields.some((field) => field.opensAddress))
  ) {
    return {
      outcome: "listed",
      workspaceId: where.workspaceId,
      network: "public",
      connectionOnly: true,
      ...connection,
    };
  }
  const rules = entries.map(ruleOf);
  const allows = entries.filter((entry) => entry.kind === "allow");
  const [allow] = allows;
  const own = allows.filter((entry) => entry.host === where.host);
  const ownNetwork = own[0]?.network;
  // The exact rows without the wildcard's allows; blocks all still hold.
  const scoped = entries.filter(
    (entry) => entry.kind === "block" || entry.host === where.host,
  );
  const exact =
    ownNetwork == null || own.length === allows.length
      ? undefined
      : {
          network: ownNetwork,
          ...(scoped.some(narrowed) ? { rules: scoped.map(ruleOf) } : {}),
        };
  if (allow?.network == null) {
    if (!where.publicWebRead || isIP(where.host) !== 0) {
      return { outcome: "unlisted" };
    }
    return {
      outcome: "listed",
      workspaceId: where.workspaceId,
      network: "public",
      allowedBy: ALLOWED_BY_PUBLIC_WEB_READ,
      rules: [
        { kind: "allow", methods: [...READ_ONLY_METHODS], pathPatterns: [] },
        ...rules,
      ],
    };
  }
  return {
    outcome: "listed",
    workspaceId: where.workspaceId,
    network: allow.network,
    ...connection,
    ...(allow.host === where.host ? {} : { allowedBy: allow.host }),
    ...(entries.some(narrowed) ? { rules } : {}),
    ...(exact === undefined ? {} : { exact }),
  };
}

/**
 * Whether the gate opens the address by these settings, them and the
 * credential routes judged together as `createEgressForwardService` does.
 */
export function gateOpens(
  settings: AddressSettings,
  /** As the credential routes answer for the workspace. */
  {
    routed,
    modelEndpoint,
  }: Record<
    "routed" | "modelEndpoint",
    (host: string, port: number) => boolean
  >,
  where: Parameters<typeof findAmong>[1] & { port: number },
): boolean {
  const { host, port } = where;
  const found = findAmong(settings, where);
  return (
    found.outcome === "listed" &&
    (found.enterpriseApi === true ||
      !routed(host, port) ||
      (openedByOwnRow(found) !== undefined && modelEndpoint(host, port)))
  );
}

/**
 * The egress proxy's question about one destination, read and never locked:
 * the attempt behind the egress trace ID must hold its session as an
 * egress refusal's does, and an allow is placed on its workspace or its
 * agent, the agent's own first, with no block placed there. An entry taken
 * away is seen by the next question.
 */
export function createPostgresEgressForwardRead(
  db: Database,
): EgressForwardRead {
  return {
    async find({
      tokenHash,
      host,
      port,
      entryRules,
      apiConnections,
      readsOnly,
    }) {
      const [token] = await db
        .select({
          live: sql<boolean>`${isNull(workerCredentials.revokedAt)} AND ${gt(workerCredentials.expiresAt, DB_NOW)}`,
          owns: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))}`,
          workspaceId: sessions.workspaceId,
          agentId: agentIdOfRelease(sessions.agentReleaseId),
          ofAssistant: releaseOfAssistant(sessions.agentReleaseId),
          stopped: workspaceStoppedOf(sql`${sessions.workspaceId}`),
          publicWebRead: publicWebReadOf(
            sessions.workspaceId,
            agentIdOfRelease(sessions.agentReleaseId),
          ),
          ownerId: sessions.ownerId,
          sessionId: sessions.id,
          attemptId: attempts.id,
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            eq(workerCredentials.purpose, "egress_report"),
          ),
        )
        .limit(1);
      if (!token?.live) return { outcome: "invalid_token" };
      if (!token.owns) return { outcome: "stale" };
      // Its workspace is emergency-stopped: nothing opens, a destination on
      // the proxy's own lists included, as for an attempt fenced out; on
      // record once per attempt.
      if (token.stopped) {
        await recordEgressStopRefusal(db, {
          ownerId: token.ownerId,
          sessionId: token.sessionId,
          attemptId: token.attemptId,
          purpose: "forward",
        });
        return { outcome: "stale" };
      }
      // A session of no workspace has no allowed addresses. The assistant's
      // go nowhere out of the worker, whatever is allowed.
      if (token.ofAssistant) return { outcome: "unlisted", closed: true };
      if (token.workspaceId === null) return { outcome: "unlisted" };
      const agentId = token.agentId;
      const workspaceId = token.workspaceId;
      const onlyReads = async () =>
        agentId !== null &&
        (await attemptReadsOnly(db, {
          sessionId: token.sessionId,
          attemptId: token.attemptId,
          agentId,
        }));
      // Only a proxy that holds methods can keep an address read-only, so an
      // older one is never told public web read's addresses, nor a
      // connection's.
      if (entryRules) {
        const found = await findForEntryRules(db, {
          workspaceId,
          sessionId: token.sessionId,
          agentId,
          host,
          port,
          apiConnections: apiConnections === true,
          publicWebRead: token.publicWebRead,
        });
        if (found.outcome !== "listed" || !(await onlyReads())) return found;
        return readsOnly
          ? { ...found, readsOnly: true }
          : { outcome: "unlisted" };
      }
      // A wildcard row opens every name under it, as its own row would.
      const opening = egressHostsOpening(host);
      const others = alias(egressBundleEntries, "others");
      const otherPlaces = alias(egressBundlePlaces, "other_places");
      // No other entry for the address, placed where this session reads,
      // that is also `which`.
      const noneOther = (which: SQL | undefined) =>
        notExists(
          db
            .select({ one: sql`1` })
            .from(others)
            .innerJoin(otherPlaces, eq(otherPlaces.bundleId, others.bundleId))
            .where(
              and(
                eq(others.workspaceId, workspaceId),
                inArray(others.host, opening),
                eq(others.port, port),
                agentId === null
                  ? isNull(otherPlaces.agentId)
                  : or(
                      isNull(otherPlaces.agentId),
                      eq(otherPlaces.agentId, agentId),
                    ),
                which,
              ),
            ),
        );
      const rows = await db
        // An allow, which the check gives a network.
        .select({
          network: sql<"public" | "private">`${egressBundleEntries.network}`,
          host: egressBundleEntries.host,
        })
        .from(egressBundleEntries)
        .innerJoin(
          egressBundlePlaces,
          eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
        )
        .where(
          and(
            eq(egressBundleEntries.workspaceId, workspaceId),
            inArray(egressBundleEntries.host, opening),
            eq(egressBundleEntries.port, port),
            plainAllow,
            placedFor(agentId),
            // A block wins over every allow; one narrowed to some methods or
            // paths, which this proxy does not read, blocks the whole address.
            noneOther(eq(others.kind, "block")),
            // A proxy that holds no method or path would let an address an
            // entry narrows through whole.
            noneOther(
              or(
                isNotNull(others.methods),
                sql`cardinality(${others.pathPatterns}) > 0`,
              ),
            ),
          ),
        )
        .orderBy(
          sql`${egressBundlePlaces.agentId} NULLS LAST`,
          sql`${egressBundleEntries.host} = ${host} DESC`,
        );
      const [row] = rows;
      const own = rows.find((one) => one.host === host);
      return row === undefined || (await onlyReads())
        ? { outcome: "unlisted" }
        : {
            outcome: "listed",
            workspaceId: token.workspaceId,
            network: row.network,
            ...(row.host === host ? {} : { allowedBy: row.host }),
            ...(row.host === host || own === undefined
              ? {}
              : { exact: { network: own.network } }),
          };
    },

    async identity({ tokenHash }) {
      const [token] = await db
        .select({
          workspaceId: sessions.workspaceId,
          sessionId: attempts.sessionId,
          attemptId: attempts.id,
          agentId: agentIdOfRelease(sessions.agentReleaseId),
          binding: workerCredentials.binding,
          lastTurn: lastHandedTurn(sessions.id, attempts.id),
          sourceDeletedAt: sessions.sourceDeletedAt,
          stopAskedAt: attempts.stopAskedAt,
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.tokenHash, tokenHash),
            eq(workerCredentials.purpose, "egress_report"),
            isNull(workerCredentials.revokedAt),
            gt(workerCredentials.expiresAt, DB_NOW),
          ),
        )
        .limit(1);
      if (!token) return null;
      // The turn a refusal of this attempt would be put on now.
      const [turn] = await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, token.sessionId),
            eq(turns.attemptId, token.attemptId),
            eq(turns.status, "running"),
          ),
        )
        .orderBy(desc(turns.id))
        .limit(1);
      const { lastTurn, sourceDeletedAt, stopAskedAt, ...whose } = token;
      const of = { lastTurn, sourceDeletedAt, stopAskedAt };
      return {
        ...whose,
        turnSequence: turn?.sequence ?? null,
        stopped: egressStopped("forward", of),
      };
    },

    async boundAt({ client }) {
      // The address index holds live rows alone and leaves `expires_at` out,
      // which every heartbeat moves; expiry is read off the rows it finds.
      const found = await db
        .select({
          sessionId: attempts.sessionId,
          attemptId: attempts.id,
          // Not while its workspace is emergency-stopped.
          holds: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))} AND NOT ${workspaceStoppedOf(sql`${sessions.workspaceId}`)}`,
          closed: releaseOfAssistant(sessions.agentReleaseId),
        })
        .from(workerCredentials)
        .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
        .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
        .where(
          and(
            eq(workerCredentials.binding, client),
            eq(workerCredentials.purpose, "egress_report"),
            isNull(workerCredentials.revokedAt),
            gt(workerCredentials.expiresAt, DB_NOW),
          ),
        )
        .orderBy(attempts.id)
        .limit(2);
      return found.map(({ closed, ...attempt }) =>
        closed ? { ...attempt, closed } : attempt,
      );
    },
  };
}
