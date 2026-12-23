import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { ALLOWED_BY_PUBLIC_WEB_READ } from "@werft-ai/contracts";
import type {
  ClaimInput,
  EgressForwardBinding,
  EgressForwardFinding,
  EgressForwardRead,
  EgressForwardRevocation,
} from "@werft-ai/platform";
import {
  apiConnectionHeaderOf,
  egressClientAddressOf,
  egressHostsOpening,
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
import { DB_NOW, type fromDbNow } from "../db-clock.ts";
import { agentApiConnectionFields } from "../extensions/index.ts";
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
import { keepEgressDenial } from "./egress-denials.ts";
import { attemptHoldsConditions } from "./fence.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";

/** Why a token was revoked, as its receipt and the audit line say it. */
export const SOURCE_ADDRESS_CHANGED = "source_address_changed";

/**
 * The binding of an `egress_report` token issued to a worker that binds it
 * itself (`egress_start_bind`): no address and no session id, so no
 * `/forward` question binds it or is held to it.
 */
export const EGRESS_START_BIND_PENDING = "start_bind_pending";

/**
 * The attempt's `egress_report` row, none when the caller issues no token.
 * Its binding is the session's id, which the first `/forward` question
 * replaces with its address; for a worker that binds it itself, the value
 * only that worker's bind replaces.
 */
export function egressReportCredentials(
  input: Pick<ClaimInput, "egress" | "egressStartBind">,
  attemptId: string,
  sessionId: string,
  expiresAt: ReturnType<typeof fromDbNow>,
) {
  const tokenHash = input.egress.reportHash;
  if (tokenHash === undefined) return [];
  return [
    {
      tokenHash,
      attemptId,
      purpose: "egress_report" as const,
      binding:
        input.egressStartBind === true ? EGRESS_START_BIND_PENDING : sessionId,
      expiresAt,
    },
  ];
}

const narrowed = (entry: {
  methods: unknown[] | null;
  pathPatterns: unknown[];
}): boolean => entry.methods !== null || entry.pathPatterns.length > 0;

/** Whether the session's workspace or its agent has public web read on. */
const publicWebReadOf = (workspaceId: Column, agentId: SQL) =>
  sql<boolean>`(EXISTS (SELECT 1 FROM ${workspaces} WHERE ${workspaces.id} = ${workspaceId} AND ${workspaces.settings} -> 'public_web_read' = 'true'::jsonb) OR EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${agentId} AND ${agents.publicWebRead}))`;

/**
 * The address judged for a proxy that holds an entry's methods and paths:
 * a block of the whole address shuts it; with an allow it is listed, and when
 * any entry names methods or paths every entry for it goes along, for the
 * proxy to judge each request by. An API connection a workspace admin
 * registered opens its own address where no entry names it; one an agent's
 * administrator registered opens none. With no allow it is otherwise
 * unlisted, unless public web read is on and the host is a name: then it
 * opens read-only and with no connection's key, its narrowed blocks still
 * holding. Whether the name's addresses are public is the proxy's to judge,
 * as for any public row.
 */
async function findForEntryRules(
  db: Database,
  where: {
    workspaceId: string;
    agentId: string | null;
    host: string;
    port: number;
    apiConnections: boolean;
    publicWebRead: boolean;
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
  const fields =
    where.apiConnections && where.agentId !== null
      ? (
          await agentApiConnectionFields(db, {
            workspaceId: where.workspaceId,
            agentId: where.agentId,
            address: where,
          })
        ).filter((field) => apiConnectionHeaderOf(field) !== null)
      : [];
  const headers = fields.flatMap((field) => apiConnectionHeaderOf(field) ?? []);
  const connection =
    headers.length === 0
      ? {}
      : { connectionHeaders: [...new Set(headers)].sort() };
  if (entries.length === 0 && fields.some((field) => field.opensAddress)) {
    return {
      outcome: "listed",
      workspaceId: where.workspaceId,
      network: "public",
      connectionOnly: true,
      ...connection,
    };
  }
  const ruleOf = (entry: (typeof entries)[number]) => ({
    kind: entry.kind,
    methods: entry.methods,
    pathPatterns: entry.pathPatterns,
  });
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
 * The egress proxy's question about one destination, read and never locked:
 * the attempt behind the `egress_report` token must hold its session as an
 * egress refusal's does, and an allow is placed on its workspace or its
 * agent, the agent's own first, with no block placed there. An entry taken
 * away is seen by the next question.
 */
export function createPostgresEgressForwardRead(
  db: Database,
): EgressForwardRead {
  return {
    async find({ tokenHash, host, port, entryRules, apiConnections }) {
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
      // Only a proxy that holds methods can keep an address read-only, so an
      // older one is never told public web read's addresses, nor a
      // connection's.
      if (entryRules) {
        return findForEntryRules(db, {
          workspaceId,
          agentId,
          host,
          port,
          apiConnections: apiConnections === true,
          publicWebRead: token.publicWebRead,
        });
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
      return row === undefined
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
      return { ...token, turnSequence: turn?.sequence ?? null };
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

/**
 * The `egress_report` token held to the address of the first `/forward` that
 * named it. Issued, its binding is the session's id; the first question
 * writes its address there, so every proxy replica and every API process
 * sees one first address. A token issued to a worker that binds it itself
 * waits for that bind (`start`) instead, and no question stands in for it. Binding locks the token's row alone; a heartbeat
 * locks it last, after the attempt and the session.
 */
export function createPostgresEgressForwardBinding(
  db: Database,
): EgressForwardBinding {
  const byToken = (tokenHash: Uint8Array) =>
    and(
      eq(workerCredentials.tokenHash, tokenHash),
      eq(workerCredentials.purpose, "egress_report"),
    );
  return {
    async bind({ tokenHash, client }) {
      const live = and(
        isNull(workerCredentials.revokedAt),
        gt(workerCredentials.expiresAt, DB_NOW),
      );
      const bound = await db
        .update(workerCredentials)
        .set({ binding: client })
        .where(
          and(
            byToken(tokenHash),
            live,
            sql`${workerCredentials.binding} = (SELECT ${attempts.sessionId}::text FROM ${attempts} WHERE ${attempts.id} = ${workerCredentials.attemptId})`,
          ),
        )
        .returning({ binding: workerCredentials.binding });
      if (bound.length > 0) return { outcome: "held" };
      // Bound already, by this question's address or another's: a question
      // that waited on one bound at the same moment reads that one here.
      const [token] = await db
        .select({
          binding: workerCredentials.binding,
          live: sql<boolean>`${live}`,
        })
        .from(workerCredentials)
        .where(byToken(tokenHash))
        .limit(1);
      if (token?.live && token.binding === EGRESS_START_BIND_PENDING) {
        return { outcome: "unbound" };
      }
      // A binding that is no address is the session's id still: not bound.
      const first =
        token?.live && token.binding !== null
          ? egressClientAddressOf(token.binding)
          : null;
      if (first === null) return { outcome: "gone" };
      return first === client
        ? { outcome: "held" }
        : { outcome: "moved", first };
    },

    async start({ tokenHash, client }) {
      const token = and(
        eq(workerCredentials.tokenHash, tokenHash),
        eq(workerCredentials.purpose, "egress_report"),
      );
      const live = and(
        isNull(workerCredentials.revokedAt),
        gt(workerCredentials.expiresAt, DB_NOW),
      );
      const bound = await db
        .update(workerCredentials)
        .set({ binding: client, startBoundAt: DB_NOW })
        .where(
          and(
            token,
            live,
            eq(workerCredentials.binding, EGRESS_START_BIND_PENDING),
          ),
        )
        .returning({ binding: workerCredentials.binding });
      if (bound.length > 0) return { outcome: "held" };
      // A bind sent again, after an answer that never reached the worker,
      // finds its own address.
      // Still waiting, or the session's id of a token the first question
      // binds: no address, so nothing this bind may take.
      const [found] = await db
        .select({
          binding: workerCredentials.binding,
          live: sql<boolean>`${live}`,
        })
        .from(workerCredentials)
        .where(token)
        .limit(1);
      const first =
        found?.live && found.binding !== null
          ? egressClientAddressOf(found.binding)
          : null;
      if (first === null) return { outcome: "gone" };
      return first === client
        ? { outcome: "held" }
        : { outcome: "moved", first };
    },

    revoke({ tokenHash, first, entrance }) {
      return db.transaction(async (tx): Promise<EgressForwardRevocation> => {
        const [attempt] = await tx
          .select({
            attemptId: workerCredentials.attemptId,
            sessionId: attempts.sessionId,
            ownerId: sessions.ownerId,
          })
          .from(workerCredentials)
          .innerJoin(attempts, eq(attempts.id, workerCredentials.attemptId))
          .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
          .where(byToken(tokenHash))
          .limit(1);
        if (!attempt) return { revoked: false };
        // The rows the receipt and the refusal point at, before the token's:
        // a path that locks the session and then the credentials (a lease
        // reconcile, an execution revocation) never waits on this one.
        await tx
          .select({ id: attempts.id })
          .from(attempts)
          .where(eq(attempts.id, attempt.attemptId))
          .for("key share");
        await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, attempt.sessionId))
          .for("key share");
        const [revoked] = await tx
          .update(workerCredentials)
          .set({ revokedAt: DB_NOW })
          .where(
            and(
              byToken(tokenHash),
              isNull(workerCredentials.revokedAt),
              eq(workerCredentials.binding, first),
            ),
          )
          .returning({ attemptId: workerCredentials.attemptId });
        if (!revoked) return { revoked: false };
        const [turn] = await tx
          .select({ id: turns.id, sequence: turns.sequence })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, attempt.sessionId),
              eq(turns.attemptId, revoked.attemptId),
              eq(turns.status, "running"),
            ),
          )
          .orderBy(desc(turns.id))
          .limit(1);
        // The one refusal the session's list gets: the token reports none
        // after this, as no dead token does. A bind asked about no
        // destination, so it puts none there.
        if (entrance.via === "forward") {
          await keepEgressDenial(tx, {
            sessionId: attempt.sessionId,
            attemptId: revoked.attemptId,
            turnId: turn?.id ?? null,
            host: entrance.host,
            port: entrance.port,
          });
        }
        // The session owner's list, where revoke_execution's goes too; the
        // addresses stay in the operator's audit line.
        await insertSystemReceipt(tx, {
          id: randomUUID(),
          requestId: null,
          ownerId: attempt.ownerId,
          operation: "revoke_egress_token",
          targetRef: {
            session_id: attempt.sessionId,
            turn_id: turn === undefined ? null : String(turn.sequence),
            request_id: null,
          },
          status: "succeeded",
          result: {
            attempt_id: revoked.attemptId,
            reason: SOURCE_ADDRESS_CHANGED,
            ...entrance,
          },
        });
        return {
          revoked: true,
          attemptId: revoked.attemptId,
          sessionId: attempt.sessionId,
        };
      });
    },
  };
}
