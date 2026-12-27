import { describe, expect, test } from "bun:test";
import {
  type AgentGitHubSettingsRow,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type RepositoryCeiling,
} from "@werft-ai/contracts";
import type { AgentRecord } from "@werft-ai/platform";
import { wireGitHubAgentContext } from "./github-agent-context.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const PIN = {
  repositories: ["app"],
  features: { ...GITHUB_FEATURES_NONE },
  actions_allow: [],
};
const ROW: AgentGitHubSettingsRow = {
  repositories: ["app", "docs"],
  pushApproval: false,
  features: { ...GITHUB_FEATURES_NONE, workflows: true },
  actionsAllow: [],
  startRepositoryId: null,
  pushAttached: null,
  revision: 2,
  updatedBy: crypto.randomUUID(),
};
const CEILING: RepositoryCeiling = {
  repository_ids: ["app"],
  github_app_repositories: "listed",
};

function wired(
  options: {
    enabled?: boolean | null;
    agent?: boolean;
    settings?: AgentGitHubSettingsRow | null;
    pin?: unknown;
  } = {},
) {
  return wireGitHubAgentContext({
    agents: {
      get: async (workspaceId, agentId) =>
        options.agent === false ||
        workspaceId !== WORKSPACE ||
        agentId !== AGENT
          ? null
          : ({
              active_settings:
                options.pin === undefined
                  ? null
                  : { policy_pins: { github: options.pin } },
            } as unknown as AgentRecord),
    },
    store: {
      enabled: async (workspaceId, agentId) =>
        workspaceId !== WORKSPACE || agentId !== AGENT
          ? null
          : options.enabled === undefined
            ? true
            : options.enabled,
      settings: async () =>
        options.settings === undefined ? ROW : options.settings,
      repositoryCeiling: async (workspaceId) =>
        workspaceId === WORKSPACE ? CEILING : null,
    },
    githubSettings: {
      get: async () => ({ ceiling: GITHUB_CEILING_NONE, revision: 4 }),
    },
  });
}

describe("wireGitHubAgentContext", () => {
  test("reads the switch, the agent's row, the active release's pin and the workspace's settings", async () => {
    expect(
      await wired({ enabled: false, pin: PIN }).agentContext(WORKSPACE, AGENT),
    ).toEqual({
      githubEnabled: false,
      settings: ROW,
      releasePin: PIN,
      ceiling: GITHUB_CEILING_NONE,
      ceilingRevision: 4,
      repositoryCeiling: CEILING,
    });
  });

  test("an agent with no row carries its release's pin, so the gate judges on it", async () => {
    const context = await wired({ settings: null, pin: PIN }).agentContext(
      WORKSPACE,
      AGENT,
    );
    expect(context?.settings).toBeNull();
    expect(context?.releasePin).toEqual(PIN);
  });

  test("an agent the workspace does not hold is null", async () => {
    expect(await wired().agentContext(crypto.randomUUID(), AGENT)).toBeNull();
    expect(
      await wired({ agent: false }).agentContext(WORKSPACE, AGENT),
    ).toBeNull();
  });
});
