import { agentDoorOf } from "@werft-ai/db";
import type { ApiRouter } from "../app.ts";
import { refuseUnseenAgents } from "../unseen-agents.ts";
import type { Access } from "./access.ts";
import { achievementsRoutes } from "./achievements.ts";
import { agentsRoutes } from "./agents.ts";
import { conversationRuntimeRoutes } from "./conversation-runtime.ts";
import { conversationsRoutes } from "./conversations.ts";
import type { Databases } from "./databases.ts";
import { egressListenerRoutes } from "./egress-listener.ts";
import { extensionsRoutes } from "./extensions.ts";
import { githubAppRoutes } from "./github-app.ts";
import { githubWorkRoutes, publicGithubWorkRoutes } from "./github-work.ts";
import { handoffsRoutes } from "./handoffs.ts";
import { installationRoutes } from "./installation.ts";
import { peopleRoutes, publicPeopleRoutes } from "./people.ts";
import { sessionEventsRoutes } from "./session-events.ts";
import { sessionsRoutes } from "./sessions.ts";
import { settingsRoutes } from "./settings.ts";
import { publicSlackRoutes, slackRoutes } from "./slack.ts";
import {
  publicSlackPressesRoutes,
  slackPressesRoutes,
} from "./slack-presses.ts";
import { workerGatewayRoutes } from "./worker-gateway.ts";

/** The routes a request reaches without a session or a key. */
export function registerPublicRoutes(
  router: ApiRouter,
  parts: Parameters<typeof publicSlackRoutes>[1] &
    Parameters<typeof publicGithubWorkRoutes>[1] &
    Parameters<typeof publicPeopleRoutes>[1] &
    Parameters<typeof publicSlackPressesRoutes>[1],
) {
  publicSlackRoutes(router, parts);
  publicGithubWorkRoutes(router, parts);
  publicPeopleRoutes(router, parts);
  publicSlackPressesRoutes(router, parts);
}

/** The routes of /v1, each feature's from its own file. */
export function registerRoutes(
  router: ApiRouter,
  parts: Parameters<typeof conversationsRoutes>[1] &
    Parameters<typeof githubAppRoutes>[1] &
    Parameters<typeof agentsRoutes>[1] &
    Parameters<typeof sessionsRoutes>[1] &
    Parameters<typeof slackRoutes>[1] &
    Parameters<typeof installationRoutes>[1] &
    Parameters<typeof extensionsRoutes>[1] &
    Parameters<typeof settingsRoutes>[1] &
    Parameters<typeof githubWorkRoutes>[1] &
    Parameters<typeof handoffsRoutes>[1] &
    Parameters<typeof achievementsRoutes>[1] &
    Parameters<typeof workerGatewayRoutes>[1] &
    Parameters<typeof egressListenerRoutes>[1] &
    Parameters<typeof peopleRoutes>[1] &
    Parameters<typeof slackPressesRoutes>[1] &
    Parameters<typeof conversationRuntimeRoutes>[1] &
    Parameters<typeof sessionEventsRoutes>[1] &
    Databases &
    Access,
) {
  const { authorization, db } = parts;
  refuseUnseenAgents(router, authorization, agentDoorOf(db));
  conversationsRoutes(router, parts);
  githubAppRoutes(router, parts);
  agentsRoutes(router, parts);
  sessionsRoutes(router, parts);
  slackRoutes(router, parts);
  installationRoutes(router, parts);
  extensionsRoutes(router, parts);
  settingsRoutes(router, parts);
  githubWorkRoutes(router, parts);
  handoffsRoutes(router, parts);
  achievementsRoutes(router, parts);
  workerGatewayRoutes(router, parts);
  egressListenerRoutes(router, parts);
  peopleRoutes(router, parts);
  slackPressesRoutes(router, parts);
  conversationRuntimeRoutes(router, parts);
  sessionEventsRoutes(router, parts);
}
