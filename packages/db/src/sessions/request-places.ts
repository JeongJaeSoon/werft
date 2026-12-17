import type { ApprovalPlace, RequestPlace } from "@werft-ai/platform";

const objectOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

// The credentials that name the turn whose request a turn goes on with: a
// push follow-up's, and a woken wait's, whose asker answers its requests.
const ROOTED_METHODS: ReadonlySet<unknown> = new Set(["push_decision", "wait"]);

/** The requester a turn's credential hands its requests to, if any. */
function rootOf(turnAuth: unknown): Record<string, unknown> | null {
  const auth = objectOf(turnAuth);
  return auth !== null && ROOTED_METHODS.has(auth.method)
    ? objectOf(auth.root)
    : null;
}

/** The kind of the turn that asked: a push follow-up's or a wait's root's. */
function askingKind(row: { turnKind: string | null; turnAuth: unknown }) {
  const root = rootOf(row.turnAuth);
  return root !== null ? root.requester_kind : row.turnKind;
}

/**
 * The place a session's requests are asked in. A routine's run is asked
 * where no one waits on it, wherever it runs. A DM is its person's alone;
 * a channel no binding calls public is private. A Slack session with no
 * conversation is held to its requester, like a DM.
 */
export function approvalPlaceOf(row: {
  conversationKind: string | null;
  behind: boolean;
  channel: string | null;
  creatorApiKeyId: string | null;
  turnKind: string | null;
  turnAuth: unknown;
}): ApprovalPlace {
  if (askingKind(row) === "routine") return "scheduled";
  if (row.conversationKind === "dm") return "dm";
  if (row.behind) return "private_channel";
  if (row.conversationKind === "channel") return "public_channel";
  switch (row.channel) {
    case "web":
      return "console";
    case "api":
      return "api";
    case "slack":
      return "dm";
    default:
      return row.creatorApiKeyId === null ? "console" : "api";
  }
}

/**
 * The person of the turn that asked: its requester (that turn's root for a
 * push follow-up or a woken wait), or the creator of the key that asked. A
 * turn a bot or the platform asked for has no requester. Only a turn from
 * before requesters were kept falls back to its actor, then to whoever
 * started the session.
 */
export function requesterOfPlace(row: {
  turnKind: string | null;
  turnRequester: string | null;
  turnKeyCreator: string | null;
  /** The creator of the key a push follow-up's or wait's root was asked with. */
  rootKeyCreator?: string | null;
  turnAuth: unknown;
  turnActor?: string | null;
  creatorUserId: string | null;
  creatorKeyCreator: string | null;
}): string | null {
  const root = rootOf(row.turnAuth);
  const [kind, id] =
    root !== null
      ? [root.requester_kind, root.requester_id]
      : [row.turnKind, row.turnRequester];
  if (kind === "user") return typeof id === "string" ? id : null;
  if (kind === "api_key") {
    return (root === null ? row.turnKeyCreator : row.rootKeyCreator) ?? null;
  }
  if (kind !== null && kind !== undefined) return null;
  return row.turnActor ?? row.creatorUserId ?? row.creatorKeyCreator;
}

/**
 * Whether an allow kept for the session, given on the request `granted` was
 * asked in, covers a call of the turn asked at `asked`: only a turn of the
 * same place and requester, whose approvers are the ones the allow was
 * judged against. Another person's turn asks again.
 */
export function sessionAllowCovers(
  granted: RequestPlace | null,
  asked: RequestPlace | null,
): boolean {
  if (granted === null || asked === null) return false;
  if (granted.workspaceId === null) return true;
  return (
    granted.place === asked.place &&
    granted.requesterUserId !== null &&
    asked.requesterUserId !== null &&
    granted.requesterUserId.toLowerCase() ===
      asked.requesterUserId.toLowerCase()
  );
}
