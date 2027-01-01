import { parseRequestId } from "@werft-ai/contracts";
import type {
  TransferPrimaryOwnerInput,
  TransferPrimaryOwnerResult,
} from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { users, workspaces } from "../schema.ts";
import * as receiptWrites from "../sessions/index.ts";
import {
  type OperatorPasswordLink,
  writeOperatorPasswordLink,
} from "./identity.ts";
import {
  adminBySignIn,
  adminWithPassword,
  lockLoginSettings,
  moveEmergencyLogin,
} from "./login-settings.ts";
import { lockPeople, namePrimaryOwner } from "./people-locks.ts";
import { onceProven } from "./reauth.ts";

export type OperatorPrimaryOwnerResult =
  | {
      outcome: "set" | "unchanged";
      userId: string;
      workspaceId: string;
      previousUserId: string | null;
      /**
       * When the link ends that gives them the password they lack while only
       * the primary owner signs in with one; null where none was made.
       */
      passwordLinkExpiresAt: Date | null;
    }
  /** No live owner has this address. */
  | { outcome: "not_found" };

/** The workspace's primary owner, held against every other write of it. */
async function lockOwnerName(
  tx: Database,
  workspaceId: string,
): Promise<string | null> {
  const [workspace] = await tx
    .select({ owner: workspaces.primaryOwnerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  return workspace?.owner ?? null;
}

export async function transferPrimaryOwner(
  db: Database,
  input: TransferPrimaryOwnerInput,
): Promise<TransferPrimaryOwnerResult> {
  const { workspaceId, fromUserId, toUserId } = input;
  return db.transaction(async (tx) => {
    // Ahead of the people, as everything that reads it: while passwords are
    // closed, signing in with one goes with the role.
    const settings = await lockLoginSettings(tx, "update");
    const people = await lockPeople(tx, workspaceId, [fromUserId, toUserId]);
    // A second transfer waits here and then finds the name has moved.
    if ((await lockOwnerName(tx, workspaceId)) !== fromUserId) {
      return { outcome: "not_primary_owner" };
    }
    const person = { userId: fromUserId, proof: input.proof };
    const writes = {
      receiptExists: receiptWrites.receiptExists,
      insertRequestReceiptAs: receiptWrites.insertRequestReceiptAs,
    };
    return onceProven(tx, person, writes, async () => {
      const to = people.find((person) => person.userId === toUserId);
      if (!to?.live || to.role !== "owner") {
        return { outcome: "not_live_admin", receipt: null };
      }
      if (toUserId === fromUserId) {
        return { outcome: "transferred", receipt: null };
      }
      if (
        settings.passwordLogin === "emergency_only" &&
        !(await adminWithPassword(tx, toUserId, workspaceId))
      ) {
        return { outcome: "no_password", receipt: null };
      }
      await namePrimaryOwner(tx, workspaceId, toUserId);
      const moved = await moveEmergencyLogin(tx, settings, toUserId);
      return {
        outcome: "transferred",
        receipt: {
          ownerId: workspaceId,
          requestId: parseRequestId(input.requestId),
          operation: "transfer_primary_owner",
          targetRef: {
            resource: { kind: "workspace", id: workspaceId },
            workspace_id: workspaceId,
          },
          status: "succeeded" as const,
          result: {
            user_id: toUserId,
            previous_user_id: fromUserId,
            ...(moved && { sessions_revoked: moved.sessionsRevoked }),
          },
          actor: {
            principal: { kind: "user", id: fromUserId },
            actor_user_id: fromUserId,
            agent_id: null,
          },
        },
      };
    });
  });
}

/** Written by the migration that made everyone in a team its manager. */
export async function teamManagersMadeAt(
  db: Database,
  workspaceId: string,
  since: Date,
): Promise<Date | null> {
  const at = sql<string>`(${workspaces.settings} ->> 'team_managers_made_at')::timestamptz`;
  const [row] = await db
    .select({ at: sql<string>`to_json(${at})` })
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, workspaceId),
        sql`${at} > ${since.toISOString()}::timestamptz`,
      ),
    );
  return row ? new Date(row.at) : null;
}

/**
 * What a receipt's `result` calls the way to sign in it is about: its
 * provider's name, a deleted one's too, or null for the password. A function
 * declaration: `surface` calls it as its modules load, in a cycle with these.
 */
export function namedLoginMethod(result: SQL) {
  return sql<string | null>`
  CASE WHEN ${result} ->> 'kind' = 'password' THEN NULL ELSE coalesce(
    (SELECT lp.display_name FROM login_providers lp
     WHERE lp.issuer = ${result} ->> 'issuer'
     ORDER BY lp.deleted_at DESC NULLS FIRST LIMIT 1),
    ${result} ->> 'issuer') END`;
}

/**
 * `admin set-primary-owner`: names the live owner of this address, for when
 * the primary owner is gone or cannot sign in. While passwords are closed they
 * become the one who signs in with one, at once if they have a password and
 * else as they use `link`, which is made only then.
 */
export async function setPrimaryOwnerAsOperator(
  db: Database,
  input: { email: string; receiptId: string; link: OperatorPasswordLink },
): Promise<OperatorPrimaryOwnerResult> {
  return db.transaction(async (tx) => {
    const settings = await lockLoginSettings(tx, "update");
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, input.email), isNull(users.disabledAt)))
      .for("update");
    if (!user) return { outcome: "not_found" };
    const landing = await adminBySignIn(tx, user.id);
    if (!landing) return { outcome: "not_found" };
    const { workspaceId } = landing;
    // People before the workspace row, as every write by a person locks. The
    // database refuses the name if they stopped being a live owner meanwhile.
    await lockPeople(tx, workspaceId, [user.id]);
    const previousUserId = await lockOwnerName(tx, workspaceId);
    const person = { userId: user.id, workspaceId };
    let passwordLinkExpiresAt: Date | null = null;
    if (landing.hasPassword) await moveEmergencyLogin(tx, settings, user.id);
    else if (settings.passwordLogin === "emergency_only") {
      passwordLinkExpiresAt = await writeOperatorPasswordLink(
        tx,
        person,
        input.link,
      );
    }
    const named = { ...person, previousUserId, passwordLinkExpiresAt };
    if (previousUserId === user.id) return { outcome: "unchanged", ...named };
    await namePrimaryOwner(tx, workspaceId, user.id);
    await receiptWrites.insertSystemReceipt(tx, {
      id: input.receiptId,
      ownerId: workspaceId,
      requestId: null,
      operation: "set_primary_owner",
      targetRef: {
        resource: { kind: "workspace", id: workspaceId },
        workspace_id: workspaceId,
      },
      status: "succeeded",
      result: {
        user_id: user.id,
        previous_user_id: previousUserId,
        via: "operator_cli",
      },
    });
    return { outcome: "set", ...named };
  });
}
