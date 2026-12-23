import type { Principal } from "@werft-ai/platform";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import type { PersonKind } from "../schema-shared.ts";
import { findLiveRole } from "./identity-reader.ts";
import { heldRequesterKind } from "./linked-slack-accounts.ts";

/**
 * What a user is to the workspace, by what is stored now. `member` only for
 * one with a live role whom nothing holds: that nothing holds someone does not
 * by itself say they are one.
 */
export async function userKindNow(
  db: Database,
  workspaceId: string | null,
  userId: string | null,
): Promise<PersonKind> {
  if (workspaceId === null || userId === null || !UUID.test(userId)) {
    return "unknown";
  }
  const held = await heldRequesterKind(db, workspaceId, {
    kind: "user",
    id: userId,
  });
  if (held === "unconfirmed" || held === "unreadable") return "unknown";
  if (held !== null) return held;
  return (await findLiveRole(db, userId, workspaceId)) === null
    ? "unknown"
    : "member";
}

/**
 * Who a caller is to the workspace, to keep with what they write: as Slack's
 * event said on Slack, elsewhere as their linked accounts say. `member` also
 * for a workspace's or an agent's key, which no person stands behind, and for
 * an owner of no workspace, whose rows are theirs alone. `callerFor` records
 * an actor for every person, so a caller without one is such a key's.
 */
export async function callerKindOf(
  db: Database,
  { actor }: Principal,
): Promise<PersonKind> {
  if (actor === undefined) return "member";
  const { principal, workspaceId, userId } = actor;
  if (principal.kind === "installation") {
    return actor.slackUserKind ?? "unknown";
  }
  const nobodys =
    principal.kind === "api_key" &&
    userId === null &&
    actor.apiKeyKind !== "personal";
  if (nobodys || workspaceId === null) return "member";
  return userKindNow(db, workspaceId, userId);
}
