import { judgeEntryRequest } from "@werft-ai/system/entry-rules";
import type { SecretKey } from "../../secrets/secret-cipher.ts";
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
  subjectKinds: readonly ApiConnectionKeyLevel[];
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
  place: WorkspaceMcpSessionState["place"];
  /** A look-around run: no connection's key is used in it. */
  readOnly: boolean;
};

export type ApiConnectionRequestRecord = ApiConnectionCaller & {
  connectionId: string;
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
  /** Throws when the row cannot be written. */
  record(row: ApiConnectionRequestRecord): Promise<void>;
};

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
  | "key_unusable";

export type ApiConnectionAnswer =
  | { decision: "allow"; headers: Record<string, string> }
  | { decision: "deny"; reason: ApiConnectionRefusal };

/**
 * The levels whose key a request may carry, the winner first. None where
 * another organization or a guest takes part, or where that is not known.
 */
export function apiConnectionKeyLevels(
  of: Pick<ApiConnectionCaller, "place" | "requesterSlackKind">,
  subjectKinds: readonly ApiConnectionKeyLevel[],
): ApiConnectionKeyLevel[] {
  if (
    of.place !== "internal" ||
    of.requesterSlackKind === "guest" ||
    of.requesterSlackKind === "external" ||
    of.requesterSlackKind === "unknown"
  ) {
    return [];
  }
  return (["agent", "workspace"] as const).filter(
    (level) => subjectKinds.length === 0 || subjectKinds.includes(level),
  );
}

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
  /** The installation's key; throws where there is none. */
  secretKey: () => SecretKey;
  /** `token` when the attempt's token is live and held to `client`. */
  holds: (question: {
    tokenHash: Uint8Array;
    host: string;
    port: number;
    client: EgressClientAddress;
  }) => Promise<string>;
}) {
  const deny = (reason: ApiConnectionRefusal): ApiConnectionAnswer => ({
    decision: "deny",
    reason,
  });

  return async function answer(question: {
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
  }): Promise<ApiConnectionAnswer> {
    const { tokenHash, host, port, client, methods, path, rawPath } = question;
    if ((await deps.holds({ tokenHash, host, port, client })) !== "token") {
      return deny("stale");
    }
    const caller = await deps.store.caller(tokenHash);
    if (caller === null) return deny("stale");
    const { workspaceId, agentId } = caller;
    const fields = await deps.store.fields({
      workspaceId,
      agentId,
      host,
      port,
    });
    if (fields.length === 0) return deny("not_connected");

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
    for (const header of slots.keys()) {
      if ((question.headers[header] ?? "") !== "" && !matched.has(header)) {
        return deny("foreign_key");
      }
    }
    const named = new Set([...matched.values()].map((f) => f.connectionId));
    if (named.size > 1) return deny("two_connections");
    // A connection opens its address to its own key only.
    if (
      named.size === 0 &&
      !(await deps.store.allowedApart({ tokenHash, host, port }))
    ) {
      return deny("keyless");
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
    if (chosen === undefined) return deny(refusal);

    const headers: Record<string, string> = {};
    let key: ApiConnectionRequestRecord["key"] = null;
    if (matched.size > 0) {
      if (caller.readOnly) return deny("look_around");
      const levels = apiConnectionKeyLevels(caller, chosen.subjectKinds);
      if (levels.length === 0) return deny("place");
      for (const level of levels) {
        const found = await deps.store.key({
          workspaceId,
          agentId,
          connectionId: chosen.connectionId,
          level,
        });
        if (found === null) continue;
        // A level that has a key answers for the request: one it cannot
        // give is refused, never replaced by the next level's.
        for (const [header, field] of matched) {
          const value = found.values.get(field.fieldNo);
          if (value === undefined) return deny("key_unusable");
          headers[header] =
            field.placement === "bearer" ? `Bearer ${value}` : value;
        }
        key = { level, version: found.version };
        break;
      }
      if (key === null) return deny("no_key");
    }
    await deps.store.record({
      ...caller,
      connectionId: chosen.connectionId,
      key,
      method: methods[0] ?? "",
      host,
      port,
      path: recordedPath,
    });
    return { decision: "allow", headers };
  };
}
