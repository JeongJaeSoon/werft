import { type AgentRelease, releaseModel } from "@werft-ai/contracts";
import {
  agentGitHubSettingsOf,
  type Database,
  githubAppInstalled,
  workspaceRepositoryCeiling,
} from "@werft-ai/db";
import {
  type AgentStore,
  type ReleaseStartRefusal,
  releaseStartable,
  releaseStartRefusal,
  resolveAgentRelease,
  type SessionCatalogView,
  SessionServiceError,
} from "@werft-ai/platform";
import type { SlackServicesStageDeps } from "./slack-api.ts";

type StartRelease = Pick<
  AgentRelease,
  "agent_id" | "connection_id" | "repository_id" | "policy_pins"
> &
  Parameters<typeof releaseModel>[0];

/** Whether a new session could start on `release`, read from the database. */
export async function releaseStartableIn(
  db: Database,
  catalog: SessionCatalogView,
  workspaceId: string,
  release: StartRelease,
): Promise<boolean> {
  return releaseStartable(
    catalog,
    { ...release, model: releaseModel(release) },
    await agentGitHubSettingsOf(db, release.agent_id),
    await workspaceRepositoryCeiling(db, workspaceId),
  );
}

/** What keeps an agent's Slack app from starting work on its active release. */
export const wireActiveReleaseWarning =
  (
    db: Database,
    store: Pick<AgentStore, "get" | "findRelease">,
    catalog: SessionCatalogView,
  ): SlackServicesStageDeps["activeReleaseWarning"] =>
  async (workspaceId, agentId) => {
    const release = (await store.get(workspaceId, agentId))?.active_release;
    if (!release) return { code: "no_active_release" };
    try {
      await resolveAgentRelease({ store, catalog }, workspaceId, release.id);
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        error.code === "RELEASE_SPEC_UNAVAILABLE"
      ) {
        return { code: "release_unavailable", release_id: release.id };
      }
      throw error;
    }
    // Missing and dropped from the catalog take the same fix: a new release.
    return (await releaseStartableIn(db, catalog, workspaceId, release))
      ? null
      : { code: "repository_required", release_id: release.id };
  };

/** Why a new session could not start on `release`, read from the database. */
export async function releaseStartRefusalIn(
  db: Database,
  catalog: SessionCatalogView,
  workspaceId: string,
  release: StartRelease,
): Promise<ReleaseStartRefusal | null> {
  return releaseStartRefusal(
    catalog,
    { ...release, model: releaseModel(release) },
    await agentGitHubSettingsOf(db, release.agent_id),
    await workspaceRepositoryCeiling(db, workspaceId),
    await githubAppInstalled(db, workspaceId),
  );
}
