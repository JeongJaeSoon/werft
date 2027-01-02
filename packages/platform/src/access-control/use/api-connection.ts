import {
  type AttemptRequesters,
  attemptRequesterRefusal,
} from "../attempt-requesters.ts";
import type { SessionToolsGate } from "../session-tools.ts";

/** Whose key an API connection is called with. */
export type ApiConnectionKeyLevel = "agent" | "workspace";

/** Whether the key serves a channel another organization reads. */
const SERVES_SHARED_CHANNEL: Record<ApiConnectionKeyLevel, boolean> = {
  agent: false,
  workspace: true,
};

type KeyCaller = Parameters<typeof attemptRequesterRefusal>[0] & {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  attemptRequesters: AttemptRequesters;
  /** A look-around run: no connection's key is used in it. */
  readOnly: boolean;
};

/** What lends the App's name to a session's own requests to GitHub. */
export type GitHubIdentityLender<Caller> = {
  /** Why not for what the attempt does now; null when it may. */
  refusal(caller: Caller): Promise<"access_lost" | "budget_spent" | null>;
  /** A token that only reads; null when no App serves the session. */
  readToken(
    sessionId: string,
    wanted: { owner: string; name: string } | null,
    at: { host: string; port: number },
  ): Promise<string | null>;
};

export type ApiConnectionKeyOf = {
  workspaceId: string;
  agentId: string;
  connectionId: string;
  level: ApiConnectionKeyLevel;
};

export type ApiConnectionKey = { version: number; values: Map<number, string> };

type KeyPlaces<Caller> = {
  tools: SessionToolsGate;
  /** Null when the attempt no longer holds its session or has no agent. */
  caller(tokenHash: Uint8Array): Promise<Caller | null>;
};

/**
 * Whether a request may carry a key: not where a guest takes part, or where
 * the session's channel keeps it from connected tools.
 */
const keyPlaces =
  <Caller extends KeyCaller>(deps: KeyPlaces<Caller>) =>
  async (
    tokenHash: Uint8Array,
    { sessionId }: Caller,
    level: ApiConnectionKeyLevel,
  ): Promise<boolean> => {
    const tools = await deps.tools({ sessionId });
    if (
      tools.refused !== null ||
      (tools.shared && !SERVES_SHARED_CHANNEL[level])
    ) {
      return false;
    }
    // Read again: a guest's turn may have started while Slack was asked.
    const now = await deps.caller(tokenHash);
    return (
      now !== null &&
      attemptRequesterRefusal(now, { connecting: false }) === null
    );
  };

/** Whether a request of the token's session may carry a key of any of the levels. */
export function createSecretPlaces<Caller extends KeyCaller>(
  deps: KeyPlaces<Caller>,
) {
  const takesKey = keyPlaces(deps);
  return async (
    tokenHash: Uint8Array,
    levels: readonly ApiConnectionKeyLevel[],
  ): Promise<boolean> => {
    const caller = await deps.caller(tokenHash);
    if (caller === null || caller.readOnly) return false;
    for (const level of levels) {
      if (await takesKey(tokenHash, caller, level)) return true;
    }
    return false;
  };
}

/**
 * The one way from a session's own request to a key: says whether the request
 * may carry one now, and opens that one alone. Nothing is kept between
 * requests.
 */
export function createApiConnections<Caller extends KeyCaller>(
  deps: KeyPlaces<Caller> & {
    /** One level's key; null when that level has none. */
    keyFor(of: ApiConnectionKeyOf): Promise<ApiConnectionKey | null>;
  },
) {
  const takesKey = keyPlaces(deps);

  return {
    /** The key of the agent's or the workspace's connection, by its `level`. */
    async key(
      tokenHash: Uint8Array,
      caller: Caller,
      {
        connectionId,
        level,
      }: Pick<ApiConnectionKeyOf, "connectionId" | "level">,
    ) {
      if (caller.readOnly) {
        return { outcome: "refused", why: "look_around" } as const;
      }
      if (!(await takesKey(tokenHash, caller, level))) {
        return { outcome: "refused", why: "place" } as const;
      }
      const { workspaceId, agentId } = caller;
      return {
        outcome: "use",
        open: () => deps.keyFor({ workspaceId, agentId, connectionId, level }),
      } as const;
    },

    /** The App's read-only token, which is no one's own in the workspace. */
    async github(
      tokenHash: Uint8Array,
      caller: Caller,
      lender: GitHubIdentityLender<Caller>,
    ) {
      if (!(await takesKey(tokenHash, caller, "workspace"))) {
        return { outcome: "refused", why: "place" } as const;
      }
      const why = await lender.refusal(caller);
      if (why !== null) return { outcome: "refused", why } as const;
      return {
        outcome: "use",
        open: (
          wanted: { owner: string; name: string } | null,
          at: { host: string; port: number },
        ) => lender.readToken(caller.sessionId, wanted, at),
      } as const;
    },
  };
}

export type ApiConnections<Caller extends KeyCaller> = ReturnType<
  typeof createApiConnections<Caller>
>;
