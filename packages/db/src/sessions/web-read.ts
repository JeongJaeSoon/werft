import type {
  WebReadCaller,
  WebReadPage,
  WebReadServiceDeps,
  WebReadStore,
} from "@werft-ai/platform";
import {
  givenDigests,
  webAddressDigests,
} from "@werft-ai/system/web-addresses";
import { and, desc, eq, inArray, lte, type SQL, sql } from "drizzle-orm";
import {
  recordEgressStopRefusal,
  workspaceStoppedOf,
} from "../access-control/index.ts";
import { agentIdOfRelease, releaseOfAssistant } from "../agents/index.ts";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns, webReadGrants } from "../schema.ts";
import { keepOwnRefusal } from "./egress-denials.ts";
import { findForEntryRules, publicWebReadOf } from "./egress-forward.ts";
import { egressStopped, lastHandedTurn } from "./egress-turn.ts";
import { attemptHoldsConditions } from "./fence.ts";
import type { SignalTelling } from "./signal-windows.ts";
import type { WebAddressBox } from "./web-address-key.ts";
import {
  keepGivenToTool,
  keepMetAddresses,
  sessionMetAddress,
} from "./web-addresses.ts";

/** Keeps a refused web read on its session's list, which only it writes. */
export const keepWebReadRefusal = (
  db: Database,
  { caller, reason, ...refusal }: Parameters<WebReadServiceDeps["refused"]>[0],
  notices: SignalTelling["notices"],
  logger?: SignalTelling["logger"],
) =>
  keepOwnRefusal(
    db,
    {
      ...caller,
      ...refusal,
      method: "GET",
      ...(reason === "not_listed" ? {} : { reason }),
    },
    { notices, logger },
  );

/** From the API's word to the proxy's question, which follows it at once. */
const GRANT_TTL: SQL = sql`interval '30 seconds'`;

/** Whose session the attempt still holds; null when nothing is read for it. */
async function readerOf(db: Database, caller: WebReadCaller) {
  const [found] = await db
    .select({
      personId: sessions.createdByUserId,
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      ofAssistant: releaseOfAssistant(sessions.agentReleaseId),
      stopped: workspaceStoppedOf(sql`${sessions.workspaceId}`),
      ownerId: sessions.ownerId,
      lastTurn: lastHandedTurn(sessions.id, attempts.id),
      sourceDeletedAt: sessions.sourceDeletedAt,
      stopAskedAt: attempts.stopAskedAt,
      publicWebRead: publicWebReadOf(
        sessions.workspaceId,
        agentIdOfRelease(sessions.agentReleaseId),
      ),
    })
    .from(attempts)
    .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
    .where(
      and(
        eq(attempts.id, caller.attemptId),
        eq(sessions.id, caller.sessionId),
        ...attemptHoldsConditions("egressDenial", DB_NOW),
      ),
    )
    .limit(1);
  if (!found?.ofAssistant || egressStopped("forward", found)) return null;
  if (found.stopped) {
    await recordEgressStopRefusal(db, {
      ownerId: found.ownerId,
      ...caller,
      purpose: "forward",
    });
    return null;
  }
  const { personId, workspaceId } = found;
  return personId === null || workspaceId === null
    ? null
    : { ...found, personId, workspaceId };
}

/** What stands for a web read of the assistant's, and the pages let out. */
export function createPostgresWebReadStore(
  db: Database,
  box: WebAddressBox,
): WebReadStore {
  return {
    async find(caller, { address, host, port }) {
      const reader = await readerOf(db, caller);
      if (reader === null) return { outcome: "stopped" };
      const { personId, workspaceId, agentId, publicWebRead } = reader;
      const [found, met, [turn]] = await Promise.all([
        findForEntryRules(db, {
          workspaceId,
          sessionId: caller.sessionId,
          agentId,
          host,
          port,
          // No key of the company's goes with a page the assistant reads.
          apiConnections: false,
          publicWebRead,
        }),
        sessionMetAddress(
          db,
          box,
          { personId, sessionId: caller.sessionId },
          address,
        ),
        db
          .select({ id: turns.id })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, caller.sessionId),
              eq(turns.attemptId, caller.attemptId),
              inArray(turns.status, [...OPEN_TURN_STATUSES]),
            ),
          )
          .orderBy(desc(turns.sequence))
          .limit(1),
      ]);
      if (found.outcome === "invalid_token" || found.outcome === "stale") {
        return { outcome: "stopped" };
      }
      return {
        outcome: "found",
        address: found,
        turnId: turn?.id ?? null,
        met,
      };
    },

    issue: (tokenHash, page, { unmet }) =>
      db.transaction(async (tx) => {
        const [session] = await tx
          .select({ personId: sessions.createdByUserId })
          .from(sessions)
          .where(eq(sessions.id, page.sessionId));
        const personId = session?.personId;
        if (personId == null) throw new Error("The session has no person");
        if (unmet) {
          await keepGivenToTool(
            tx,
            box,
            { personId, sessionId: page.sessionId },
            givenDigests({
              address: page.address,
              values: [...new URL(page.address).searchParams.values()],
            }),
          );
        }
        await tx
          .delete(webReadGrants)
          .where(
            and(
              eq(webReadGrants.sessionId, page.sessionId),
              lte(webReadGrants.expiresAt, DB_NOW),
            ),
          );
        await tx.insert(webReadGrants).values({
          ...page,
          tokenHash: Buffer.from(tokenHash),
          expiresAt: sql`${DB_NOW} + ${GRANT_TTL}`,
        });
      }),

    async spend(tokenHash): Promise<WebReadPage | null> {
      const [page] = await db
        .delete(webReadGrants)
        .where(eq(webReadGrants.tokenHash, Buffer.from(tokenHash)))
        .returning({
          sessionId: webReadGrants.sessionId,
          attemptId: webReadGrants.attemptId,
          address: webReadGrants.address,
          network: webReadGrants.network,
          live: sql<boolean>`${webReadGrants.expiresAt} > ${DB_NOW}`,
        });
      if (!page?.live) return null;
      const { live: _, ...granted } = page;
      return (await readerOf(db, granted)) === null ? null : granted;
    },

    async keepLinks(caller, addresses, { asked }) {
      if (addresses.length === 0) return;
      await db.transaction(async (tx) => {
        const [session] = await tx
          .select({ personId: sessions.createdByUserId })
          .from(sessions)
          .where(eq(sessions.id, caller.sessionId));
        if (session?.personId == null) return;
        await keepMetAddresses(
          tx,
          box,
          { personId: session.personId, sessionId: caller.sessionId },
          asked ? "tool" : "page",
          addresses.map(webAddressDigests),
        );
      });
    },
  };
}
