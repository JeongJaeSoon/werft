import type {
  CreateApiConnectionRequest,
  PutApiConnectionKeyRequest,
  PutApiConnectionKeyResponse,
} from "@werft-ai/contracts";
import {
  ACTOR_INACTIVE,
  type AuthorizationPolicy,
  type Caller,
  consoleSessionRequired,
  consoleUserOf,
  NOT_FOUND,
  OUTRANKED,
  requirePermitted,
  SECRET_STORE_OFF,
  SessionServiceError,
} from "../../access-control/index.ts";
import {
  type EgressEntryRules,
  egressEntryRulesOf,
} from "../../workers/egress-entry-rules.ts";

type Refusal =
  | "actor_inactive"
  | "outranked"
  | "not_found"
  | "secret_store_off";
type Result<T, Fault extends string = never> =
  | { saved: T }
  | { refused: Refusal | Fault };

export interface ApiConnectionStore {
  create(
    caller: Caller,
    request: CreateApiConnectionRequest,
    rules: EgressEntryRules,
  ): Promise<
    Result<{ id: string }, "name_taken" | "env_name_taken" | "env_name_refused">
  >;
  putKey(
    caller: Caller,
    connectionId: string,
    request: PutApiConnectionKeyRequest,
  ): Promise<
    Result<
      PutApiConnectionKeyResponse,
      "subject_not_taken" | "fields_mismatch" | "invalid_value"
    >
  >;
  setEnabled(
    caller: Caller,
    connectionId: string,
    agentId: string,
    enabled: boolean,
  ): Promise<Result<{ enabled: boolean }>>;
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

/** Manages credentials from an administrator's signed-in console session. */
export function createApiConnectionService(deps: {
  authorization: AuthorizationPolicy;
  store: ApiConnectionStore;
}) {
  const { authorization, store } = deps;
  async function requireManager(caller: Caller) {
    await requirePermitted(authorization, caller, "api_connection.manage", {
      kind: "workspace",
      id: caller.ownerId,
    });
    if (consoleUserOf(caller) === null)
      throw consoleSessionRequired(
        "API connections are managed from a signed-in console session",
      );
  }

  return {
    async create(caller: Caller, request: CreateApiConnectionRequest) {
      await requireManager(caller);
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
      const hosts = new Set(
        request.hosts.map(({ host, port }) => `${host}:${port ?? 443}`),
      );
      if (hosts.size !== request.hosts.length)
        throw invalid(
          "duplicate_host",
          "Each host and port pair must be unique",
        );
      return savedValue(
        await store.create(caller, request, egressEntryRulesOf(request)),
      );
    },

    async putKey(
      caller: Caller,
      connectionId: string,
      request: PutApiConnectionKeyRequest,
    ) {
      await requireManager(caller);
      if (
        new Set(request.fields.map(({ field_no }) => field_no)).size !==
        request.fields.length
      ) {
        throw invalid("duplicate_field", "Each field number must be unique");
      }
      return savedValue(await store.putKey(caller, connectionId, request));
    },

    async setEnabled(
      caller: Caller,
      connectionId: string,
      agentId: string,
      enabled: boolean,
    ) {
      await requireManager(caller);
      return savedValue(
        await store.setEnabled(caller, connectionId, agentId, enabled),
      );
    },
  };
}

export type ApiConnectionService = ReturnType<
  typeof createApiConnectionService
>;
