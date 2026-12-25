import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { secretValues } from "../schema.ts";
import { secretOwnerWorkspace } from "./installation-settings.ts";

/** What a connection's key and a repository's token are sealed for. */
export const SETTINGS_CREDENTIAL = "settings_credential";

/** Each stored value's last four characters, by `<kind>:<id>`. */
export async function storedLast4(
  tx: Database,
  workspaceId: string | null,
): Promise<Map<string, string>> {
  if (workspaceId === null) return new Map();
  const rows = await tx
    .select({ ownerRef: secretValues.ownerRef, last4: secretValues.last4 })
    .from(secretValues)
    .where(
      and(
        eq(secretValues.workspaceId, workspaceId),
        eq(secretValues.purpose, SETTINGS_CREDENTIAL),
      ),
    );
  return new Map(rows.map((row) => [row.ownerRef, row.last4]));
}

/** The values of one kind by entry id, sealed ones with no row included. */
export async function sealedLast4(
  tx: Database,
  kind: "connection" | "repository",
): Promise<Map<string, string>> {
  const all = await storedLast4(tx, await secretOwnerWorkspace(tx));
  return new Map(
    [...all].flatMap(([ref, last4]) =>
      ref.startsWith(`${kind}:`) ? [[ref.slice(kind.length + 1), last4]] : [],
    ),
  );
}
