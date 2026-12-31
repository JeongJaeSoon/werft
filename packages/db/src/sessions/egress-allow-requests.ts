import { randomUUID } from "node:crypto";
import type {
  EgressAllowRequest,
  EgressAllowRequestScope,
  EgressAllowRequestState,
} from "@werft-ai/contracts";
import type {
  EgressAllowRequestStore,
  Principal,
  SessionViewer,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  actorMayManage,
  lockManager,
  lockPeople,
  presentTeamSince,
  userDisplayName,
  userKindNow,
} from "../access-control/index.ts";
import { unarchivedAgents } from "../agents/index.ts";
import {
  decodeCreatedAtCursor,
  encodeCreatedAtCursor,
  rethrowCursorCastError,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  egressAllowRequestAgents,
  egressAllowRequestCoAskers,
  egressAllowRequests,
  egressBundleEntries,
  egressBundlePlaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { placedFor, plainAllow } from "./egress-bundle-match.ts";
import {
  REFUSED_TURNS,
  refusalRows,
  refusalsOfAddress,
} from "./egress-denials.ts";
import { addEgressDestination, egressBlocked } from "./egress-destinations.ts";
import {
  type AskedIn,
  addressAskersNow,
  refusedTurnAskedBy,
} from "./egress-turn-refusals.ts";
import { viewedTurns } from "./egress-viewed-turns.ts";
import { lockInstallationConfig } from "./installation-config-lock.ts";

// Requests to allow a host:port the workspace's agents were refused. One open
// request per address (a partial unique index), each agent's ask a row of its
// own with the refusals copied as recorded when it asked. Every change writes
// its receipt in the same transaction.

type RequestRow = {
  id: string;
  host: string;
  port: number | string;
  state: EgressAllowRequestState;
  created_at: Date | string;
  cursor_at: string;
  decided_by_user_id: string | null;
  decided_by_name: string | null;
  decided_at: Date | string | null;
  scope: EgressAllowRequestScope | null;
  reason: string | null;
  returned_id: string | null;
  returned_reason: string | null;
  returned_at: Date | string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();
/** Its date in the zone: in UTC, as every line of an address is dated. */
const dateOf = (value: Date, timeZone = "UTC") =>
  value.toLocaleDateString("sv-SE", { timeZone });

const datesOf = (
  first: Date | undefined,
  last: Date | undefined,
  timeZone: string | undefined,
) => ({
  ...(first && { first_denied_on: dateOf(first, timeZone) }),
  ...(last && { last_denied_on: dateOf(last, timeZone) }),
});

/** A refusal inside a transaction: whatever it wrote is rolled back. */
class Refused extends Error {
  constructor(
    readonly outcome:
      | "actor_inactive"
      | "agent_not_found"
      | "packages_redirect_host",
  ) {
    super(outcome);
  }
}

/** An agent, and from when its asks are read. */
type Asker = { agentId: string; since: SQL };
const askerOf = (agentId: string, presentTeamOnly = false): Asker => ({
  agentId,
  since: presentTeamOnly
    ? presentTeamSince(sql`${agentId}::uuid`)
    : sql`'-infinity'`,
});
const askedBy = (requestId: SQL, { agentId, since }: Asker) =>
  sql`EXISTS (SELECT 1 FROM ${egressAllowRequestAgents} ra WHERE ra.request_id = ${requestId} AND ra.agent_id = ${agentId}::uuid AND ra.created_at >= ${since})`;

/**
 * The requests `where` picks, the latest asked first, each with the agents'
 * asks and the latest earlier request for the same address that was
 * returned. With `asker`, only that agent's ask, and only a returned
 * request that agent asked: another agent's reason is not its managers' to read.
 * An ask's turns are counted now, of the refusals it was asked on that are
 * still kept, in the sessions `viewer` may view. What an ask copied of before
 * the asker's `since` is left out: its first date and methods are then those
 * of the refusals from then on that are still kept, if any.
 */
async function readRequests(
  db: Database,
  input: {
    workspaceId: string;
    viewer: SessionViewer;
    where: SQL;
    asker?: Asker;
    limit: number;
    timeZone?: string | undefined;
  },
): Promise<{ items: EgressAllowRequest[]; rows: RequestRow[] }> {
  const { asker } = input;
  const since = asker?.since ?? sql`'-infinity'`;
  const askedByAgent =
    asker === undefined ? sql`` : sql`AND ${askedBy(sql`p.id`, asker)}`;
  const rows = rowsOf<RequestRow>(
    await db
      .execute(
        sql`
        SELECT r.id, r.host, r.port, r.state, r.created_at,
          r.created_at::text AS cursor_at,
          r.decided_by_user_id,
          ${userDisplayName(sql`r.decided_by_user_id`)} AS decided_by_name,
          r.decided_at, r.scope, r.reason,
          lr.id AS returned_id, lr.reason AS returned_reason,
          lr.decided_at AS returned_at
        FROM ${egressAllowRequests} r
        LEFT JOIN LATERAL (
          SELECT p.id, p.reason, p.decided_at FROM ${egressAllowRequests} p
          WHERE p.workspace_id = r.workspace_id AND p.host = r.host
            AND p.port = r.port AND p.state = 'returned' AND p.id <> r.id
            AND p.created_at <= r.created_at ${askedByAgent}
          ORDER BY p.decided_at DESC, p.id DESC
          LIMIT 1
        ) lr ON true
        WHERE r.workspace_id = ${input.workspaceId}::uuid AND ${input.where}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ${input.limit}`,
      )
      .catch(rethrowCursorCastError),
  );
  if (rows.length === 0) return { items: [], rows };
  const asks = await db
    .select({
      requestId: egressAllowRequestAgents.requestId,
      agentId: egressAllowRequestAgents.agentId,
      requestedByUserId: egressAllowRequestAgents.requestedByUserId,
      requestedByName: userDisplayName(
        sql`${egressAllowRequestAgents.requestedByUserId}`,
      ),
      note: egressAllowRequestAgents.note,
      firstDeniedAt: egressAllowRequestAgents.firstDeniedAt,
      lastDeniedAt: egressAllowRequestAgents.lastDeniedAt,
      deniedMethods: egressAllowRequestAgents.deniedMethods,
      createdAt: egressAllowRequestAgents.createdAt,
      askedAt: sql<string>`${egressAllowRequestAgents.createdAt}::text`,
      firstIsOwn: sql<boolean>`${egressAllowRequestAgents.firstDeniedAt} >= ${since}`,
      lastIsOwn: sql<boolean>`${egressAllowRequestAgents.lastDeniedAt} >= ${since}`,
    })
    .from(egressAllowRequestAgents)
    .where(
      and(
        inArray(
          egressAllowRequestAgents.requestId,
          rows.map((row) => row.id),
        ),
        asker === undefined
          ? undefined
          : eq(egressAllowRequestAgents.agentId, asker.agentId),
      ),
    )
    .orderBy(
      asc(egressAllowRequestAgents.createdAt),
      asc(egressAllowRequestAgents.agentId),
    );
  const addresses = new Map(
    rows.map(({ id, host, port }) => [id, { host, port: Number(port) }]),
  );
  const turnsOf = await viewedTurns(
    db,
    input.viewer,
    asks.flatMap((ask) => {
      const address = addresses.get(ask.requestId);
      return address === undefined
        ? []
        : {
            agent_id: ask.agentId,
            ...address,
            first_at: ask.firstDeniedAt.toISOString(),
            asked_at: ask.askedAt,
          };
    }),
    sql`
      SELECT line.n, r.session_id, ${REFUSED_TURNS} AS turns
      FROM line JOIN (${refusalRows({ workspaceId: input.workspaceId, agentId: asker?.agentId })}) r
        ON r.host = line.host AND r.port = line.port
        AND r.agent_id = line.agent_id
        AND r.last_at >= line.first_at AND r.first_at <= line.asked_at
        AND r.last_at >= ${since}
      GROUP BY line.n, r.session_id`,
  );
  const turnsOfAsk = new Map(asks.map((ask, n) => [ask, turnsOf[n]]));
  const refusalsOf = new Map<
    (typeof asks)[number],
    { first: Date | undefined; methods: string[] | null }
  >();
  for (const ask of asks) {
    const address = addresses.get(ask.requestId);
    const kept =
      ask.firstIsOwn || address === undefined
        ? null
        : await refusalsOfAddress(db, {
            workspaceId: input.workspaceId,
            agentId: ask.agentId,
            presentTeamOnly: true,
            address,
            until: ask.askedAt,
          });
    refusalsOf.set(
      ask,
      ask.firstIsOwn
        ? { first: ask.firstDeniedAt, methods: ask.deniedMethods }
        : { first: kept?.firstAt, methods: kept?.methods ?? null },
    );
  }
  const items = rows.map(
    (row): EgressAllowRequest => ({
      id: row.id,
      host: row.host,
      port: Number(row.port),
      state: row.state,
      agents: asks
        .filter((ask) => ask.requestId === row.id)
        .map((ask) => ({
          agent_id: ask.agentId,
          requested_by:
            ask.requestedByUserId === null || ask.requestedByName === null
              ? null
              : {
                  user_id: ask.requestedByUserId,
                  display_name: ask.requestedByName,
                },
          note: ask.note,
          ...datesOf(
            refusalsOf.get(ask)?.first,
            ask.lastIsOwn ? ask.lastDeniedAt : undefined,
            input.timeZone,
          ),
          ...(turnsOfAsk.get(ask) === undefined
            ? {}
            : { recorded_denied_turns: turnsOfAsk.get(ask) }),
          ...(refusalsOf.get(ask)?.methods?.length
            ? { denied_methods: refusalsOf.get(ask)?.methods ?? [] }
            : {}),
          requested_at: ask.createdAt.toISOString(),
        })),
      created_at: iso(row.created_at),
      decided_by:
        row.decided_by_user_id === null || row.decided_by_name === null
          ? null
          : {
              user_id: row.decided_by_user_id,
              display_name: row.decided_by_name,
            },
      decided_at: row.decided_at === null ? null : iso(row.decided_at),
      scope: row.scope,
      reason: row.reason,
      last_returned:
        row.returned_id === null || row.returned_at === null
          ? null
          : {
              id: row.returned_id,
              reason: row.returned_reason,
              decided_at: iso(row.returned_at),
            },
    }),
  );
  return { items, rows };
}

async function oneRequest(
  db: Database,
  workspaceId: string,
  id: string,
  viewer: SessionViewer,
  asker?: Asker,
): Promise<EgressAllowRequest> {
  const { items } = await readRequests(db, {
    workspaceId,
    viewer,
    where: sql`r.id = ${id}::uuid`,
    ...(asker === undefined ? {} : { asker }),
    limit: 1,
  });
  const [request] = items;
  if (request === undefined) throw new Error("the request is not readable");
  return request;
}

const agentIdsOf = async (db: Database, requestIds: string[]) =>
  requestIds.length === 0
    ? []
    : db
        .select({
          requestId: egressAllowRequestAgents.requestId,
          agentId: egressAllowRequestAgents.agentId,
        })
        .from(egressAllowRequestAgents)
        .where(inArray(egressAllowRequestAgents.requestId, requestIds))
        .orderBy(
          asc(egressAllowRequestAgents.createdAt),
          asc(egressAllowRequestAgents.agentId),
        );

async function writeDecision(
  tx: Database,
  principal: Principal,
  workspaceId: string,
  result: {
    request_id: string;
    host: string;
    port: number;
    agent_ids: string[];
  } & (
    | {
        decision: "allow";
        scope: EgressAllowRequestScope;
        /** Null: every method. */
        methods: string[] | null;
        destination_ids: string[];
      }
    | { decision: "return"; reason: string; all_open?: true }
  ),
): Promise<void> {
  await writeSucceededReceipt(tx, principal, {
    operation: "decide_egress_request",
    resource: { kind: "workspace", id: workspaceId },
    workspaceId,
    result,
  });
}

/** The open request for the address, locked; null once none is open. */
const lockedOpen = async (
  tx: Database,
  workspaceId: string,
  host: string,
  port: number,
) =>
  (
    await tx
      .select({ id: egressAllowRequests.id })
      .from(egressAllowRequests)
      .where(
        and(
          eq(egressAllowRequests.workspaceId, workspaceId),
          eq(egressAllowRequests.host, host),
          eq(egressAllowRequests.port, port),
          eq(egressAllowRequests.state, "open"),
        ),
      )
      .for("update")
  )[0] ?? null;

const openAsksOf = (db: Database, agentId: string, which?: SQL) =>
  db
    .select({
      id: egressAllowRequests.id,
      host: egressAllowRequests.host,
      port: egressAllowRequests.port,
      askedAt: egressAllowRequestAgents.createdAt,
    })
    .from(egressAllowRequests)
    .innerJoin(
      egressAllowRequestAgents,
      eq(egressAllowRequestAgents.requestId, egressAllowRequests.id),
    )
    .where(
      and(
        eq(egressAllowRequestAgents.agentId, agentId),
        eq(egressAllowRequests.state, "open"),
        which,
      ),
    )
    .$dynamic();

/** How many open requests a change of the agent's managing team cancels. */
export const countAddressRequests = async (db: Database, agentId: string) =>
  (await openAsksOf(db, agentId)).length;

export type CancelledAddressRequest = {
  id: string;
  host: string;
  port: number;
  /** Everyone who asked for it for the agent, the first first. */
  askedBy: string[];
};

/** Everyone who asked, by the agent they asked for, on these requests. */
export const askersOf = async (db: Database, requestIds: readonly string[]) =>
  requestIds.length === 0
    ? []
    : rowsOf<{ request_id: string; agent_id: string; user_id: string }>(
        await db.execute(sql`
          SELECT request_id, agent_id, user_id FROM (
            SELECT request_id, agent_id, requested_by_user_id AS user_id,
              created_at, 0 AS nth
            FROM ${egressAllowRequestAgents}
            UNION ALL
            SELECT request_id, agent_id, user_id, created_at, 1
            FROM ${egressAllowRequestCoAskers}
          ) asked
          WHERE user_id IS NOT NULL
            AND request_id = ANY(${sql.param(requestIds)}::uuid[])
          ORDER BY nth, created_at, user_id`),
      );

/**
 * Cancels what the agent asked for (`which` narrows it), as its managing team
 * changes; the caller holds the agent's row, so none is asked meanwhile. A
 * request other agents asked too stays open for them: this agent's ask goes to
 * a cancelled one of its own. One allowed or returned before this gets its
 * lock stands. `userId` is who changed the team, null when not known.
 */
export async function cancelAddressRequests(
  tx: Database,
  by: { workspaceId: string; agentId: string; userId: string | null },
  which?: SQL,
): Promise<CancelledAddressRequest[]> {
  const asks = await openAsksOf(tx, by.agentId, which)
    .orderBy(asc(egressAllowRequests.id))
    .for("update", { of: egressAllowRequests });
  const ids = asks.map((ask) => ask.id);
  const askers = await agentIdsOf(tx, ids);
  const people = await askersOf(tx, ids);
  const cancelled = {
    state: "cancelled" as const,
    decidedByUserId: by.userId,
    decidedAt: DB_NOW,
  };
  const closed: CancelledAddressRequest[] = [];
  for (const { askedAt, ...ask } of asks) {
    const shared = askers.some(
      ({ requestId, agentId }) =>
        requestId === ask.id && agentId !== by.agentId,
    );
    const id = shared ? randomUUID() : ask.id;
    if (shared) {
      await tx.insert(egressAllowRequests).values({
        id,
        workspaceId: by.workspaceId,
        host: ask.host,
        port: ask.port,
        createdAt: askedAt,
        ...cancelled,
      });
      await tx
        .update(egressAllowRequestAgents)
        .set({ requestId: id })
        .where(
          and(
            eq(egressAllowRequestAgents.requestId, ask.id),
            eq(egressAllowRequestAgents.agentId, by.agentId),
          ),
        );
    } else {
      await tx
        .update(egressAllowRequests)
        .set(cancelled)
        .where(eq(egressAllowRequests.id, id));
    }
    closed.push({
      ...ask,
      id,
      askedBy: people
        .filter(
          (one) => one.request_id === ask.id && one.agent_id === by.agentId,
        )
        .map((one) => one.user_id),
    });
  }
  return closed;
}

type AgentAddress = {
  workspaceId: string;
  agentId: string;
  host: string;
  port: number;
};

/** Why nobody has to ask for the address: a block shuts it, or it is allowed. */
async function settledAddress(
  db: Database,
  { workspaceId, agentId, host, port }: AgentAddress,
): Promise<"address_blocked" | "already_allowed" | null> {
  if (await egressBlocked(db, workspaceId, agentId, host, port)) {
    return "address_blocked";
  }
  const [allowed] = await db
    .select({ id: egressBundleEntries.id })
    .from(egressBundleEntries)
    .innerJoin(
      egressBundlePlaces,
      eq(egressBundlePlaces.bundleId, egressBundleEntries.bundleId),
    )
    .where(
      and(
        eq(egressBundleEntries.workspaceId, workspaceId),
        eq(egressBundleEntries.host, host),
        eq(egressBundleEntries.port, port),
        plainAllow,
        placedFor(agentId),
      ),
    )
    .limit(1);
  return allowed === undefined ? null : "already_allowed";
}

/**
 * Cancels what the person asked for, whichever agents it was for. An ask made
 * after them by someone it may still stand as (`addressAskersNow`) stays open
 * as the first such person's, without the note.
 */
export async function cancelAddressRequestsOfPerson(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): Promise<void> {
  const theirs = eq(egressAllowRequestAgents.requestedByUserId, userId);
  const asked = await tx
    .selectDistinct({ agentId: egressAllowRequestAgents.agentId })
    .from(egressAllowRequestAgents)
    .where(and(eq(egressAllowRequestAgents.workspaceId, workspaceId), theirs))
    .orderBy(egressAllowRequestAgents.agentId);
  await tx
    .delete(egressAllowRequestCoAskers)
    .where(
      and(
        eq(egressAllowRequestCoAskers.workspaceId, workspaceId),
        eq(egressAllowRequestCoAskers.userId, userId),
      ),
    );
  for (const { agentId } of asked) {
    // Locked first, as whoever joins an ask holds its request.
    const asks = await openAsksOf(tx, agentId, theirs)
      .orderBy(asc(egressAllowRequests.id))
      .for("update", { of: egressAllowRequests });
    for (const { id, host, port } of asks) {
      const ofAsk = and(
        eq(egressAllowRequestCoAskers.requestId, id),
        eq(egressAllowRequestCoAskers.agentId, agentId),
      );
      const after = await tx
        .select({ userId: egressAllowRequestCoAskers.userId })
        .from(egressAllowRequestCoAskers)
        .where(ofAsk)
        .orderBy(
          asc(egressAllowRequestCoAskers.createdAt),
          asc(egressAllowRequestCoAskers.userId),
        );
      const standing = await addressAskersNow(
        tx,
        { workspaceId, agentId, address: { host, port } },
        after.map((one) => one.userId),
      );
      const next = after.find((one) => standing.has(one.userId));
      if (next === undefined) continue;
      await tx
        .delete(egressAllowRequestCoAskers)
        .where(and(ofAsk, eq(egressAllowRequestCoAskers.userId, next.userId)));
      await tx
        .update(egressAllowRequestAgents)
        .set({ requestedByUserId: next.userId, note: null })
        .where(
          and(
            eq(egressAllowRequestAgents.requestId, id),
            eq(egressAllowRequestAgents.agentId, agentId),
          ),
        );
    }
    await cancelAddressRequests(
      tx,
      { workspaceId, agentId, userId: null },
      theirs,
    );
  }
}

/** What an owner answered at once, to one agent's asks each. */
export type DecidedAddressRequests = {
  workspaceId: string;
  /** The owner's user id. */
  decidedBy: string;
  /** Why it was returned; null when it was allowed. */
  reason: string | null;
  asks: {
    requestId: string;
    agentId: string;
    host: string;
    port: number;
    /** Everyone it may be told to (`addressAskersNow`), but whoever decided. */
    askedBy: { userId: string; askedIn: AskedIn | null }[];
  }[];
};

/** `tell`, in the decision's transaction, tells whoever asked. */
export function createEgressAllowRequestStoreWith(
  db: Database,
  tell: (tx: Database, decided: DecidedAddressRequests) => Promise<void>,
): EgressAllowRequestStore {
  const tellAnswer = async (
    tx: Database,
    decided: Omit<DecidedAddressRequests, "asks">,
    requests: readonly { id: string; host: string; port: number }[],
    toAgent: (agentId: string) => boolean = () => true,
  ) => {
    const people = await askersOf(
      tx,
      requests.map(({ id }) => id),
    );
    const asks: DecidedAddressRequests["asks"] = [];
    for (const { id, host, port } of requests) {
      const ofRequest = people.filter(
        (one) => one.request_id === id && toAgent(one.agent_id),
      );
      for (const agentId of new Set(ofRequest.map((one) => one.agent_id))) {
        const now = await addressAskersNow(
          tx,
          {
            workspaceId: decided.workspaceId,
            agentId,
            address: { host, port },
          },
          ofRequest
            .filter((one) => one.agent_id === agentId)
            .map((one) => one.user_id)
            .filter((userId) => userId !== decided.decidedBy),
        );
        const askedBy = [...now].map(([userId, askedIn]) => ({
          userId,
          askedIn,
        }));
        asks.push({ requestId: id, agentId, host, port, askedBy });
      }
    }
    await tell(tx, { ...decided, asks });
  };
  return {
    refusedTurnAskedBy: (input) => refusedTurnAskedBy(db, input),

    create(input) {
      const ws = input.workspaceId.toLowerCase();
      const agentId = input.agentId.toLowerCase();
      const asker = askerOf(agentId, input.presentTeamOnly);
      return db.transaction(async (tx) => {
        // Held with the agent's row, which a change of its managing team
        // holds too: that change cancels this ask, or this is refused.
        const people = await lockPeople(tx, ws, [input.actorUserId]);
        const actor = {
          workspaceId: ws,
          userId: input.actorUserId,
          principal: input.principal,
        };
        const address = { host: input.host, port: input.port };
        const kind = await userKindNow(tx, ws, input.actorUserId);
        const mayAsk =
          (kind !== "guest" &&
            kind !== "external" &&
            (await actorMayManage(tx, actor, people, agentId)) === "yes") ||
          (await refusedTurnAskedBy(tx, {
            workspaceId: ws,
            agentId,
            userId: input.actorUserId,
            viewer: input.viewer,
            address,
          })) !== null;
        if (
          !mayAsk ||
          !(await unarchivedAgents(tx, ws, [agentId])).has(agentId)
        ) {
          return { outcome: "agent_not_found" as const };
        }
        const settled = await settledAddress(tx, {
          workspaceId: ws,
          agentId,
          ...address,
        });
        if (settled !== null) return { outcome: settled };
        // The agent's own refusals of this host:port, as the refused
        // destinations list folds them.
        const refused = await refusalsOfAddress(tx, {
          workspaceId: ws,
          agentId,
          presentTeamOnly: input.presentTeamOnly,
          address,
        });
        if (refused === null) return { outcome: "not_denied" as const };
        // An ask from before the present team came is not its own. It is
        // cancelled here, should the change of team not have done so.
        const [stale] = await cancelAddressRequests(
          tx,
          { workspaceId: ws, agentId, userId: null },
          and(
            eq(egressAllowRequests.host, input.host),
            eq(egressAllowRequests.port, input.port),
            sql`${egressAllowRequestAgents.createdAt} < ${presentTeamSince(sql`${agentId}::uuid`)}`,
          ),
        );
        // A request opened by another transaction is waited on and joined;
        // one closed under us leaves room for a new one.
        let open: { id: string } | null = null;
        let created = false;
        for (let tries = 0; open === null && tries < 3; tries += 1) {
          const inserted = await tx
            .insert(egressAllowRequests)
            .values({
              id: randomUUID(),
              workspaceId: ws,
              host: input.host,
              port: input.port,
              state: "open",
            })
            .onConflictDoNothing()
            .returning({ id: egressAllowRequests.id });
          created = inserted.length > 0;
          open = await lockedOpen(tx, ws, input.host, input.port);
        }
        if (open === null) throw new Error("the open request is not readable");
        const asked = await tx
          .insert(egressAllowRequestAgents)
          .values({
            requestId: open.id,
            workspaceId: ws,
            agentId,
            requestedByUserId: input.actorUserId,
            note: input.note,
            firstDeniedAt: refused.firstAt,
            lastDeniedAt: refused.lastAt,
            recordedDeniedTurns: refused.turns,
            deniedMethods: refused.methods.length ? refused.methods : null,
            // Not the transaction's start: it may have waited for a change
            // of the agent's managing team, and is asked after it.
            createdAt: DB_NOW,
          })
          .onConflictDoNothing()
          .returning({ agentId: egressAllowRequestAgents.agentId });
        if (asked.length === 0) {
          const [first] = await tx
            .select({ userId: egressAllowRequestAgents.requestedByUserId })
            .from(egressAllowRequestAgents)
            .where(
              and(
                eq(egressAllowRequestAgents.requestId, open.id),
                eq(egressAllowRequestAgents.agentId, agentId),
              ),
            );
          if (first?.userId !== input.actorUserId) {
            await tx
              .insert(egressAllowRequestCoAskers)
              .values({
                requestId: open.id,
                workspaceId: ws,
                agentId,
                userId: input.actorUserId,
                createdAt: DB_NOW,
              })
              .onConflictDoNothing();
          }
          return {
            outcome: "already_requested" as const,
            request: await oneRequest(tx, ws, open.id, input.viewer, asker),
          };
        }
        await writeSucceededReceipt(tx, input.principal, {
          operation: "request_egress_destination",
          resource: { kind: "workspace", id: ws },
          workspaceId: ws,
          result: {
            request_id: open.id,
            host: input.host,
            port: input.port,
            agent_id: agentId,
            joined: !created,
            first_denied_on: dateOf(refused.firstAt),
            last_denied_on: dateOf(refused.lastAt),
            ...(stale && { cancelled_request_id: stale.id }),
          },
        });
        return {
          outcome: created ? ("created" as const) : ("joined" as const),
          request: await oneRequest(tx, ws, open.id, input.viewer, asker),
        };
      });
    },

    async list(input) {
      const ws = input.workspaceId.toLowerCase();
      const agentId = input.agentId?.toLowerCase();
      if (
        agentId !== undefined &&
        !(await unarchivedAgents(db, ws, [agentId])).has(agentId)
      ) {
        return null;
      }
      const asker =
        agentId === undefined
          ? undefined
          : askerOf(agentId, input.presentTeamOnly);
      const cursor = input.cursor ? decodeCreatedAtCursor(input.cursor) : null;
      const where = sql.join(
        [
          sql`true`,
          input.state === "open" ? sql`r.state = 'open'` : undefined,
          input.state === "closed" ? sql`r.state <> 'open'` : undefined,
          asker === undefined ? undefined : askedBy(sql`r.id`, asker),
          cursor === null
            ? undefined
            : sql`(r.created_at, r.id) < (${cursor.created_at}::timestamptz, ${cursor.id}::uuid)`,
        ].filter((part): part is SQL => part !== undefined),
        sql` AND `,
      );
      const { items, rows } = await readRequests(db, {
        workspaceId: ws,
        viewer: input.viewer,
        where,
        ...(asker === undefined ? {} : { asker }),
        limit: input.limit + 1,
        timeZone: input.timeZone,
      });
      const last = rows[input.limit - 1];
      const [open] = await db
        .select({ n: sql<number | string>`count(*)` })
        .from(egressAllowRequests)
        .where(
          and(
            eq(egressAllowRequests.workspaceId, ws),
            eq(egressAllowRequests.state, "open"),
          ),
        );
      return {
        items: items.slice(0, input.limit),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCreatedAtCursor({ created_at: last.cursor_at, id: last.id })
            : null,
        openCount: Number(open?.n ?? 0),
      };
    },

    async openAddress(workspaceId, id) {
      const [row] = await db
        .select({
          host: egressAllowRequests.host,
          port: egressAllowRequests.port,
          state: egressAllowRequests.state,
        })
        .from(egressAllowRequests)
        .where(
          and(
            eq(egressAllowRequests.workspaceId, workspaceId.toLowerCase()),
            eq(egressAllowRequests.id, id),
          ),
        );
      if (row === undefined) return null;
      return row.state === "open"
        ? { host: row.host, port: row.port }
        : "closed";
    },

    async allow(input) {
      const ws = input.workspaceId.toLowerCase();
      try {
        return await db.transaction(async (tx) => {
          // Taken before the request row, as a direct add takes it before
          // anything: the add below takes it again.
          await lockInstallationConfig(tx);
          if (!(await lockManager(tx, ws, input.actorUserId))) {
            return { outcome: "actor_inactive" as const };
          }
          const [request] = await tx
            .select({
              id: egressAllowRequests.id,
              host: egressAllowRequests.host,
              port: egressAllowRequests.port,
              state: egressAllowRequests.state,
            })
            .from(egressAllowRequests)
            .where(
              and(
                eq(egressAllowRequests.workspaceId, ws),
                eq(egressAllowRequests.id, input.id),
              ),
            )
            .for("update");
          if (request === undefined) return { outcome: "not_found" as const };
          if (request.state !== "open") return { outcome: "closed" as const };
          const askers = (await agentIdsOf(tx, [request.id])).map(
            (ask) => ask.agentId,
          );
          // An archived agent that asked gets no row; with no agent left the
          // request stays open for the whole workspace or a return.
          let rowsFor: (string | null)[] = [null];
          if (input.scope === "agent") {
            const live = await unarchivedAgents(tx, ws, askers);
            rowsFor = askers.filter((agentId) => live.has(agentId));
            if (rowsFor.length === 0) {
              return { outcome: "requesters_archived" as const };
            }
          }
          // A block is added under the lock taken above, so none lands between
          // this and the rows. A workspace row opens nothing for an asking
          // agent's own block either.
          for (const agentId of new Set([
            ...rowsFor,
            ...(input.scope === "workspace" ? askers : []),
          ])) {
            if (
              await egressBlocked(tx, ws, agentId, request.host, request.port)
            ) {
              return { outcome: "address_blocked" as const };
            }
          }
          const destinationIds: string[] = [];
          for (const agentId of rowsFor) {
            const added = await addEgressDestination(tx, {
              principal: input.principal,
              actorUserId: input.actorUserId,
              workspaceId: ws,
              id: input.newId(),
              agentId,
              host: request.host,
              port: request.port,
              network: input.network,
              methods: input.methods,
            });
            if (
              added.outcome === "actor_inactive" ||
              added.outcome === "agent_not_found" ||
              added.outcome === "packages_redirect_host"
            ) {
              throw new Refused(added.outcome);
            }
            destinationIds.push(added.record.id);
          }
          await tx
            .update(egressAllowRequests)
            .set({
              state: "allowed",
              scope: input.scope,
              decidedByUserId: input.actorUserId,
              decidedAt: sql`now()`,
            })
            .where(eq(egressAllowRequests.id, request.id));
          await writeDecision(tx, input.principal, ws, {
            request_id: request.id,
            host: request.host,
            port: request.port,
            agent_ids: askers,
            decision: "allow",
            scope: input.scope,
            methods: input.methods,
            destination_ids: destinationIds,
          });
          await tellAnswer(
            tx,
            { workspaceId: ws, decidedBy: input.actorUserId, reason: null },
            [request],
            // An archived agent got no row.
            (agentId) =>
              input.scope === "workspace" || rowsFor.includes(agentId),
          );
          return {
            outcome: "allowed" as const,
            request: await oneRequest(tx, ws, request.id, input.viewer),
          };
        });
      } catch (error) {
        if (error instanceof Refused) return { outcome: error.outcome };
        throw error;
      }
    },

    return(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const [request] = await tx
          .select({
            id: egressAllowRequests.id,
            host: egressAllowRequests.host,
            port: egressAllowRequests.port,
            state: egressAllowRequests.state,
          })
          .from(egressAllowRequests)
          .where(
            and(
              eq(egressAllowRequests.workspaceId, ws),
              eq(egressAllowRequests.id, input.id),
            ),
          )
          .for("update");
        if (request === undefined) return { outcome: "not_found" as const };
        if (request.state !== "open") return { outcome: "closed" as const };
        await tx
          .update(egressAllowRequests)
          .set({
            state: "returned",
            reason: input.reason,
            decidedByUserId: input.actorUserId,
            decidedAt: sql`now()`,
          })
          .where(eq(egressAllowRequests.id, request.id));
        await writeDecision(tx, input.principal, ws, {
          request_id: request.id,
          host: request.host,
          port: request.port,
          agent_ids: (await agentIdsOf(tx, [request.id])).map(
            (ask) => ask.agentId,
          ),
          decision: "return",
          reason: input.reason,
        });
        await tellAnswer(
          tx,
          {
            workspaceId: ws,
            decidedBy: input.actorUserId,
            reason: input.reason,
          },
          [request],
        );
        return {
          outcome: "returned" as const,
          request: await oneRequest(tx, ws, request.id, input.viewer),
        };
      });
    },

    returnOpen(input) {
      const ws = input.workspaceId.toLowerCase();
      return db.transaction(async (tx) => {
        if (!(await lockManager(tx, ws, input.actorUserId))) {
          return { outcome: "actor_inactive" as const };
        }
        const closed = await tx
          .update(egressAllowRequests)
          .set({
            state: "returned",
            reason: input.reason,
            decidedByUserId: input.actorUserId,
            decidedAt: sql`now()`,
          })
          .where(
            and(
              eq(egressAllowRequests.workspaceId, ws),
              eq(egressAllowRequests.state, "open"),
            ),
          )
          .returning({
            id: egressAllowRequests.id,
            host: egressAllowRequests.host,
            port: egressAllowRequests.port,
          });
        const asks = await agentIdsOf(
          tx,
          closed.map((request) => request.id),
        );
        for (const request of closed) {
          await writeDecision(tx, input.principal, ws, {
            request_id: request.id,
            host: request.host,
            port: request.port,
            agent_ids: asks
              .filter((ask) => ask.requestId === request.id)
              .map((ask) => ask.agentId),
            decision: "return",
            reason: input.reason,
            all_open: true,
          });
        }
        await tellAnswer(
          tx,
          {
            workspaceId: ws,
            decidedBy: input.actorUserId,
            reason: input.reason,
          },
          closed,
        );
        return { outcome: "returned" as const, returned: closed.length };
      });
    },
  };
}
