import { type SessionExtension, specSourceSchema } from "@werft-ai/contracts";
import {
  LEGACY_CONFIG_TOKEN,
  pluginNamesApart,
  ranConfigWithAttachments,
  sessionRuntimeConfig,
  type WorkerBinding,
  withEarlierConfig,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { builtinToolsDenyOf } from "../access-control/index.ts";
import { pinnedPluginSourcesOf, skillPlacesOf } from "../extensions/index.ts";
import { sessionGitHubMcpOf } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { sessionRepositoryOf } from "./session-repository.ts";
import { threadAttachedOf } from "./thread-attachment.ts";
import { sessionWorkspaceMcpOf } from "./workspace-mcp-egress.ts";

/**
 * What `sessions.legacy_runtime_configs` holds once the session is pinned to
 * another release: the config it runs now, as a claim builds it with its
 * skills and MCP servers, ahead of the ones kept before. Read before the pin
 * is written over, in the same transaction. A spec that no longer parses
 * keeps what the row held. The one place a session's configs are gathered
 * for the checkpoints made under them, whoever restores those.
 */
export async function earlierConfigs(
  tx: Database,
  sessionId: string,
): Promise<unknown> {
  const [held] = await tx
    .select({
      id: sessions.id,
      specSource: sessions.specSource,
      platformPrompt: sessions.platformPrompt,
      repositoryMode: sessions.repositoryMode,
      repositoryId: sessions.repositoryId,
      repoUrl: sessions.repoUrl,
      branch: sessions.branch,
      legacy: sessions.legacyRuntimeConfigs,
      callerLimit: sessions.callerLimit,
      agentReleaseId: sessions.agentReleaseId,
      workspaceId: sessions.workspaceId,
      workspaceMcpStart: sessions.workspaceMcpStart,
      githubPolicySource: sessions.githubPolicySource,
      extensions: sessions.extensions,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (held === undefined) return null;
  const source = specSourceSchema.safeParse(held.specSource);
  if (!source.success) return held.legacy ?? null;
  // What a claim's binding holds of the row, read the way the claim reads
  // it. The limit is pinned again at each turn boundary and read here before
  // that write, so a checkpoint was digested over the list its turn began with.
  // With the servers of the release it holds, read before the pin moves: a
  // server's binding names the release, and the tools are what that release
  // leaves. Not rebuilt later from the release's id, since a workspace server
  // changed or deleted by then would give another list. So with its skills.
  const ran = ranConfigWithAttachments(
    sessionRuntimeConfig(
      {
        spec: source.data,
        platformPrompt: held.platformPrompt,
        repository: sessionRepositoryOf(held),
        callerToolsDeny: builtinToolsDenyOf(held.callerLimit),
        threadAttached: await threadAttachedOf(tx, held.id),
      },
      LEGACY_CONFIG_TOKEN,
    ),
    {
      workspaceMcp: await sessionWorkspaceMcpOf(tx, held),
      githubMcp: await sessionGitHubMcpOf(tx, held),
      ...(await claimedExtensionsOfSession(tx, held)),
    },
  );
  // A digest scheme 1 checkpoint hashed the mode the spec recorded, which a
  // claim no longer runs; it is kept next to the one the session runs.
  const recorded = source.data.permission_mode;
  const kept =
    recorded === ran.permission_mode
      ? held.legacy
      : withEarlierConfig(held.legacy, { ...ran, permission_mode: recorded });
  return withEarlierConfig(kept, ran);
}

// A row from before extensions holds null; one created with none holds `[]`.
export function pinnedExtensionsOf(
  session: Pick<SessionRow, "extensions">,
): SessionExtension[] {
  return (session.extensions as SessionExtension[] | null) ?? [];
}

/**
 * The plugin names the engine is given apart from the stored ones, worked out
 * again from the versions the session pinned: their rows are never updated,
 * so every claim gives the names its create receipt recorded.
 */
export async function extensionPluginNamesOf(
  tx: Database,
  session: Pick<SessionRow, "extensions">,
): Promise<Map<string, string>> {
  const pinned = pinnedExtensionsOf(session);
  if (pinned.length < 2) return new Map();
  const byId = await pinnedPluginSourcesOf(
    tx,
    pinned.map((pin) => pin.bundle_id),
  );
  return pluginNamesApart(
    pinned.map((pin) => {
      const row = byId.get(pin.bundle_id);
      // Versions are never deleted: a missing one is a broken row, and a
      // name worked out without it could differ from the receipt's.
      if (row === undefined) {
        throw new Error(
          `session pins extension bundle ${pin.bundle_id}, which has no row`,
        );
      }
      return { name: pin.name, ...row };
    }),
  );
}

/** The skills the session pinned, as its claim's binding holds them. */
export async function claimedExtensionsOfSession(
  tx: Database,
  session: Pick<SessionRow, "extensions">,
): Promise<Pick<WorkerBinding, "extensions" | "registeredSkills">> {
  const pinned = pinnedExtensionsOf(session);
  if (pinned.length === 0) return {};
  const apart = await extensionPluginNamesOf(tx, session);
  return {
    registeredSkills: await skillPlacesOf(
      tx,
      pinned.map((pin) => pin.bundle_id),
    ),
    extensions: pinned.map((pin) => {
      const pluginName = apart.get(pin.name);
      return pluginName === undefined ? pin : { ...pin, pluginName };
    }),
  };
}
