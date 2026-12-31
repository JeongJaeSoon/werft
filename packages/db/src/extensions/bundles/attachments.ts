import { randomUUID } from "node:crypto";
import type { AttachedVersion, ExtensionMode, Seen } from "@werft-ai/platform";
import { requireSeen } from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { extensionAttachments } from "../../schema.ts";

type AttachmentPlace = {
  workspaceId: string;
  scope: "agent" | "workspace";
  agentId: string | null;
  name: string;
};

/**
 * What names the one attachment of a name at a place, held until the
 * transaction ends. Delete-then-insert alone lets two attaches of one name both
 * pass the delete and collide on the unique index; serialize per target.
 */
export async function lockAttachment(
  tx: Database,
  { workspaceId, scope, agentId, name }: AttachmentPlace,
): Promise<SQL | undefined> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`extension_attachments:${workspaceId}:${scope}:${agentId ?? ""}:${name}`}, 0))`,
  );
  return and(
    eq(extensionAttachments.workspaceId, workspaceId),
    eq(extensionAttachments.scope, scope),
    agentId === null
      ? isNull(extensionAttachments.agentId)
      : eq(extensionAttachments.agentId, agentId),
    eq(extensionAttachments.name, name),
  );
}

/**
 * Puts `next` in the place of the locked `target`. One made on another
 * attachment than the stored is refused, but one that does not say what it was
 * made on may fill an empty place.
 */
export async function replaceAttachment(
  tx: Database,
  target: SQL | undefined,
  next: AttachmentPlace & AttachedVersion & { createdBy: string },
  seen: Seen<AttachedVersion | null> | undefined,
): Promise<void> {
  if (seen) {
    const [stored] = await tx
      .select({
        bundleId: extensionAttachments.bundleId,
        follows: extensionAttachments.follows,
        mode: extensionAttachments.mode,
      })
      .from(extensionAttachments)
      .where(target);
    if (stored !== undefined || seen.read !== undefined)
      requireSeen<AttachedVersion | null>(
        stored ? { ...stored, mode: stored.mode as ExtensionMode } : null,
        { bundleId: next.bundleId, follows: next.follows, mode: next.mode },
        seen,
      );
  }
  await tx.delete(extensionAttachments).where(target);
  await tx.insert(extensionAttachments).values({ id: randomUUID(), ...next });
}
