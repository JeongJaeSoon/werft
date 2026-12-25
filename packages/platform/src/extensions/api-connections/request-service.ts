import type { EgressDestinationNetwork } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import { judgeEntryRequest } from "@werft-ai/system/entry-rules";
import { GitHubGateError } from "../../github/ports/github-gate.ts";
import type { SecretKey } from "../../secrets/index.ts";
import type { SessionPlaceObserver } from "../../sessions/ports/session-place-observer.ts";
import {
  type AttemptRequesters,
  attemptRequesterRefusal,
} from "../../workers/index.ts";
import type { EgressClientAddress } from "../../workers/ports/egress-forward.ts";
import type { WorkspaceMcpSessionState } from "../../workers/ports/workspace-mcp-egress.ts";
import { apiConnectionStandIn } from "./stand-in.ts";

/**
 * The egress proxy's question about one request to an API connection's
 * address: may it go out, and what goes in its key headers. A stand-in in the
 * header its connection names is answered with the real key; any other value
 * there is refused, so no one else's key leaves through the address. A row is
 * written before the answer, so no key leaves without one.
 */

export type ApiConnectionKeyLevel = "agent" | "workspace";

export type ApiConnectionRequestField = {
  connectionId: string;
  /** Null: the workspace's connection, sent with its key; else the agent's. */
  agentId: string | null;
  /** False: its key goes only to an address allowed apart. */
  opensAddress: boolean;
  methods: string[] | null;
  pathPatterns: string[];
  fieldNo: number;
  placement: "header" | "bearer" | "basic_password" | "query";
  paramName: string | null;
  fakePrefix: string;
  fakeLength: number | null;
};

export type ApiConnectionCaller = {
  workspaceId: string;
  agentId: string;
  sessionId: string;
  attemptId: string;
  /** The running turn's row and requester; null between turns. */
  turnId: number | null;
  requesterKind: string | null;
  requesterId: string | null;
  requesterSlackKind: WorkspaceMcpSessionState["requesterSlackKind"];
  /** Who asked for every turn the attempt has run. */
  attemptRequesters: AttemptRequesters;
  place: WorkspaceMcpSessionState["place"];
  /** A look-around run: no connection's key is used in it. */
  readOnly: boolean;
};

export type ApiConnectionRequestRecord = ApiConnectionCaller & {
  /** Null for a request to GitHub's API that no connection carried. */
  connectionId: string | null;
  /** The App's name on such a request; null when it went out with none. */
  identity: "github_app" | null;
  /** Null when no key goes out. */
  key: { level: ApiConnectionKeyLevel; version: number } | null;
  method: string;
  host: string;
  port: number;
  path: string;
};

export type ApiConnectionRequestStore = {
  /** Null when the attempt no longer holds its session or has no agent. */
  caller(tokenHash: Uint8Array): Promise<ApiConnectionCaller | null>;
  /** The fields of the agent's usable connections to `host:port`. */
  fields(of: {
    workspaceId: string;
    agentId: string;
    host: string;
    port: number;
  }): Promise<ApiConnectionRequestField[]>;
  /** One level's key; null when that level has none. */
  key(of: {
    workspaceId: string;
    agentId: string;
    connectionId: string;
    level: ApiConnectionKeyLevel;
  }): Promise<{ version: number; values: Map<number, string> } | null>;
  /** Whether an allowed address opens `host:port` without any connection. */
  allowedApart(of: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
  }): Promise<boolean>;
  /** Whether a block row placed on the agent covers `host:port`. */
  blocked(of: {
    workspaceId: string;
    agentId: string;
    host: string;
    port: number;
  }): Promise<boolean>;
  /** The row's id. Throws when the row cannot be written. */
  record(row: ApiConnectionRequestRecord): Promise<string>;
  /** Keeps a refusal on the session's list of refused destinations. */
  refused(
    caller: ApiConnectionCaller,
    refusal: {
      host: string;
      port: number;
      method: string;
      /** Left out for an address no allowed address covers. */
      reason: ApiConnectionDenialReason | undefined;
    },
  ): Promise<void>;
};

/** A refusal as the list names it: `blocked` is the lists' own word. */
export type ApiConnectionDenialReason =
  | Exclude<ApiConnectionRefusal, "stale">
  | "blocked";

