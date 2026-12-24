import { createPostgresModelCallStore, type Database } from "@werft-ai/db";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createModelCallService,
} from "@werft-ai/platform";

export const wireModelCalls = (deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  catalog: { readonly connections: Readonly<Record<string, unknown>> };
  /** Days added up were not to be trusted, and the calls were read instead. */
  onUnlike: () => void;
}) =>
  createModelCallService({
    authorization: deps.authorization,
    store: createPostgresModelCallStore(deps.db, deps.onUnlike),
    connectionIds: () => Object.keys(deps.catalog.connections),
    traceIds: { turn: turnTraceId, conversationTurn: conversationTurnTraceId },
  });
