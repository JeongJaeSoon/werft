import {
  carriedFromSchema,
  type RequesterAuth,
  requesterAuthSchema,
  scopesForRole,
} from "@werft-ai/contracts";
import { permissionEffect, type RecordedActor } from "@werft-ai/platform";
import { and, arrayContains, eq, isNull } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { apiKeys, linkedAccounts, users } from "../schema.ts";
import { liveApiKey, selectLiveApiKey } from "./api-key-records.ts";
import { findLiveRole } from "./identity-reader.ts";
import { guestTurnClosed, heldRequesterKind } from "./linked-slack-accounts.ts";
import { readPermissionSources } from "./permission-store.ts";
import type { Requester } from "./requester-locks.ts";
import { routineRequesterAuth } from "./routine-writer.ts";

/**
 * The credential a turn's requester came in on. A person with no credential
 * this can name (a caller assembled without a login) gets none; the input
 * is not refused for it.
 */
export async function requesterAuthOf(
  db: Database,
  actor: RecordedActor | undefined,
  requester: Requester,
): Promise<RequesterAuth | null> {
  // A routine's run came in on no credential: it keeps whose word it was given.
  if (requester.routineId !== null) {
    return routineRequesterAuth(
      db,
      requester.routineId,
      actor?.routineInstructions,
    );
  }
  const installationId =
    actor?.principal.kind === "installation" ? actor.principal.id : null;
  if (requester.slackBotUserId !== null) {
    return installationId === null || requester.keyAgentId === null
      ? null
      : {
          method: "slack_bot",
          installation_id: installationId,
          agent_id: requester.keyAgentId,
        };
  }
  if (requester.userId !== null) {
    if (installationId !== null && actor?.linkedAccount !== undefined) {
      return {
        method: "slack_link",
        installation_id: installationId,
        linked_account_id: actor.linkedAccount.id,
        linked_account_revision: actor.linkedAccount.revision,
        ...(actor.slackUserKind === undefined
          ? {}
          : { slack_user_kind: actor.slackUserKind }),
      };
    }
    if (requester.apiKeyId !== null) {
      return { method: "personal_key", api_key_id: requester.apiKeyId };
    }
    return actor?.webSessionId === undefined
      ? null
      : { method: "web_session", web_session_id: actor.webSessionId };
  }
  if (requester.apiKeyId !== null) {
    const agentId = requester.keyAgentId ?? actor?.agentId ?? null;
    return agentId === null
      ? { method: "service_key" }
      : { method: "agent_key", agent_id: agentId };
  }
  return { method: "unauthenticated" };
}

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
  if (credential != null && !auth) {
    // A continuation of a turn without a credential stores only its origin.
    if (
      typeof credential !== "object" ||
      !("carried_from" in credential) ||
      Object.keys(credential).length !== 1 ||
      !carriedFromSchema.safeParse(credential.carried_from).success
    )
      return null;
  }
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
  // Slack's own word for a turn from Slack, the linked accounts' for one from
  // elsewhere.
  const held =
    auth?.method === "slack_link"
      ? auth.slack_user_kind
      : await heldRequesterKind(db, workspaceId, { kind: "user", id: userId });
  if (await guestTurnClosed(db, workspaceId, held)) return null;
  if (auth?.method === "slack_link" || auth?.method === "github_link") {
    if (auth.method === "slack_link" && auth.slack_user_kind === "external") {
      return null;
    }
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
