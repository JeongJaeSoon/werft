import { assemble } from "../wiring/assemble.ts";
import { wireAccess } from "./assembly/access.ts";
import { startAchievements } from "./assembly/achievements.ts";
import { wireAgents } from "./assembly/agents.ts";
import { readInstallation } from "./assembly/catalog.ts";
import { wireCheckpointStorage } from "./assembly/checkpoint-storage.ts";
import { enrollConversationRuntimes } from "./assembly/conversation-runtime.ts";
import { wireConversationTurns } from "./assembly/conversation-turns.ts";
import { wireConversations } from "./assembly/conversations.ts";
import { openDatabases } from "./assembly/databases.ts";
import { serveEgress } from "./assembly/egress-listener.ts";
import { readEnvironment } from "./assembly/environment.ts";
import { wireExtensions } from "./assembly/extensions.ts";
import { wireGitHubApp } from "./assembly/github-app.ts";
import { wireGitHubWorkParts } from "./assembly/github-work.ts";
import { startHandoffs } from "./assembly/handoffs.ts";
import { watchInstallation } from "./assembly/installation.ts";
import { serveInternalApi } from "./assembly/internal-api.ts";
import { startJudgments } from "./assembly/judgments.ts";
import { wirePeople } from "./assembly/people.ts";
import { servePublicApi } from "./assembly/public-api.ts";
import { wireSessionEvents } from "./assembly/session-events.ts";
import { wireSessions } from "./assembly/sessions.ts";
import { wireSettings } from "./assembly/settings.ts";
import { wireSlack } from "./assembly/slack.ts";
import { wirePresses } from "./assembly/slack-presses.ts";
import { startOnceWork } from "./assembly/start-work.ts";
import { stopOnSignals } from "./assembly/stop.ts";
import { wireWerftMcp } from "./assembly/werft-mcp.ts";
import { wireWorkerGateway } from "./assembly/worker-gateway.ts";

// The features in the order they start. A feature's own dependencies go in
// its file under assembly/, never here.
await assemble(Promise.resolve({}))
  .add(readEnvironment)
  .add(openDatabases)
  .add(readInstallation)
  .add(startOnceWork)
  .add(wireCheckpointStorage)
  .add(wireAccess)
  .add(wireGitHubApp)
  .add(wireAgents)
  .add(wireSessions)
  .add(wireSlack)
  .add(wireConversations)
  .add(watchInstallation)
  .add(wireExtensions)
  .add(wireSettings)
  .add(wireGitHubWorkParts)
  .add(startHandoffs)
  .add(startAchievements)
  .add(startJudgments)
  .add(wireWerftMcp)
  .add(wireConversationTurns)
  .add(wireWorkerGateway)
  .add(serveEgress)
  .add(wirePeople)
  .add(wirePresses)
  .add(enrollConversationRuntimes)
  .add(wireSessionEvents)
  .add(servePublicApi)
  .add(serveInternalApi)
  .add(stopOnSignals).ready;
