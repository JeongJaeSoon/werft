import { isIP } from "node:net";
import { ALLOWED_BY_PUBLIC_WEB_READ } from "@werft-ai/contracts";
import type {
  EgressForwardFinding,
  EgressForwardRead,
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
import { agentIdOfRelease } from "../agents/index.ts";
import { DB_NOW } from "../db-clock.ts";
import { agentApiConnectionFields } from "../extensions/index.ts";
import {
  agentGitHubApi,
  attemptReadsOnly,
  sessionGitHubApi,
} from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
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
const publicWebReadOf = (workspaceId: Column, agentId: SQL) =>
  sql<boolean>`(EXISTS (SELECT 1 FROM ${workspaces} WHERE ${workspaces.id} = ${workspaceId} AND ${workspaces.settings} -> 'public_web_read' = 'true'::jsonb) OR EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agentId} AND ${agents.publicWebRead}))`;

/** `publicWebReadOf` where no session asks; the workspace's alone for no agent. */
export async function publicWebReadFor(
  db: Database,
  { workspaceId, agentId }: { workspaceId: string; agentId: string | null },
): Promise<boolean> {
  const [found] = await db
    .select({ on: publicWebReadOf(workspaces.id, sql`${agentId}::uuid`) })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return found?.on === true;
}

/**
 * The address judged for a proxy that holds an entry's methods and paths:
 * a block of the whole address shuts it; with an allow it is listed, and when
 * any entry names methods or paths every entry for it goes along, for the
 * proxy to judge each request by. An API connection a workspace admin
 * registered opens its own address where no entry names it; one an agent's
 * administrator registered opens none. A GitHub API is opened the same way to
 * a session that goes there in the App's name. With no allow it is otherwise
 * unlisted, unless public web read is on and the host is a name: then it
 * opens read-only and with no connection's key, its narrowed blocks still
 * holding. Whether the name's addresses are public is the proxy's to judge,
 * as for any public row.
 */
async function findForEntryRules(
  db: Database,
  where: {
    workspaceId: string;
    /** Null where no session asks: a session the agent starts now is judged. */
    sessionId: string | null;
    agentId: string | null;
    host: string;
    port: number;
    apiConnections: boolean;
    publicWebRead: boolean;
    /** A connection taken for deleted. */
    without?: string | undefined;
  },
): Promise<EgressForwardFinding> {
  const found = await db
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
    // The agent's own first, so its allow's network is the one told, and
    // the exact host's before a wildcard's.
    .orderBy(
      sql`${egressBundlePlaces.agentId} NULLS LAST`,
      sql`${egressBundleEntries.host} = ${where.host} DESC`,
      egressBundleEntries.id,
    );
  // A bundle placed on the workspace and on the agent names its entry twice.
  const entries = [
    ...new Map(found.map((entry) => [entry.id, entry])).values(),
  ];
  if (entries.some((entry) => entry.kind === "block" && !narrowed(entry))) {
    return { outcome: "unlisted", blocked: true };
  }
  const ruleOf = (entry: (typeof entries)[number]) => ({
    kind: entry.kind,
    methods: entry.methods,
    pathPatterns: entry.pathPatterns,
  });
  const github =
    !where.apiConnections || where.agentId === null
      ? null
      : where.sessionId === null
        ? await agentGitHubApi(db, where.agentId, where)
        : await sessionGitHubApi(db, where.sessionId, where);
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
  const fields =
    where.apiConnections && where.agentId !== null
      ? (
          await agentApiConnectionFields(db, {
            workspaceId: where.workspaceId,
            agentId: where.agentId,
            address: where,
            without: where.without,
          })
        ).filter((field) => apiConnectionHeaderOf(field) !== null)
      : [];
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
 * Whether the gate opens the address, `findForEntryRules` and the credential
 * routes judged together as `createEgressForwardService` does.
 */
export async function gateOpens(
  db: Database,
  /** As the credential routes answer for the workspace. */
  {
    routed,
    modelEndpoint,
  }: Record<
    "routed" | "modelEndpoint",
    (host: string, port: number) => boolean
  >,
  where: Parameters<typeof findForEntryRules>[1],
): Promise<boolean> {
  const { host, port } = where;
  const found = await findForEntryRules(db, where);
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
      // A session of no workspace has no allowed addresses.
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
      const { lastTurn, sourceDeletedAt, ...whose } = token;
      return {
        ...whose,
        turnSequence: turn?.sequence ?? null,
        stopped: egressStopped("forward", { lastTurn, sourceDeletedAt }),
      };
    },

    async boundAt({ client }) {
      // The address index holds live rows alone and leaves `expires_at` out,
      // which every heartbeat moves; expiry is read off the rows it finds.
      return db
        .select({
          sessionId: attempts.sessionId,
          attemptId: attempts.id,
          // Not while its workspace is emergency-stopped.
          holds: sql<boolean>`${and(...attemptHoldsConditions("egressDenial", DB_NOW))} AND NOT ${workspaceStoppedOf(sql`${sessions.workspaceId}`)}`,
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
    },
  };
}
