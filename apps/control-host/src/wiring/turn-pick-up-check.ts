import {
  createDatabaseAgentAuthority,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresLinkedAccountStore,
  createPostgresMentionTurnRetries,
  createPostgresSurfaceBindingStore,
  type Database,
  findLiveRole,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createDmRequesterCheck,
  type TurnPickUpCheck,
} from "@werft-ai/platform";
import { slackBotToken } from "./chat-slack.ts";
import type { SecretStoreSource } from "./slack-api.ts";
import { createMentionRequesterCheck } from "./slack-requester-check.ts";
import { type Param, slackConnectUrl } from "./slack-shared.ts";

/**
 * Judges the message a turn answers as its runtime picks it up, by what its
 * next try is judged by: a mention and a Slack DM by the Slack policy, a web
 * message by the signed-in person's.
 */
export function turnPickUpCheck(deps: {
  db: Database;
  secretKey: Parameters<typeof createPostgresMentionTurnRetries>[1];
  authorization: AuthorizationPolicy;
  appStore: Param<typeof createMentionRequesterCheck>["apps"];
  secrets: SecretStoreSource;
  slack: Param<typeof createMentionRequesterCheck>["slack"];
  consoleOrigin: string | null;
}): TurnPickUpCheck {
  const { db, authorization } = deps;
  const requests = createPostgresMentionTurnRetries(db, deps.secretKey);
  const agents = createPostgresAgentStore(db);
  const mentionRefusal = createMentionRequesterCheck({
    authorization,
    agents: createPostgresAgentIdentityStore(db),
    links: createPostgresLinkedAccountStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
    agentDetails: agents,
    apps: deps.appStore,
    slack: deps.slack,
    botToken: (workspaceId, slackAppId) =>
      slackBotToken(deps.secrets(), workspaceId, slackAppId),
    connectUrl: slackConnectUrl(deps.consoleOrigin),
  });
  const webRefusal = createDmRequesterCheck({
    authorization,
    agents,
    usage: createDatabaseAgentAuthority(db),
    roleOf: (userId, workspaceId) => findLiveRole(db, userId, workspaceId),
  });

  return async (turnId) => {
    const [mention, web] = await Promise.all([
      requests.requestOf(turnId),
      requests.webRequestOf(turnId),
    ]);
    if (mention === "off" || web === "off") return "rollout_off";
    const asked =
      mention !== null && mention !== "moved"
        ? { request: mention, refusal: () => mentionRefusal(mention) }
        : web !== null && web !== "moved"
          ? { request: web, refusal: () => webRefusal(web) }
          : null;
    // Of no message of a person's: woken by its own work, say.
    if (asked === null) return null;
    const { workspaceId, agentId } = asked.request;
    const [status, refusal] = await Promise.all([
      agents.agentStatus(workspaceId, agentId),
      asked.refusal(),
    ]);
    if (status !== "active") return "agent_inactive";
    return typeof refusal === "string" ? refusal : (refusal?.outcome ?? null);
  };
}
