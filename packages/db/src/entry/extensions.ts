import { egressDenialMethodSchema } from "@werft-ai/contracts";
import type { ApiConnectionRequestStore, SecretBox } from "@werft-ai/platform";
import { createPostgresApiConnectionRequestStore } from "../extensions/api-connections/requests.ts";
import type { Database } from "../queries.ts";
import { attemptRestores } from "../sessions/attempt-requesters.ts";
import { keepOwnRefusal } from "../sessions/egress-denials.ts";
import type { SignalTelling } from "../sessions/signal-windows.ts";
import {
  createPostgresWorkspaceMcpEgressStore as createWorkspaceMcpEgressStoreWith,
  sessionPlaceChannelsOf,
  sessionToolsPlaceOf,
} from "../sessions/workspace-mcp-egress.ts";
import { tellMcpRefusal } from "../surface/mcp-refusal-notices.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";

export {
  type EgressRequestEnd,
  endEgressRequests,
} from "../extensions/api-connections/requests.ts";
export { apiConnectionsSection } from "../extensions/api-connections/setting-section.ts";
export * from "../extensions/api-connections/store.ts";
export { githubAppInstalled } from "../extensions/builtin/connected-apps.ts";
export * from "../extensions/builtin/status.ts";
export { createPostgresSkillDefaultInstallStore } from "../extensions/bundles/default-installs.ts";
export * from "../extensions/bundles/extension-bundles.ts";
export { createPostgresMcpAccountAskStore } from "../extensions/mcp/account-asks.ts";
export * from "../extensions/mcp/agent-workspace-mcp.ts";
export { mcpServersSection } from "../extensions/mcp/setting-section.ts";
export * from "../extensions/mcp/workspace-mcp.ts";
export { createPostgresSkillGitSourceStore } from "../extensions/skills/skill-git-sources.ts";
export { createPostgresSkillRepositoryStore } from "../extensions/skills/skill-repositories.ts";
export * from "../sessions/mcp-confirms.ts";
export * from "../sessions/mcp-egress.ts";
export * from "../sessions/tool-calls.ts";
export {
  type SessionPlaceChannel,
  type SessionPlaceParticipation,
  sessionWorkspaceMcpOf,
} from "../sessions/workspace-mcp-egress.ts";
export { sealWorkspaceStamp } from "../sessions/workspace-stamp.ts";
export { createPostgresAccountAskPassStore } from "../surface/account-ask-pass.ts";
export { createPostgresAccountNeedStore } from "../surface/account-needs.ts";
export { createPostgresAccountNoticeStore } from "../surface/account-notices.ts";
export { createPostgresAddressAskStore } from "../surface/address-asks.ts";
export * from "../surface/connection-waits.ts";
export * from "../surface/mcp-connection-impact.ts";
export { createPostgresWebOwnAccountStore } from "../surface/web-own-account.ts";

/** The workspace MCP egress, judging a session's place by its Slack threads. */
export const createPostgresWorkspaceMcpEgressStore = (db: Database) =>
  createWorkspaceMcpEgressStoreWith(
    db,
    slackSessionPlaceParticipation,
    tellMcpRefusal,
  );

/** An API connection's requests. */
export const createPostgresApiConnectionRequests = (
  db: Database,
  secretKey: () => SecretBox,
  logger?: SignalTelling["logger"],
): ApiConnectionRequestStore => ({
  ...createPostgresApiConnectionRequestStore(db, { secretKey }),
  // A refusal goes on the sessions' own list, which only they write.
  async refused({ sessionId, attemptId, turnId }, { method, ...refusal }) {
    await keepOwnRefusal(
      db,
      {
        sessionId,
        attemptId,
        turnId,
        ...refusal,
        // A method a row cannot hold is left out rather than the refusal.
        method: egressDenialMethodSchema.safeParse(method).data,
      },
      { notices: slackSessionThreadNotices, logger },
    );
  },
});

/** The Slack channels a session's answers land in, to ask Slack about. */
export const createPostgresSessionPlaceChannels =
  (db: Database) => (of: Parameters<typeof sessionPlaceChannelsOf>[2]) =>
    sessionPlaceChannelsOf(db, slackSessionPlaceParticipation, of);

/**
 * Whether a session's Slack channels let it use connected tools, and whether
 * an attempt only brings back what the session already held.
 */
export const createPostgresSessionToolsStore = (db: Database) => ({
  placeOf: (of: Parameters<typeof sessionToolsPlaceOf>[2]) =>
    sessionToolsPlaceOf(db, slackSessionPlaceParticipation, of),
  attemptRestores: (attempt: Parameters<typeof attemptRestores>[1]) =>
    attemptRestores(db, attempt),
});
