import type { ApiKeyRecord } from "@werft-ai/db";
import { API_ROUTE_DECLARATIONS, type ApiOperationId } from "./openapi.ts";

export type ApiKeyKind = ApiKeyRecord["kind"];

const ALL_KEYS = ["personal", "agent", "operator"] as const;

// Which API keys may call which /v1 route, by operationId, in OpenAPI
// declaration order. A declared route missing here is refused to every key
// before its body is read; the path text comes from the declaration.
export const KEY_ROUTES = {
  getApiRoot: ALL_KEYS,
  getAuthMe: ALL_KEYS,
  createSession: ALL_KEYS,
  listSessions: ["personal", "operator"],
  getSession: ALL_KEYS,
  getSessionUsage: ALL_KEYS,
  listSessionOutputs: ALL_KEYS,
  downloadSessionOutput: ALL_KEYS,
  appendSessionMessage: ALL_KEYS,
  listSessionTurns: ALL_KEYS,
  getSessionTurn: ALL_KEYS,
  continueSessionTurn: ALL_KEYS,
  streamSessionEvents: ALL_KEYS,
  listPendingRequests: ALL_KEYS,
  answerPendingRequest: ["operator"],
  createPushRequest: ALL_KEYS,
  listPushRequests: ALL_KEYS,
  getPushRequest: ALL_KEYS,
  openPullRequest: ALL_KEYS,
  commentPullRequest: ALL_KEYS,
  interruptSession: ALL_KEYS,
  pauseSession: ALL_KEYS,
  closeSession: ALL_KEYS,
  terminateSession: ALL_KEYS,
  restartSession: ALL_KEYS,
  resumeSession: ALL_KEYS,
  decideSessionRecovery: ALL_KEYS,
  listUsableAgents: ALL_KEYS,
  getReceipt: ALL_KEYS,
} as const satisfies Partial<Record<ApiOperationId, readonly ApiKeyKind[]>>;

const KEY_ROUTE_KINDS: Partial<Record<ApiOperationId, readonly ApiKeyKind[]>> =
  KEY_ROUTES;

type Candidate = {
  method: string;
  pattern: RegExp;
  staticSegments: number;
  operationId: ApiOperationId;
};

const CANDIDATES: readonly Candidate[] = API_ROUTE_DECLARATIONS.filter(
  (declaration) => !("auth" in declaration && declaration.auth === "public"),
).map((declaration) => ({
  method: declaration.method.toUpperCase(),
  // Same shape as the scope check: a path parameter is one segment, and
  // `strict: false` routing also serves a trailing slash.
  pattern: new RegExp(`^${declaration.path.replace(/\{\w+\}/g, "[^/]+")}/?$`),
  staticSegments: declaration.path
    .split("/")
    .filter((segment) => segment !== "" && !segment.startsWith("{")).length,
  operationId: declaration.operationId,
}));

/** The declared route this request is, or null for a path nobody declared. */
export function keyRouteOf(
  method: string,
  path: string,
): ApiOperationId | null {
  const verb = (method === "HEAD" ? "GET" : method).toUpperCase();
  let best: Candidate | null = null;
  for (const candidate of CANDIDATES) {
    if (candidate.method !== verb || !candidate.pattern.test(path)) continue;
    // `/v1/sessions/counts` is also `/v1/sessions/{id}`; the literal wins.
    if (best === null || candidate.staticSegments > best.staticSegments) {
      best = candidate;
    }
  }
  return best?.operationId ?? null;
}

/**
 * Whether a key of this kind may reach the route at all. An undeclared path
 * is the router's to answer with a 404.
 */
export function keyMayCall(
  kind: ApiKeyKind,
  method: string,
  path: string,
): boolean {
  const operationId = keyRouteOf(method, path);
  if (operationId === null) return true;
  return KEY_ROUTE_KINDS[operationId]?.includes(kind) === true;
}
