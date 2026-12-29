import type { ApiKeyRecord } from "@werft-ai/db";
import { API_ROUTE_DECLARATIONS, type ApiOperationId } from "./openapi.ts";

export type ApiKeyKind = ApiKeyRecord["kind"];

const PERSONAL_AND_AGENT = ["personal", "agent"] as const;

// Which API keys may call which /v1 route, by operationId, in OpenAPI
// declaration order. A declared route missing here is refused to every key
// before its body is read; the path text comes from the declaration. No route
// takes an "operator" key: none is issued any more, and the rows left in the
// database are revoked.
export const KEY_ROUTES = {
  getApiRoot: PERSONAL_AND_AGENT,
  getAuthMe: PERSONAL_AND_AGENT,
  createSession: PERSONAL_AND_AGENT,
  listSessions: ["personal"],
  getSession: PERSONAL_AND_AGENT,
  getSessionUsage: PERSONAL_AND_AGENT,
  listSessionOutputs: PERSONAL_AND_AGENT,
  downloadSessionOutput: PERSONAL_AND_AGENT,
  downloadSessionFile: PERSONAL_AND_AGENT,
  appendSessionMessage: PERSONAL_AND_AGENT,
  listSessionTurns: PERSONAL_AND_AGENT,
  // The new session is a person's own: an agent's key stands for none.
  carrySession: ["personal"],
  previewSessionCarry: ["personal"],
  listCarriedTurns: PERSONAL_AND_AGENT,
  getSessionTurn: PERSONAL_AND_AGENT,
  continueSessionTurn: PERSONAL_AND_AGENT,
  streamSessionEvents: PERSONAL_AND_AGENT,
  listPendingRequests: PERSONAL_AND_AGENT,
  listSessionPushes: PERSONAL_AND_AGENT,
  listPullRequests: PERSONAL_AND_AGENT,
  openPullRequest: PERSONAL_AND_AGENT,
  updatePullRequest: PERSONAL_AND_AGENT,
  commentPullRequest: PERSONAL_AND_AGENT,
  interruptSession: PERSONAL_AND_AGENT,
  pauseSession: PERSONAL_AND_AGENT,
  closeSession: PERSONAL_AND_AGENT,
  terminateSession: PERSONAL_AND_AGENT,
  restartSession: PERSONAL_AND_AGENT,
  resumeSession: PERSONAL_AND_AGENT,
  decideSessionRecovery: PERSONAL_AND_AGENT,
  listUsableAgents: PERSONAL_AND_AGENT,
  getReceipt: PERSONAL_AND_AGENT,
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
