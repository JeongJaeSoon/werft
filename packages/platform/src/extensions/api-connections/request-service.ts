import { OutsideError } from "@werft-ai/runtime-core";
import {
  type EntryRule,
  type EntryVerdict,
  judgeEntryRequest,
} from "@werft-ai/system/entry-rules";
import { GitHubGateError } from "../../github/ports/github-gate.ts";
import type { SecretBox } from "../../secrets/index.ts";
import type { SessionPlaceObserver } from "../../sessions/ports/session-place-observer.ts";
import {
  type AttemptRequesters,
  attemptRequesterRefusal,
} from "../../workers/index.ts";
import type { EgressClientAddress } from "../../workers/ports/egress-forward.ts";
import type { WorkspaceMcpSessionState } from "../../workers/ports/workspace-mcp-egress.ts";
import { apiConnectionStandIn, apiConnectionStandInKey } from "./stand-in.ts";

/**
 * The egress proxy's question about one request to an API connection's
 * address: may it go out, and what goes in its key headers. A stand-in in the
 * header its connection names is answered with the real key; any other value
 * there is refused, so no one else's key leaves through the address. A row is
 * written before the answer, so no key leaves without one.
 */

export type ApiConnectionKeyLevel = "agent" | "workspace";

type RequestRules = { methods: string[] | null; pathPatterns: string[] };

export type ApiConnectionRequestField = {
  connectionId: string;
  /** Null: the workspace's connection, sent with its key; else the agent's. */
  agentId: string | null;
  /** False: its key goes only to an address allowed apart. */
  opensAddress: boolean;
  /**
   * What opens the address when a workspace's connection it replaces does:
   * that one's requests, and its own if it opens the address too.
   */
  openedBy: RequestRules[];
  methods: string[] | null;
  pathPatterns: string[];
  /**
   * True: its key also goes with every request that an allowed address, or a
   * connection it replaces, opens.
   */
  followsAllowed: boolean;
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
  /**
   * The entries that open `host:port` without any connection; null when no
   * allowed address does.
   */
  allowedApart(of: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
  }): Promise<EntryRule[] | null>;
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
      hint?: "git_fetch";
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
  /** The key is not to go with this request; allowing the address is no help. */
  | "key_rules"
  | "look_around"
  | "two_connections"
  | "method"
  | "path"
  | "traversal"
  | "place"
  | "no_key"
  | "key_unusable"
  | "github_read_only"
  | "github_api_only"
  | "github_unavailable"
  | "access_lost"
  | "budget_spent";

/** A GitHub API a session goes to in the App's name. */
export type SessionGitHubApi = {
  network: "public" | "private";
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
export const githubStandIn = (standInKey: Buffer, sessionId: string): string =>
  apiConnectionStandIn(
    standInKey,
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
  /**
   * The address's entries refuse it, as the proxy judged: only a connection
   * that opens the address itself lets it out.
   */
  beyondRules?: boolean;
};

const allowOf = ({ methods, pathPatterns }: RequestRules): EntryRule => ({
  kind: "allow",
  methods,
  pathPatterns,
});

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
  secretKey: () => SecretBox;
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
    if (path === null) return refuse("github_api_only");
    const standIn = githubStandIn(
      await apiConnectionStandInKey(deps.secretKey()),
      sessionId,
    );
    const sent = (headers.authorization ?? "").replace(/^(bearer|token) /i, "");
    if (enterpriseRoot !== null && sent !== standIn) {
      return refuse("github_api_only");
    }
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
      // A git fetch's second request, as the proxy tells it of its own refusals.
      const fetching =
        methods[0] === "POST" &&
        path.endsWith("/git-upload-pack") &&
        (reason === "method" || reason === "path");
      await deps.store
        .refused(caller, {
          host,
          port,
          method: methods[0] ?? "",
          ...kept,
          ...(fetching ? { hint: "git_fetch" } : {}),
        })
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

    const standInKey = await apiConnectionStandInKey(deps.secretKey());
    let recordedPath = question.recordedPath;
    const matched = new Map<string, ApiConnectionRequestField>();
    const slots = new Map<string, ApiConnectionRequestField[]>();
    for (const field of fields) {
      const header = apiConnectionHeaderOf(field);
      if (header === null) continue;
      slots.set(header, [...(slots.get(header) ?? []), field]);
      const standIn = apiConnectionStandIn(
        standInKey,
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
    const judge = (rules: readonly EntryRule[]) =>
      judgeEntryRequest(rules, { methods, path, rawPath });
    /** Refuses for the first verdict that did, in the lists' own words. */
    const refuseBy = (verdicts: ReadonlyArray<EntryVerdict | null>) => {
      const by = verdicts.find((verdict) => verdict?.pass === false);
      const reason = by?.pass === false ? by.reason : "method";
      if (reason === "blocked") return refuse("not_connected", { reason });
      return refuse(
        reason === "path" || reason === "traversal" ? reason : "method",
      );
    };
    if (github !== undefined && lent != null && matched.size === 0) {
      if (question.beyondRules === true) {
        const entries = await deps.store.allowedApart({
          tokenHash,
          host,
          port,
        });
        return refuseBy([judge(entries ?? [])]);
      }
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
    const [sent] = matched.values();
    const own = sent === undefined ? null : judge([allowOf(sent)]);
    // A connection opens its address to its own key only, within what it and
    // the workspace's it replaces open.
    let opened: EntryVerdict | null = null;
    if (sent?.opensAddress === true) {
      // An open tunnel is rejudged only every 30 s; a block stops the key now.
      if (await deps.store.blocked({ workspaceId, agentId, host, port })) {
        return refuse("not_connected", { reason: "blocked" });
      }
      const rules = sent.openedBy.map(allowOf);
      // Each alone first: one's paths refuse a traversal for all judged with it.
      opened =
        rules.length === 0
          ? own
          : (rules.map((rule) => judge([rule])).find(({ pass }) => pass) ??
            judge(rules));
    }
    if (own?.pass === false && sent?.followsAllowed === false) {
      return refuse(own.reason === "traversal" ? own.reason : "key_rules");
    }
    if (opened?.pass !== true) {
      const entries = await deps.store.allowedApart({ tokenHash, host, port });
      if (entries === null && opened === null) {
        return sent === undefined
          ? refuse("keyless")
          : refuse("not_connected", { reason: undefined });
      }
      const allowed = entries === null ? null : judge(entries);
      // The proxy may hold the address to fewer entries than these: a model's
      // endpoint only to the ones that name it, not to a wildcard's.
      if (allowed?.pass !== true || question.beyondRules === true) {
        return refuseBy([allowed, opened]);
      }
    }

    // A request that names no connection goes out keyless as the first one
    // whose methods and paths take it, or else as the first.
    const chosen =
      sent ?? fields.find((field) => judge([allowOf(field)]).pass) ?? fields[0];
    if (chosen === undefined) return refuse("not_connected");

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
