import {
  dependsOnFolder,
  type PendingRememberRule,
  type PermissionGrant,
  rememberRuleSchema,
  sha256HexSchema,
  UNFINISHED_TURN_STATUSES,
  workingFolderSchema,
} from "@werft-ai/contracts";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { pendingRequests, permissionGrants, turns } from "../schema.ts";

// Only for a turn not yet finished: a grant outlives nothing past the turn
// it was left for. Each is marked as handed to the claiming attempt, which
// is how nextInput knows an attempt claimed before a grant existed.
export async function unspentGrants(
  tx: Database,
  sessionId: string,
  attemptId: string,
): Promise<PermissionGrant[]> {
  const rows = await tx
    .select({
      requestId: permissionGrants.requestId,
      sequence: turns.sequence,
      tool: pendingRequests.tool,
      payload: pendingRequests.payload,
      answer: pendingRequests.answer,
      inputHash: pendingRequests.inputHash,
    })
    .from(permissionGrants)
    .innerJoin(turns, eq(turns.id, permissionGrants.turnId))
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, permissionGrants.requestId),
    )
    .where(
      and(
        eq(permissionGrants.sessionId, sessionId),
        isNull(permissionGrants.consumedAt),
        isNull(pendingRequests.settledAt),
        inArray(turns.status, UNFINISHED_TURN_STATUSES),
      ),
    )
    .orderBy(asc(permissionGrants.requestId));
  if (rows.length > 0) {
    await tx
      .update(permissionGrants)
      .set({ attemptId })
      .where(
        inArray(
          permissionGrants.requestId,
          rows.map((row) => row.requestId),
        ),
      );
  }
  return rows.map((row) => {
    const payload = row.payload as {
      tool?: string;
      classifier?: unknown;
      policy_digest?: unknown;
    };
    const offer = rememberedOffer(row.payload, row.answer);
    const folder = allowFolder(row.payload, row.answer);
    const digest = sha256HexSchema.safeParse(payload.policy_digest).data;
    return {
      request_id: row.requestId,
      turn_id: String(row.sequence),
      tool: payload.tool ?? row.tool ?? "",
      input_hash: row.inputHash,
      ...(offer === undefined ? {} : { remember_offer: offer }),
      ...(digest === undefined ? {} : { policy_digest: digest }),
      // Marked, so the claim hands it only to a worker that spends it on
      // the same call made again, never as an answer to any ask.
      ...(payload.classifier === undefined
        ? {}
        : { refused_call: true as const }),
      ...(folder === undefined ? {} : { folder }),
    };
  });
}

/**
 * The folder an allow is for, as the person was shown it: undefined for a
 * call no folder changes, for one allowed for the session, whose rules name
 * no folder, and when the worker that asked did not say.
 */
export function allowFolder(
  payload: unknown,
  answer: unknown,
): string | null | undefined {
  const asked = payload as { tool?: string; input?: unknown; folder?: unknown };
  if (
    !dependsOnFolder(asked.tool ?? "", asked.input) ||
    rememberedOffer(payload, answer) !== undefined
  ) {
    return undefined;
  }
  return workingFolderSchema.safeParse(asked.folder).data;
}

// The rules a person agreed to keep for the session: the offer the row was
// registered with, only when the stored answer asked to remember it.
export function rememberedOffer(
  payload: unknown,
  answer: unknown,
): PendingRememberRule[] | undefined {
  if ((answer as { remember?: unknown } | null)?.remember !== "session") {
    return undefined;
  }
  const offer = rememberRuleSchema
    .array()
    .min(1)
    .safeParse((payload as { remember_offer?: unknown }).remember_offer);
  return offer.success ? offer.data : undefined;
}

export async function grantMissedBy(
  tx: Database,
  turnRowId: number,
  attemptId: string,
): Promise<boolean> {
  // Only a grant a claim would carry: one whose request a cancel settled
  // goes to no worker, and waiting for it would hold the queue for good.
  const [missed] = await tx
    .select({ requestId: permissionGrants.requestId })
    .from(permissionGrants)
    .innerJoin(
      pendingRequests,
      eq(pendingRequests.requestId, permissionGrants.requestId),
    )
    .where(
      and(
        eq(permissionGrants.turnId, turnRowId),
        isNull(permissionGrants.consumedAt),
        isNull(pendingRequests.settledAt),
        sql`${permissionGrants.attemptId} IS DISTINCT FROM ${attemptId}`,
      ),
    )
    .limit(1);
  return missed !== undefined;
}
