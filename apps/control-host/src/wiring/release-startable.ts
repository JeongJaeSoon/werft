import { type AgentRelease, releaseModel } from "@werft-ai/contracts";
import {
  agentGitHubSettingsOf,
  type Database,
  githubAppInstalled,
  workspaceRepositoryCeiling,
} from "@werft-ai/db";
import {
  type ReleaseStartRefusal,
  releaseStartable,
  releaseStartRefusal,
  type SessionCatalogView,
} from "@werft-ai/platform";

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
