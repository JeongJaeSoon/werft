import type { ApiKeyRecord } from "@werft-ai/db";
import { API_ROUTE_DECLARATIONS, type ApiOperationId } from "./openapi.ts";

export type ApiKeyKind = ApiKeyRecord["kind"];

const ALL_KEYS = ["personal", "agent", "operator"] as const;
const PERSONAL = ["personal"] as const;

// Which API keys may call which /v1 route, by operationId, in OpenAPI
// declaration order. A declared route missing here is refused to every key
// before its body is read; the path text comes from the declaration.
//
// Rows marked "owner answer pending" keep today's behaviour until the owner
// decides whether the route stays.
export const KEY_ROUTES = {
  getApiRoot: ALL_KEYS,
  getAuthMe: ALL_KEYS,
  createSession: ALL_KEYS,
  listSessions: ALL_KEYS,
  countSessions: ALL_KEYS,
  getSession: ALL_KEYS,
  updateSession: ALL_KEYS,
  getSessionShare: ALL_KEYS,
  getSessionUsage: ALL_KEYS,
  // Owner answer pending: result files read with a key.
  listSessionOutputs: ALL_KEYS,
  downloadSessionOutput: ALL_KEYS,
  listSessionCheckpoints: ALL_KEYS,
  appendSessionMessage: ALL_KEYS,
  listSessionTurns: ALL_KEYS,
  getSessionTurn: ALL_KEYS,
  listSessionTurnToolCalls: ALL_KEYS,
  // Owner answer pending: a key continuing a turn the worker lost.
  continueSessionTurn: ALL_KEYS,
  streamSessionEvents: ALL_KEYS,
  streamConsoleEvents: ALL_KEYS,
  listAnswerablePendingRequests: ALL_KEYS,
  listPendingRequests: ALL_KEYS,
  // Owner answer pending: only an operator key answers a permission request.
  answerPendingRequest: ["operator"],
  createPushRequest: ALL_KEYS,
  listPushRequests: ALL_KEYS,
  getPushRequest: ALL_KEYS,
  openPullRequest: ALL_KEYS,
  commentPullRequest: ALL_KEYS,
  dispatchWorkflow: ALL_KEYS,
  getWorkflowRun: ALL_KEYS,
  rerunWorkflow: ALL_KEYS,
  getSessionGitHubAttribution: ALL_KEYS,
  listSessionGitHubRefusals: ALL_KEYS,
  listSessionOutcomes: ALL_KEYS,
  listSessionAchievements: ALL_KEYS,
  submitPullRequestReview: ALL_KEYS,
  interruptSession: ALL_KEYS,
  pauseSession: ALL_KEYS,
  closeSession: ALL_KEYS,
  terminateSession: ALL_KEYS,
  // Owner answer pending: a key restarting a session without its memory.
  restartSession: ALL_KEYS,
  resumeSession: ALL_KEYS,
  decideSessionRecovery: ALL_KEYS,
  // Owner answer pending: an agent key finding its own agent.
  listAgents: ["agent"],
  listTeams: PERSONAL,
  getTeam: PERSONAL,
  listUsableAgents: ALL_KEYS,
  // Owner answer pending: the SDK's connections.list.
  listConnectionOptions: PERSONAL,
  listAchievementCategories: PERSONAL,
  listAchievementTypes: PERSONAL,
  listAchievementRules: PERSONAL,
  getAchievementJudge: PERSONAL,
  getUsageSummary: ALL_KEYS,
  getUsageOutcomes: ALL_KEYS,
  getUsageAchievements: ALL_KEYS,
  getUsageSeries: ALL_KEYS,
  getUsageBreakdown: ALL_KEYS,
  getUsageTools: ALL_KEYS,
  getUsageToolCalls: ALL_KEYS,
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
