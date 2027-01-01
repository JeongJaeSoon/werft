import { createWorkspaceMcpService } from "@werft-ai/platform";
import { wireSkills } from "../../wiring/skills.ts";
import { wireAgentMcp } from "../../wiring/workspace-mcp.ts";
import type { ApiRouter } from "../app.ts";
import { extensionBundleSource } from "../checkpoints.ts";
import { mcpStoresFor } from "../gateway-wiring.ts";
import {
  privateConnectionAllowsUrl,
  privateConnectionOutbound,
} from "../installation/index.ts";
import { endpointProblem } from "../oidc/provider-http.ts";
import { outboundUnder } from "../outbound-http.ts";
import { registerAgentWorkspaceMcpRoutes } from "../routes/extensions/mcp/agent-mcp.ts";
import { registerPersonalMcpConnectionRoutes } from "../routes/extensions/mcp/personal-mcp-connections.ts";
import {
  workspaceMcpOutbound,
  workspaceMcpPolicy,
  workspaceMcpRedirectUri,
  workspaceMcpServerUrlProblem,
} from "../routes/extensions/mcp/workspace-mcp.ts";
import { registerWorkspaceMcpServerRoutes } from "../routes/extensions/mcp/workspace-mcp-servers.ts";
import { registerSkillRepositoryRoutes } from "../routes/extensions/skills/skill-repositories.ts";
import { registerSkillRoutes } from "../routes/extensions/skills/skills.ts";
import type { Access } from "./access.ts";
import type { CheckpointStorage } from "./checkpoint-storage.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Installation } from "./installation.ts";

export type Extensions = ReturnType<typeof wireExtensions>;

/** The workspace's MCP servers and its skills. */
export function wireExtensions(
  parts: Environment &
    Databases &
    CheckpointStorage &
    Access &
    GitHubApp &
    Installation,
) {
  const {
    db,
    secretKey,
    authorization,
    connectionNetwork,
    installationOwn,
    installationHosts,
    logger,
    consoleOrigin,
    checkpointStorage,
    skillObjects,
    githubAppStore,
    githubAppDirectory,
  } = parts;
  const mcpStores = mcpStoresFor(db, secretKey);
  const workspaceMcp = createWorkspaceMcpService({
    authorization,
    ...mcpStores,
    secretStoreOn: secretKey !== null,
    remote: {
      // A server from before the network column: public rules.
      http: workspaceMcpOutbound(),
      allowsUrl: (url) => endpointProblem(url, workspaceMcpPolicy()) === null,
    },
    serverUrlProblem: workspaceMcpServerUrlProblem,
    // The one judgment a model connection's endpoint has too.
    serverNetwork: connectionNetwork,
    publicRemote: {
      // Judged again on every request: a name registered as public may since
      // answer with one of the installation's own addresses.
      http: outboundUnder({
        plainHttp: "refuse",
        privateHosts: [],
        registeredPublic: { own: installationOwn },
      }),
      allowsUrl: (url) =>
        endpointProblem(url, { plainHttp: "refuse", privateHosts: [] }) ===
        null,
    },
    privateRemote: {
      http: privateConnectionOutbound(installationHosts),
      allowsUrl: privateConnectionAllowsUrl,
    },
    logger: { warn: (message, fields) => logger.warn(message, fields) },
    redirectUriFor: (serverId) =>
      workspaceMcpRedirectUri(consoleOrigin, serverId),
  });
  setInterval(() => void workspaceMcp.revokeDue(), 60_000).unref();
  const agentWorkspaceMcp = wireAgentMcp(db, authorization, mcpStores.store);
  const extensionBundles = extensionBundleSource(checkpointStorage, db);
  const { skills, skillRepositories } = wireSkills({
    db,
    authorization,
    objects: skillObjects,
    appStore: githubAppStore,
    directory: githubAppDirectory,
    logger,
  });
  return {
    mcpStores,
    workspaceMcp,
    agentWorkspaceMcp,
    extensionBundles,
    skills,
    skillRepositories,
  };
}

export function extensionsRoutes(router: ApiRouter, parts: Extensions) {
  const { agentWorkspaceMcp, workspaceMcp, skills, skillRepositories } = parts;
  registerAgentWorkspaceMcpRoutes(router, agentWorkspaceMcp, workspaceMcp);
  registerWorkspaceMcpServerRoutes(router, workspaceMcp);
  registerPersonalMcpConnectionRoutes(router, workspaceMcp);
  if (skills !== undefined) registerSkillRoutes(router, skills);
  if (skillRepositories !== undefined) {
    registerSkillRepositoryRoutes(router, skillRepositories);
  }
}
