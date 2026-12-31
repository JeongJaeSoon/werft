import type {
  CreateApiConnectionRequest,
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
  PutApiConnectionKeyRequest,
  PutApiConnectionKeyResponse,
  UpdateApiConnectionRequest,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  readsPresentTeamOnly,
  requirePermitted,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import type { Seen } from "../../list-change.ts";
import {
  type EgressEntryRules,
  egressEntryRulesOf,
} from "../../workers/index.ts";

type Refusal =
  | "actor_inactive"
  | "outranked"
  | "not_found"
  | "secret_store_off";
type Result<T, Fault extends string = never> =
  | { saved: T }
  | { refused: Refusal | Fault };

/** The requests a connection's key goes with, as they are stored. */
export type ApiConnectionRules = EgressEntryRules & { followsAllowed: boolean };

/** With no methods and no paths named, the key also goes as is allowed apart. */
export function apiConnectionRulesOf(
  named: Parameters<typeof egressEntryRulesOf>[0],
): ApiConnectionRules {
  const rules = egressEntryRulesOf(named);
  return {
    ...rules,
    followsAllowed: named.methods == null && rules.pathPatterns.length === 0,
  };
}

// A write names its level: the workspace's (null) or one agent's. It finds
// only that level's connections.
export interface ApiConnectionStore {
  create(
    caller: Caller,
    agentId: string | null,
    request: CreateApiConnectionRequest,
    rules: ApiConnectionRules,
  ): Promise<
    Result<
      { id: string },
      | "name_taken"
      | "env_name_taken"
      | "env_name_refused"
      /** Werft's own credentials go there, so the key never would. */
      | "credential_route_host"
    >
  >;
  /**
   * Changes which requests a connection of the workspace's goes with. A value
   * the change leaves out stays as it is stored; a change of other rules than
   * its sender had `seen` is refused (`requireSeen`).
   */
  setRules(
    caller: Caller,
    connectionId: string,
    change: Partial<ApiConnectionRules>,
    seen: Seen<ApiConnectionRules>,
  ): Promise<Result<{ id: string }>>;
  putKey(
    caller: Caller,
    agentId: string | null,
    connectionId: string,
    request: PutApiConnectionKeyRequest,
  ): Promise<
    Result<PutApiConnectionKeyResponse, "fields_mismatch" | "invalid_value">
  >;
  remove(
    caller: Caller,
    agentId: string | null,
    connectionId: string,
  ): Promise<Result<{ id: string }>>;
  list(workspaceId: string): Promise<ListApiConnectionsResponse>;
  /** `presentTeamOnly` tells no use of before its managing team came to it. */
  listForAgent(agent: {
    workspaceId: string;
    agentId: string;
    presentTeamOnly: boolean;
  }): Promise<ListAgentApiConnectionsResponse | null>;
}

function invalid(reason: string, message: string) {
  return new SessionServiceError("BAD_REQUEST", message, undefined, {
    reason_code: reason,
  });
}

function savedValue<T>(result: Result<T, string>): T {
  if ("saved" in result) return result.saved;
  switch (result.refused) {
    case "actor_inactive":
      throw ACTOR_INACTIVE();
    case "outranked":
      throw OUTRANKED();
    case "not_found":
      throw NOT_FOUND();
    case "secret_store_off":
      throw SECRET_STORE_OFF();
    case "name_taken":
    case "env_name_taken":
      throw new SessionServiceError(
        "ALREADY_EXISTS",
        "The connection name or field variable is already in use",
      );
    default:
      throw invalid(
        result.refused,
        "The connection or key does not match its registration requirements",
      );
  }
}

/**
 * Manages connections from a signed-in console session: the workspace's by its
 * owners, an agent's by the agent's managers and the workspace's.
 */
export function createApiConnectionService(deps: {
  authorization: AuthorizationPolicy;
  store: ApiConnectionStore;
}) {
  const { authorization, store } = deps;
  async function requireManager(caller: Caller, agentId: string | null) {
    if (agentId === null) {
      await requirePermitted(authorization, caller, "api_connection.manage", {
        kind: "workspace",
        id: caller.ownerId,
      });
    } else {
      await requirePermitted(authorization, caller, "agent.manage", {
        kind: "agent",
        id: agentId,
      });
    }
    if (consoleUserOf(caller) === null)
      throw consoleSessionRequired(
        "API connections are managed from a signed-in console session",
      );
  }

  return {
    async create(
      caller: Caller,
      agentId: string | null,
      request: CreateApiConnectionRequest,
    ) {
      await requireManager(caller, agentId);
      const fields = new Set<number>();
      for (const field of request.fields) {
        if (fields.has(field.field_no))
          throw invalid("duplicate_field", "Each field number must be unique");
        fields.add(field.field_no);
        if (
          field.fake_length != null &&
          field.fake_length < (field.fake_prefix?.length ?? 0) + 14
        ) {
          throw invalid(
            "stand_in_too_short",
            "A stand-in must have at least 14 characters after its prefix",
          );
        }
      }
      const keyed = request.fields.filter(({ value }) => value !== undefined);
      if (keyed.length > 0 && keyed.length < request.fields.length)
        throw invalid(
          "fields_mismatch",
          "A key has a value for every field of the connection",
        );
      const hosts = new Set(
        request.hosts.map(({ host, port }) => `${host}:${port ?? 443}`),
      );
      if (hosts.size !== request.hosts.length)
        throw invalid(
          "duplicate_host",
          "Each host and port pair must be unique",
        );
      return savedValue(
        await store.create(
          caller,
          agentId,
          request,
          apiConnectionRulesOf(request),
        ),
      );
    },

    async update(
      caller: Caller,
      connectionId: string,
      request: UpdateApiConnectionRequest,
    ) {
      await requireManager(caller, null);
      const { methods, pathPatterns } = egressEntryRulesOf(request);
      const seen = request.expected_rules;
      return savedValue(
        await store.setRules(
          caller,
          connectionId,
          {
            ...(request.methods === undefined
              ? {}
              : { methods, followsAllowed: request.methods === null }),
            ...(request.path_patterns === undefined ? {} : { pathPatterns }),
          },
          {
            read: seen && {
              methods: seen.methods,
              pathPatterns: seen.path_patterns,
              followsAllowed: seen.follows_allowed,
            },
          },
        ),
      );
    },

    async putKey(
      caller: Caller,
      agentId: string | null,
      connectionId: string,
      request: PutApiConnectionKeyRequest,
    ) {
      await requireManager(caller, agentId);
      if (
        new Set(request.fields.map(({ field_no }) => field_no)).size !==
        request.fields.length
      ) {
        throw invalid("duplicate_field", "Each field number must be unique");
      }
      return savedValue(
        await store.putKey(caller, agentId, connectionId, request),
      );
    },

    async remove(caller: Caller, agentId: string | null, connectionId: string) {
      await requireManager(caller, agentId);
      return savedValue(await store.remove(caller, agentId, connectionId));
    },

    async list(caller: Caller) {
      await requireManager(caller, null);
      return store.list(caller.ownerId);
    },

    async listForAgent(caller: Caller, agentId: string) {
      await requireManager(caller, agentId);
      const listed = await store.listForAgent({
        workspaceId: caller.ownerId,
        agentId,
        presentTeamOnly: await readsPresentTeamOnly(
          authorization,
          caller,
          "egress_access.read",
        ),
      });
      if (listed === null) throw NOT_FOUND();
      return listed;
    },
  };
}

export type ApiConnectionService = ReturnType<
  typeof createApiConnectionService
>;
