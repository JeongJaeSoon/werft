// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export { decideReach, type SessionReachAct } from "./agent-reach.ts";
export {
  type ApproverCandidate,
  approverRule,
  requesterAt,
  turnNoApprover,
} from "./approvers.ts";
export {
  type AttemptRequesterRefusal,
  type AttemptRequesters,
  attemptRequesterRefusal,
  refusedCallActor,
} from "./attempt-requesters.ts";
export { hiddenFromAudit } from "./audit-text.ts";
export {
  type CallerLimitDimension,
  callerLimitedMessage,
} from "./caller-limit.ts";
export {
  type ChannelNameGate,
  type ConversationChannels,
  type SearchedChannels,
  toldChannelsFor,
} from "./channel-names.ts";
export {
  consoleSessionRequired,
  consoleUserOf,
} from "./console-session.ts";
export { watchReaderOf } from "./conversation-follow-ups.ts";
export { sentIfMatchOf } from "./if-match.ts";
export type { ReadingPolicy } from "./one-read.ts";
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
  refusalReasonOf,
  refusedUnlessUndecided,
  requireAllowed,
  requireAllowedUnrecorded,
  requirePermitted,
  requirePermittedOnceConfirmed,
  requireSessionRead,
  unlessUnseen,
  wouldAllow,
  wouldDecide,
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
  reasonCodeOf,
  SECRET_STORE_OFF,
  SESSION_VIEW_ONLY,
  SessionServiceError,
  TEAM_NOT_ALLOWED,
  TEAM_NOT_FOUND,
  TEAM_WITHOUT_MANAGER,
  WORKSPACE_RECLAIMING,
} from "./service-errors.ts";
export {
  type SessionPlaceOf,
  type SessionToolsGate,
  SHARED_TOOLS_ERRORS,
  SharedToolsError,
  type SharedToolsRefusal,
} from "./session-tools.ts";
export {
  type ChannelSwitches,
  type SharedChannelSwitches,
  type SharedChannelUse,
  sharedChannelRefusal,
} from "./shared-channel-use.ts";
export type { ManagingChannels } from "./team-service.ts";
export {
  type ApiConnectionKey,
  type ApiConnectionKeyLevel,
  type ApiConnectionKeyOf,
  type ApiConnections,
  createApiConnections,
  createSecretPlaces,
  type GitHubIdentityLender,
} from "./use/api-connection.ts";
export {
  type GitHubConnectionChoice,
  gitHubConnectionUse,
  onlyGitHubConnection,
  pinnedGitHubConnection,
} from "./use/github-connection.ts";
export {
  createMcpConnectionChoice,
  createMcpConnections,
  type McpConnectionAnswer,
  type McpConnections,
  type UsedMcpConnection,
  usedConnectionMark,
  usedConnectionResult,
} from "./use/mcp-connection.ts";
export {
  type MemoryAudience,
  soleReaderOf,
  UPDATE_NOT_SAVED,
} from "./use/memory-rules.ts";
export { ownAccountStep } from "./use/own-account-ask.ts";
export { watchViewerOf } from "./watches.ts";