export type ApiConnectionRefusal =
  | "stale"
  | "not_connected"
  | "foreign_key"
  | "keyless"
  | "look_around"
  | "two_connections"
  | "method"
  | "path"
  | "traversal"
  | "place"
  | "no_key"
  | "key_unusable"
  | "github_read_only"
  | "github_unavailable"
  | "access_lost"
  | "budget_spent";

/** A GitHub API a session goes to in the App's name. */
export type SessionGitHubApi = {
  network: EgressDestinationNetwork;
  /**
   * Null for api.github.com. An Enterprise Server's API stands under this
   * path of a host that also serves git and people, so there nothing else is
   * asked for, and nothing without the App's token.
   */
  enterpriseRoot: string | null;
};

/** What lends the App's name to a session's own requests to GitHub. */
export type SessionGitHubIdentity = {
  /** Null when the address is no GitHub API the session may go to so. */
  api(
    sessionId: string,
    at: { host: string; port: number },
  ): Promise<SessionGitHubApi | null>;
  /** Why not for what the attempt does now; null when it may. */
  refusal(
    caller: ApiConnectionCaller,
  ): Promise<"access_lost" | "budget_spent" | null>;
  /** A token that only reads; null when no App serves the session. */
  readToken(
    sessionId: string,
    wanted: { owner: string; name: string } | null,
    at: { host: string; port: number },
  ): Promise<string | null>;
};

export const isGitHubApi = (of: { host: string; port: number }) =>
  of.host === "api.github.com" && of.port === 443;

/** The session's `GH_TOKEN`: swapped for the App's on the way out. */
export const githubStandIn = (key: SecretKey, sessionId: string): string =>
  apiConnectionStandIn(
    key,
    { sessionId, connectionId: "github", fieldNo: 1 },
    { fakePrefix: "", fakeLength: null },
  );

const onlyReads = (methods: readonly string[], path: string): boolean =>
  methods.every((method) => method === "GET" || method === "HEAD") ||
  // Every GraphQL query is a POST; the token refuses its mutations.
  (methods.every((method) => method === "POST") && path === "/graphql");

/**
 * The path as api.github.com would have it; null for one outside the API. A
 * server's GraphQL stands beside its REST root, `/api/graphql` by `/api/v3`.
 */
function pathOnGitHubCom(root: string, path: string): string | null {
  if (root !== "" && path === root.replace(/\/v3$/, "/graphql")) {
    return "/graphql";
  }
  return path.startsWith(`${root}/`) ? path.slice(root.length) : null;
}

export type ApiConnectionAnswer =
  /** `request_id` names the row the proxy tells the request's end for. */
  | { decision: "allow"; headers: Record<string, string>; request_id: string }
  | { decision: "deny"; reason: ApiConnectionRefusal };

type Question = {
  tokenHash: Uint8Array;
  client: EgressClientAddress;
  host: string;
  port: number;
  methods: string[];
  path: string;
  rawPath: string;
  /** The path and query as sent, every query value masked. */
  recordedPath: string;
  /** The values of the headers a connection to the address names. */
  headers: Record<string, string>;
};

/** Refuses the caller's request, and keeps the refusal on its session's list. */
type Refuse = (
  reason: Exclude<ApiConnectionRefusal, "stale">,
  /** The list's word for it, where the proxy's answer says it otherwise. */
  kept?: { reason: ApiConnectionDenialReason | undefined },
) => Promise<ApiConnectionAnswer>;

/**
 * Whether a request may carry a key: not where another organization or a guest
 * takes part, or where that is not known.
 */
const takesKey = (
  of: Pick<
    ApiConnectionCaller,
    "place" | "requesterSlackKind" | "attemptRequesters"
  >,
) =>
  of.place === "internal" &&
  attemptRequesterRefusal(of, { connecting: false }) === null;

const BEARER = /^bearer /i;

/** The header a field's stand-in travels in; null where none is swapped yet. */
export const apiConnectionHeaderOf = (field: {
  placement: ApiConnectionRequestField["placement"];
  paramName: string | null;
}): string | null =>
  field.placement === "bearer"
    ? "authorization"
    : field.placement === "header"
      ? field.paramName
      : null;

