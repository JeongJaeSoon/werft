import {
  type PushRoot,
  requesterAuthSchema,
  type SlackUserKind,
} from "@werft-ai/contracts";
import type { Database } from "../queries.ts";

/** The surface's part in judging whose request a woken turn carries on. */
export type AskerKindParticipation = {
  /** What the person of a linked account is now, never more than `askedAs`. */
  askerKind(
    tx: Database,
    asker: {
      workspaceId: string;
      linkedAccountId: string;
      askedAs: SlackUserKind | undefined;
    },
  ): Promise<SlackUserKind | "unknown">;
};

/**
 * The person a wait was armed for, or work was handed on for, as they are now,
 * days after they asked: `root` is what a turn keeps of them, `judged` what
 * they are judged as. One whose kind is not `known` is held to what a guest
 * is, and never written as one.
 */
export async function askerNow(
  tx: Database,
  workspaceId: string | null,
  root: PushRoot,
  parts: AskerKindParticipation,
): Promise<{ root: PushRoot; judged: PushRoot; known: boolean }> {
  const auth = requesterAuthSchema.safeParse(root.requester_auth).data;
  if (workspaceId === null || auth?.method !== "slack_link") {
    return { root, judged: root, known: true };
  }
  const { slack_user_kind: askedAs, ...link } = auth;
  const kind = await parts.askerKind(tx, {
    workspaceId,
    linkedAccountId: auth.linked_account_id,
    askedAs,
  });
  if (kind === askedAs) return { root, judged: root, known: true };
  const as = (slack_user_kind: SlackUserKind): PushRoot => ({
    ...root,
    requester_auth: { ...link, slack_user_kind },
  });
  return kind === "unknown"
    ? {
        root: { ...root, requester_auth: link },
        judged: as("guest"),
        known: false,
      }
    : { root: as(kind), judged: as(kind), known: true };
}
