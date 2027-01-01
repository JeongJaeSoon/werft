// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

// The built-in werft server belongs to this domain (extensions/builtin).
export {
  addressAskPart,
  addressReaderOf,
  type DocumentPlaceReader,
  type EveryTurnToolName,
  errorResult,
  FIND_WORK_TOOL,
  type FindWorkPlace,
  type FoundWork,
  findWorkTool,
  jsonResult,
  LISTED_AT_ONCE,
  listedFrom,
  nextField,
  pageUnread,
  STOP_WORK_TOOL,
  type StatusToolDeps,
  statusTool,
  stopWorkTool,
  THREAD_POST_REQUEST_TOOL,
  toolInputSchema,
  turnToolOf,
  WERFT_MCP_METHODS,
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpTool,
  type WerftMcpToolResult,
  WORK_PAGE_SIZE,
  type WorkFinder,
  type WorkQuery,
  type WorkState,
  werftTool,
} from "./builtin/index.ts";
export { BundleIntegrityError } from "./bundles/bundle-service.ts";
export type { ExtensionRefusal } from "./bundles/resolve.ts";
export type { SecretScanFailure } from "./bundles/secret-scan.ts";
export {
  type AttachedSkill,
  attachedSkills,
} from "./bundles/session-attachments.ts";
export {
  checkAgentExtensions,
  resolveSessionExtensions,
  type SessionExtensionsDeps,
  sessionExtensionsOf,
} from "./bundles/session-extensions.ts";
export {
  chooseMcpAccount,
  type McpAccountPlace,
  type McpChannelGuests,
  ownAccountMode,
} from "./mcp/account-choice.ts";
export {
  decideMcpCall,
  MCP_TOOL_METHODS,
  type McpCallRule,
} from "./mcp/call-decision.ts";
export {
  type DefaultFolderNow,
  type DocumentAccount,
  type DocumentAsk,
  documentPlaceOf,
} from "./mcp/document-place.ts";
export { seenMcpTools, WorkspaceMcpRemoteError } from "./mcp/remote.ts";
export {
  mcpAddressInFile,
  mcpServerNeed,
  workspaceMcpServerShapeProblem,
} from "./mcp/server-shape.ts";
export {
  absentMcpServers,
  attachedMcpServers,
  type SessionAttachment,
  sessionAttachments,
} from "./mcp/session-attachments.ts";
export type { McpSeenTools } from "./mcp/tool-changes.ts";
export type { AbsentDriveReader } from "./ports/account-need-store.ts";
export {
  type InstallationHostsCause,
  installationHostsRefusal,
} from "./ports/installation-hosts.ts";
export type { AddressReader, StatusAsk } from "./ports/status-store.ts";
export {
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "./ports/workspace-mcp-store.ts";
