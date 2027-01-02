// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.
export {
  builtinMcpPath,
  type ClaimedMcpServer,
  GITHUB_MCP_ENDPOINT,
  githubMcpBinding,
  repositoryBinding,
  runtimeConfigWithMcp,
  type SessionGitHubMcp,
  type SessionWorkspaceMcp,
  trustedGitHubTools,
  WERFT_MCP_ENDPOINT,
  werftMcpBinding,
  withoutDeniedTools,
  workspaceMcpBinding,
} from "./bindings.ts";
export {
  BILLING_NONE_ENDPOINT_MESSAGE,
  billingFitsEndpoint,
  type CatalogConnection,
  type CatalogConnectionView,
  type CatalogProvider,
  type CatalogProviderConfig,
  type CatalogRepository,
  type CatalogRepositoryConfig,
  type CatalogRepositoryView,
  CONNECTION_ENDPOINT_DEFAULTS,
  type ConnectionNetwork,
  type CredentialRef,
  catalogConnectionsSchema,
  connectionNetworkOf,
  describeConfigError,
  GITHUB_API_BASE,
  githubApiAddress,
  isRegisteredGitHubApp,
  type JudgeProvider,
  REMOVED_CREDENTIAL_FIELDS,
  REMOVED_CREDENTIAL_MESSAGE,
  type RuntimeVersions,
  type SessionCatalog,
  type SessionCatalogView,
  STORED_OWNER_KINDS,
  type StoredOwnerKind,
  sessionCatalogConfigSchema,
} from "./catalog.ts";
export { CONNECTION_KINDS, connectionKindOf } from "./connection-kinds.ts";
export {
  CatalogCredentialError,
  credentialProblem,
  credentialRefOf,
  MIN_CREDENTIAL_BYTES,
  resolveCredential,
  resolveProvider,
  resolveSessionCatalog,
} from "./credentials.ts";
export {
  type EgressUpstream,
  judgeUpstreamOf,
  providerUpstreamOf,
  repositoryUpstreamOf,
} from "./egress-upstreams.ts";
export {
  type AgentMcpToolRules,
  agentToolPermission,
  judgedWorkspaceMcpTools,
  mcpToolDenied,
  NO_AGENT_TOOL_RULES,
  visibleMcpTools,
  type WorkspaceMcpToolBlocker,
  type WorkspaceMcpToolRules,
  workspaceMcpToolPermission,
} from "./mcp-tool-decision.ts";
export { listProviderModels, ModelDiscoveryError } from "./model-discovery.ts";
export {
  type ClaimCatalog,
  claimCatalogOf,
  type InstalledEngine,
  placementRefusal,
  storedRuntimeRuns,
} from "./placement.ts";
export {
  repositoryIdOf,
  repositoryInCeiling,
  type UsableRepository,
  usableRepositories,
} from "./repository-ceiling.ts";
export {
  SMALL_CALL_PATH,
  type SmallCallAnswerSchema,
  type SmallCallMessage,
  smallCallBody,
  smallCallHeaders,
  smallCallText,
  smallCallUrl,
} from "./small-call.ts";
export {
  connectionCalls,
  connectionModels,
  connectionOf,
  runtimeKindOfProvider,
  runtimeVersionAccepted,
} from "./startable.ts";
export type { ToolCatalogs } from "./tool-names.ts";