export function createApiConnectionRequestService(deps: {
  store: ApiConnectionRequestStore;
  /** Asks Slack again about channels whose word has grown old. */
  observePlace: SessionPlaceObserver;
  /** How long a request waits for that ask; the proxy gives the answer 4 s. */
  placeWaitMs?: number;
  /** The installation's key; throws where there is none. */
  secretKey: () => SecretKey;
  /** `token` when the attempt's token is live and held to `client`. */
  holds: (question: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
    client: EgressClientAddress;
  }) => Promise<string>;
  /** Absent where the installation has no GitHub gate. */
  github?: SessionGitHubIdentity;
  /** A refusal that could not be kept; the request is refused all the same. */
  refusalNotKept: (error: unknown) => void;
}) {
  const deny = (reason: ApiConnectionRefusal): ApiConnectionAnswer => ({
    decision: "deny",
    reason,
  });

  /** One ask at a time for a session, however many of its requests wait. */
  const asking = new Map<string, Promise<void>>();
  const askPlace = async (sessionId: string): Promise<void> => {
    let asked = asking.get(sessionId);
    if (asked === undefined) {
      asked = deps.observePlace
        .observe({ sessionId }, { asked: [], staleOnly: true })
        .catch(() => undefined)
        .finally(() => asking.delete(sessionId));
      asking.set(sessionId, asked);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, deps.placeWaitMs ?? 2_000);
    });
    await Promise.race([asked, waited]);
    clearTimeout(timer);
  };

  /**
   * A request to GitHub's API that names no connection. Its stand-in becomes
   * the App's read-only token; any other credential is left off, not refused:
   * what a person pasted never goes to GitHub, and public reads still answer.
   */
  async function askGitHub(
    github: SessionGitHubIdentity,
    { enterpriseRoot }: SessionGitHubApi,
    caller: ApiConnectionCaller,
    question: Question,
    refuse: Refuse,
  ): Promise<ApiConnectionAnswer> {
    const { host, port, methods, recordedPath, headers } = question;
    const { workspaceId, agentId, sessionId } = caller;
    if (await deps.store.blocked({ workspaceId, agentId, host, port })) {
      return refuse("not_connected", { reason: "blocked" });
    }
    const path =
      enterpriseRoot === null
        ? question.path
        : pathOnGitHubCom(enterpriseRoot, question.path);
    if (path === null) return refuse("path");
    const standIn = githubStandIn(deps.secretKey(), sessionId);
    const sent = (headers.authorization ?? "").replace(/^(bearer|token) /i, "");
    if (enterpriseRoot !== null && sent !== standIn) return refuse("keyless");
    let token: string | null = null;
    if (sent === standIn) {
      if (!onlyReads(methods, path)) return refuse("github_read_only");
      if (attemptRequesterRefusal(caller, { connecting: false }) !== null) {
        return refuse("place");
      }
      const refusal = await github.refusal(caller);
      if (refusal !== null) return refuse(refusal);
      const [, owner, name] = /^\/repos\/([^/]+)\/([^/]+)/.exec(path) ?? [];
      try {
        token = await github.readToken(
          sessionId,
          owner && name ? { owner, name } : null,
          { host, port },
        );
      } catch (error) {
        // The gate left the receipt that says why.
        if (error instanceof GitHubGateError || error instanceof OutsideError) {
          return refuse("github_unavailable");
        }
        throw error;
      }
      if (token === null && enterpriseRoot !== null) {
        return refuse("github_unavailable");
      }
    }
    const requestId = await deps.store.record({
      ...caller,
      connectionId: null,
      identity: token === null ? null : "github_app",
      key: null,
      method: methods[0] ?? "",
      host,
      port,
      path: recordedPath.replaceAll(standIn, "***"),
    });
    return {
      decision: "allow",
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      request_id: requestId,
    };
  }

  return async function answer(
    question: Question,
  ): Promise<ApiConnectionAnswer> {
    const { tokenHash, host, port, client, methods, path, rawPath } = question;
    if ((await deps.holds({ tokenHash, host, port, client })) !== "token") {
      return deny("stale");
    }
    const caller = await deps.store.caller(tokenHash);
    if (caller === null) return deny("stale");
    const { workspaceId, agentId } = caller;
    const refuse: Refuse = async (reason, kept = { reason }) => {
      await deps.store
        .refused(caller, { host, port, method: methods[0] ?? "", ...kept })
        .catch(deps.refusalNotKept);
      return deny(reason);
    };
    const { github } = deps;
    const lent = await github?.api(caller.sessionId, { host, port });
    if (github !== undefined && lent != null && lent.enterpriseRoot !== null) {
      return askGitHub(github, lent, caller, question, refuse);
    }
    const fields = await deps.store.fields({
      workspaceId,
      agentId,
      host,
      port,
    });
    if (fields.length === 0 && lent == null) {
      return refuse("not_connected");
    }

    let recordedPath = question.recordedPath;
    const matched = new Map<string, ApiConnectionRequestField>();
    const slots = new Map<string, ApiConnectionRequestField[]>();
    for (const field of fields) {
      const header = apiConnectionHeaderOf(field);
      if (header === null) continue;
      slots.set(header, [...(slots.get(header) ?? []), field]);
      const standIn = apiConnectionStandIn(
        deps.secretKey(),
        { sessionId: caller.sessionId, ...field },
        field,
      );
      recordedPath = recordedPath.replaceAll(standIn, "***");
      const sent = question.headers[header];
      if (
        sent !== undefined &&
        (field.placement === "bearer" ? sent.replace(BEARER, "") : sent) ===
          standIn &&
        (field.placement !== "bearer" || BEARER.test(sent))
      ) {
        matched.set(header, field);
      }
    }
    if (github !== undefined && lent != null && matched.size === 0) {
      const asked = { ...question, recordedPath };
      return askGitHub(github, lent, caller, asked, refuse);
    }
    for (const header of slots.keys()) {
      if ((question.headers[header] ?? "") !== "" && !matched.has(header)) {
        return refuse("foreign_key");
      }
    }
    const named = new Set([...matched.values()].map((f) => f.connectionId));
    if (named.size > 1) return refuse("two_connections");
    // A connection opens its address to its own key only, and one that opens
    // none sends its key only where the address is allowed apart.
    const [sent] = matched.values();
    if (sent?.opensAddress === true) {
      // An open tunnel is rejudged only every 30 s; a block stops the key now.
      if (await deps.store.blocked({ workspaceId, agentId, host, port })) {
        return refuse("not_connected", { reason: "blocked" });
      }
    } else if (!(await deps.store.allowedApart({ tokenHash, host, port }))) {
      return sent === undefined
        ? refuse("keyless")
        : refuse("not_connected", { reason: undefined });
    }

    // A request that names no connection goes out keyless as the first one
    // whose methods and paths take it.
    let refusal: ApiConnectionRefusal = "method";
    const chosen = fields.find((field) => {
      if (named.size > 0 && !named.has(field.connectionId)) return false;
      const verdict = judgeEntryRequest(
        [
          {
            kind: "allow",
            methods: field.methods,
            pathPatterns: field.pathPatterns,
          },
        ],
        { methods, path, rawPath },
      );
      if (verdict.pass) return true;
      refusal =
        verdict.reason === "path" || verdict.reason === "traversal"
          ? verdict.reason
          : "method";
      return false;
    });
    if (chosen === undefined) return refuse(refusal);

    const headers: Record<string, string> = {};
    let key: ApiConnectionRequestRecord["key"] = null;
    if (matched.size > 0) {
      if (caller.readOnly) return refuse("look_around");
      let from = caller;
      if (from.place === "stale") {
        await askPlace(from.sessionId);
        const again = await deps.store.caller(tokenHash);
        if (again === null) return deny("stale");
        from = again;
      }
      if (!takesKey(from)) return refuse("place");
      const level = chosen.agentId === null ? "workspace" : "agent";
      const found = await deps.store.key({
        workspaceId,
        agentId,
        connectionId: chosen.connectionId,
        level,
      });
      if (found === null) return refuse("no_key");
      for (const [header, field] of matched) {
        const value = found.values.get(field.fieldNo);
        if (value === undefined) return refuse("key_unusable");
        headers[header] =
          field.placement === "bearer" ? `Bearer ${value}` : value;
      }
      key = { level, version: found.version };
    }
    const requestId = await deps.store.record({
      ...caller,
      connectionId: chosen.connectionId,
      identity: null,
      key,
      method: methods[0] ?? "",
      host,
      port,
      path: recordedPath,
    });
    return { decision: "allow", headers, request_id: requestId };
  };
}
