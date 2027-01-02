import { werftVersionOf } from "@werft-ai/platform";
import { wireAgentStatus, wireWorkFinding } from "../../wiring/agent-status.ts";
import { saidWorkParts, wireWorkStops } from "../../wiring/said-work.ts";
import { wireWebReads } from "../../wiring/web-read.ts";
import { wireWerftMcpServer } from "../../wiring/werft-mcp-stores.ts";
import { wireSlackTurns } from "../../wiring/worker-turns.ts";
import { werftMcpGrantKeyOf } from "../egress/egress-authorizer.ts";
import { packagesMinReleaseAgeDaysOf } from "../packages-config.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Conversations } from "./conversations.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Extensions } from "./extensions.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Handoffs } from "./handoffs.ts";
import type { Installation } from "./installation.ts";
import type { Sessions } from "./sessions.ts";
import type { Slack } from "./slack.ts";

export type WerftMcp = ReturnType<typeof wireWerftMcp>;

export function wireWerftMcp(
  parts: Environment &
    Databases &
    Catalog &
    CheckpointStorage &
    Access &
    GitHubApp &
    Sessions &
    Slack &
    Conversations &
    Installation &
    Extensions &
    Handoffs,
) {
  const {
    slackReads,
    slackBotApi,
    access,
    consoleOrigin,
    checkpoints,
    skillObjects,
    objectStoreUrl,
    installationHosts,
    proxyAddresses,
    db,
    sessionPlace,
    authorization,
    sessionReader,
    installationConfig,
    interrupts,
    channelReads,
    slackLookups,
    slackChannelMembers,
    routineCards,
    handoffs,
    workspaceMcp,
    github,
    tools,
    slackChannelKinds,
    egressAuthorizer,
    secretKey,
    pendingRequests,
  } = parts;
  const slackDeps = {
    ...slackReads,
    slack: slackBotApi,
    access,
    consoleOrigin,
  };
  const slackFiles = wireSlackTurns(
    slackDeps,
    checkpoints.outputs,
    skillObjects,
  );
  const webReads = wireWebReads({
    ...slackReads,
    objectStoreUrl,
    installationHosts,
    proxy: proxyAddresses,
  });
  const werftVersion = werftVersionOf(process.env);
  const asked = { db, consoleOrigin, readers: sessionPlace, authorization };
  const work = wireWorkFinding({ ...asked, events: sessionReader });
  const agentStatus = wireAgentStatus({
    ...asked,
    pendingRequests,
    version: werftVersion,
    objectStoreUrl,
    minReleaseAgeDays: packagesMinReleaseAgeDaysOf(installationConfig),
  });
  const workStops = wireWorkStops({ db, authorization, interrupts });
  const saidWork = saidWorkParts(channelReads, {
    ...slackDeps,
    ...slackLookups,
    ...asked,
    channelMembers: slackChannelMembers,
    cards: routineCards,
    handoffs: handoffs.store,
    stops: workStops,
  });
  const werftMcp = wireWerftMcpServer(
    werftVersion,
    [
      handoffs.tools,
      handoffs.assistantTools,
      work.part,
      ...agentStatus.parts,
      ...saidWork,
    ],
    { ...slackDeps, webPages: webReads.reader, workspaceMcp },
    installationConfig,
    github,
    tools,
    slackChannelKinds,
    slackFiles.tool,
  );
  const werftMcpGrantKey =
    egressAuthorizer === null ? null : werftMcpGrantKeyOf(secretKey);
  return {
    slackFiles,
    webReads,
    work,
    agentStatus,
    workStops,
    werftMcp,
    werftMcpGrantKey,
  };
}
