import { requesterAuthSchema, scopesForRole } from "@werft-ai/contracts";
import { permissionEffect } from "@werft-ai/platform";
import { and, arrayContains, eq, isNull } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { apiKeys, linkedAccounts, users } from "../schema.ts";
import { liveApiKey, selectLiveApiKey } from "./api-key-records.ts";
import { findLiveRole } from "./identity-reader.ts";
import { readPermissionSources } from "./permission-store.ts";
import { createPostgresSlackGuestSetting } from "./workspace-settings.ts";

/**
 * Recheck the person or key named by this turn, never the session creator.
 * The session is already locked, so rows earlier in the lock order are read
 * without locks. Personal keys now name a person, older rows name the key.
 */
export async function turnSubmitter(
  db: Database,
  workspaceId: string | null,
  userId: string | null,
  keyId: string | null,
  credential: unknown,
) {
  if (!workspaceId) {
    if (!userId) return null;
    const [live] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.disabledAt)));
    return live
      ? { userId, role: null, keyAgentId: null, apiKeyId: null }
      : null;
  }
  const auth = requesterAuthSchema.safeParse(credential).data;
  if (credential != null && !auth) return null;
  if (auth?.method === "personal_key") keyId = auth.api_key_id;
  if (keyId !== null) {
    if (!UUID.test(keyId)) return null;
    const [key] = await selectLiveApiKey(db)
      .where(
        and(
          eq(apiKeys.id, keyId),
          eq(apiKeys.workspaceId, workspaceId),
          liveApiKey(),
          arrayContains(apiKeys.scopes, ["sessions:write"]),
        ),
      )
      .limit(1);
    if (!key) return null;
    if (key.kind !== "personal") {
      return userId || auth?.method === "personal_key"
        ? null
        : {
            userId: null,
            role: null,
            keyAgentId: key.agentId,
            apiKeyId: keyId,
          };
    }
    if (userId && userId !== key.createdByUserId) return null;
    userId = key.createdByUserId;
  }
  if (!userId) return null;
  if (auth?.method === "slack_link") {
    if (
      auth.slack_user_kind === "external" ||
      (auth.slack_user_kind === "guest" &&
        !(await createPostgresSlackGuestSetting(db).enabled(workspaceId)))
    )
      return null;
    const [link] = await db
      .select({ id: linkedAccounts.id })
      .from(linkedAccounts)
      .where(
        and(
          eq(linkedAccounts.id, auth.linked_account_id),
          eq(linkedAccounts.userId, userId),
          eq(linkedAccounts.workspaceId, workspaceId),
          eq(linkedAccounts.status, "active"),
          eq(linkedAccounts.revision, auth.linked_account_revision),
        ),
      );
    if (!link) return null;
  }
  const role = await findLiveRole(db, userId, workspaceId);
  if (!role || !scopesForRole(role).includes("sessions:write")) return null;
  const sources = await readPermissionSources(db, workspaceId, userId);
  return permissionEffect("session.submit", sources) === "deny"
    ? null
    : { userId, role, keyAgentId: null, apiKeyId: keyId };
}
