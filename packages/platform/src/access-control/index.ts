// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { decideReach, type SessionReachAct } from "./agent-reach.ts";
export {
  type ApproverCandidate,
  approverRule,
  requesterAt,
} from "./approvers.ts";
export { hiddenFromAudit } from "./audit-text.ts";
export {
  type CallerLimitDimension,
  callerLimitedMessage,
} from "./caller-limit.ts";
export { type ChannelNameGate, channelNamesFor } from "./channel-names.ts";
export {
  consoleSessionRequired,
  consoleUserOf,
} from "./console-session.ts";
export { watchReaderOf } from "./conversation-follow-ups.ts";
export { sentIfMatchOf } from "./if-match.ts";
export type { RoleAction } from "./permission-policy.ts";
export {
  type AgentAuthority,
  type AgentUsageReader,
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  conversationViewerFor,
  deciderKeyOf,
  needsOf,
  type Principal,
  receiptActorOf,
} from "./policy.ts";
export {
  actionsOf,
  agentPrivateError,
  isAgentPrivate,
  permitted,
  readsPresentTeamOnly,
  refusedUnlessUndecided,
  requireAllowed,
  requirePermitted,
  requireSessionRead,
  unlessUnseen,
  wouldAllow,
} from "./require-permitted.ts";
export {
  ACTOR_INACTIVE,
  ADMIN_TERMINATED,
  AuthorizationUndecidedError,
  EXECUTION_REVOKED,
  MANAGING_TEAM_EMPTIED,
  NOT_FOUND,
  OUTRANKED,
  PRIMARY_OWNER,
  SECRET_STORE_OFF,
  SessionServiceError,
  TEAM_HOLDING,
  TEAM_NOT_ALLOWED,
  TEAM_NOT_FOUND,
  TEAM_WITHOUT_MANAGER,
  WORKSPACE_RECLAIMING,
} from "./service-errors.ts";
export { watchViewerOf } from "./watches.ts";
