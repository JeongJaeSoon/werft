import type {
  GitHubConnection,
  RegisteredGitHubConnection,
} from "../../github/ports/github-gate.ts";

/** An App's connection as its choice names it: nothing of it opens a token. */
export type ChosenGitHubConnection = Omit<
  GitHubConnection,
  "credential" | "sessionCredential"
>;

/** The connection to use, and the only way to what opens it. */
export type GitHubConnectionUse = {
  kind: "connection";
  connection: ChosenGitHubConnection;
  /** The console connection's id; null for a catalog App. */
  connectionId: string | null;
  /** Set when this choice left the repository's first pin. */
  pinnedBy: "first_mint" | "claim" | null;
  /** `GitHubConnection.credential` of this connection. */
  open: GitHubConnection["credential"];
  /** `GitHubConnection.sessionCredential` of it; null when it issues none. */
  openSession: NonNullable<GitHubConnection["sessionCredential"]> | null;
};

export type GitHubConnectionChoice =
  | GitHubConnectionUse
  /** No connection serves the role: none registered, or not on GitHub. */
  | { kind: "none" }
  | {
      kind: "refused";
      reason: "ambiguous_app" | "pinned_app_removed";
      candidateConnectionIds: string[];
    }
  /** Worth retrying: GitHub could not tell, or no connection reaches it. */
  | {
      kind: "unreachable";
      pinState: "none_unreachable" | "lookup_failed" | "pinned_unreachable";
      connectionId: string | null;
      /** `lookup_failed` only: what kept GitHub from telling may pass by itself. */
      retryable?: boolean;
    };

export const gitHubConnectionUse = (
  connection: GitHubConnection,
  connectionId: string | null,
  pinnedBy: GitHubConnectionUse["pinnedBy"] = null,
): GitHubConnectionUse => ({
  kind: "connection",
  connection,
  connectionId,
  pinnedBy,
  open: (...of) => connection.credential(...of),
  openSession: connection.sessionCredential?.bind(connection) ?? null,
});

/** The pinned connection, and never another than the one the pin names. */
export function pinnedGitHubConnection(
  candidates: readonly RegisteredGitHubConnection[],
  { connectionId, appId }: { connectionId: string | null; appId: number },
): GitHubConnectionChoice {
  if (connectionId === null) {
    return {
      kind: "refused",
      reason: "pinned_app_removed",
      candidateConnectionIds: [],
    };
  }
  const found = candidates.find((candidate) => candidate.id === connectionId);
  // Registered, or given another App, on another replica and not read here
  // yet: this replica's App is not the one the pin names.
  return found === undefined || found.appId !== appId
    ? { kind: "unreachable", pinState: "pinned_unreachable", connectionId }
    : gitHubConnectionUse(found.connection, connectionId);
}

/**
 * With no pin, the one connection that reaches the repository: none of several
 * is picked. `reached` names them, or says that GitHub could not tell.
 */
export function onlyGitHubConnection(
  reached: readonly RegisteredGitHubConnection[] | { retryable: boolean },
):
  | RegisteredGitHubConnection
  | Exclude<GitHubConnectionChoice, GitHubConnectionUse> {
  if ("retryable" in reached) {
    return {
      kind: "unreachable",
      pinState: "lookup_failed",
      connectionId: null,
      retryable: reached.retryable,
    };
  }
  const [only, ...others] = reached;
  if (only === undefined) {
    return {
      kind: "unreachable",
      pinState: "none_unreachable",
      connectionId: null,
    };
  }
  return others.length === 0
    ? only
    : {
        kind: "refused",
        reason: "ambiguous_app",
        candidateConnectionIds: reached.map(({ id }) => id),
      };
}
