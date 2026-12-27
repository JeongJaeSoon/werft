import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { credentialBindings } from "../schema.ts";

/**
 * Binds a name to an agent identity inside the caller's transaction, unless
 * another identity of the workspace holds it.
 */
export async function bindCredentialRef(
  tx: Database,
  input: {
    workspaceId: string;
    credentialRef: string;
    identityId: string;
    boundBy: string;
  },
): Promise<"bound" | "ref_in_use"> {
  // The key the 0143 trigger takes, so this check and the trigger see the
  // same writers of one name in one workspace.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`credential_bindings:${input.workspaceId}:${input.credentialRef}`}, 0))`,
  );
  const [held] = await tx
    .select({ id: credentialBindings.id })
    .from(credentialBindings)
    .where(
      and(
        eq(credentialBindings.workspaceId, input.workspaceId),
        eq(credentialBindings.credentialRef, input.credentialRef),
        isNull(credentialBindings.revokedAt),
      ),
    )
    .limit(1);
  if (held) return "ref_in_use";
  await tx.insert(credentialBindings).values({
    id: randomUUID(),
    workspaceId: input.workspaceId,
    credentialRef: input.credentialRef,
    target: "agent_identity",
    targetId: input.identityId,
    boundBy: input.boundBy,
  });
  return "bound";
}

/** Revokes every live binding of one revoked agent identity. */
export async function releaseCredentialRefs(
  tx: Database,
  input: { workspaceId: string; identityId: string },
): Promise<void> {
  await tx
    .update(credentialBindings)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        eq(credentialBindings.workspaceId, input.workspaceId),
        eq(credentialBindings.targetId, input.identityId),
        isNull(credentialBindings.revokedAt),
      ),
    );
}
