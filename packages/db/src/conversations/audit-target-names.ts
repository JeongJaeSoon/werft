import type { AuditEvent } from "@werft-ai/contracts";
import type { AuditTargetName, SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  agentsNamedInSessions,
  sessionVisibleTo,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { repositorySkills } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  extensionBundles,
  memberships,
  memberTeams,
  routines,
  sessions,
  users,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { servedTitle } from "./deleted-sources.ts";

type Target = AuditEvent["target"];
type Lookup = (
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
  ids: SQL,
) => SQL;

// The agent each target of these kinds is, or is of. Who is not told of the
// agent is told neither the target's id nor its name.
const AGENTS: Readonly<Record<string, (ids: SQL) => SQL>> = {
  agent: (ids) => sql`
    SELECT ${agents.id} AS id, ${agents.id} AS agent_id FROM ${agents}
    WHERE ${agents.id} = ANY(${ids})`,
  routine: (ids) => sql`
    SELECT ${routines.id} AS id, ${routines.agentId} AS agent_id
    FROM ${routines} WHERE ${routines.id} = ANY(${ids})`,
  session: (ids) => sql`
    SELECT ${sessions.id} AS id, ${agentReleases.agentId} AS agent_id
    FROM ${sessions}
    JOIN ${agentReleases} ON ${agentReleases.id} = ${sessions.agentReleaseId}
    WHERE ${sessions.id} = ANY(${ids})`,
};

// Each kind's names, each held to the decision that shows the name elsewhere:
// a workspace's people, teams, MCP servers and skills are listed to every
// member. A kind not here has no name of its own.
const LOOKUPS: Readonly<Record<string, Lookup>> = {
  workspace: (_db, workspaceId, _viewer, ids) => sql`
    SELECT id, name FROM ${workspaces}
    WHERE id = ${workspaceId}::uuid AND id = ANY(${ids})`,
  // As GET /v1/audit/actors: who reads the log reads its people's names.
  user: (_db, workspaceId, _viewer, ids) => sql`
    SELECT ${users.id} AS id, ${users.displayName} AS name FROM ${users}
    JOIN ${memberships} ON ${memberships.userId} = ${users.id}
    WHERE ${memberships.workspaceId} = ${workspaceId}::uuid
      AND ${users.id} = ANY(${ids})`,
  session: (db, workspaceId, viewer, ids) => sql`
    SELECT ${sessions.id} AS id, ${servedTitle("sessions", { db, viewer })} AS name
    FROM ${sessions}
    WHERE ${sessions.ownerId} = ${workspaceId}
      AND ${sessions.id} = ANY(${ids})
      AND NOT ${sessionCleanedUp(sessions.id)}
      AND ${sessionVisibleTo(db, viewer)}`,
  agent: (_db, workspaceId, _viewer, ids) => sql`
    SELECT ${agents.id} AS id, ${agents.name} AS name FROM ${agents}
    WHERE ${agents.workspaceId} = ${workspaceId}::uuid
      AND ${agents.id} = ANY(${ids})
      AND ${agents.deletedAt} IS NULL`,
  routine: (_db, workspaceId, viewer, ids) => sql`
    SELECT ${routines.id} AS id, ${routines.name} AS name FROM ${routines}
    WHERE ${routines.workspaceId} = ${workspaceId}::uuid
      AND ${routines.id} = ANY(${ids})
      ${viewer.guest ? sql`AND ${routines.toldUpdates} IS NULL` : sql``}
      AND ${routines.deletedAt} IS NULL`,
  team: (_db, workspaceId, _viewer, ids) => sql`
    SELECT id, name FROM ${memberTeams}
    WHERE workspace_id = ${workspaceId}::uuid
      AND id = ANY(${ids}) AND archived_at IS NULL`,
  mcp_server: (_db, workspaceId, _viewer, ids) => sql`
    SELECT id, name FROM ${workspaceMcpServers}
    WHERE workspace_id = ${workspaceId}::uuid AND id = ANY(${ids})`,
  extension_bundle: (_db, workspaceId, _viewer, ids) => sql`
    SELECT id, name FROM ${extensionBundles}
    WHERE workspace_id = ${workspaceId}::uuid
      AND id = ANY(${ids}) AND archived_at IS NULL`,
};

/**
 * The targets' names as they are now, in the targets' order. Null is one
 * answer for a target that is gone, was never there or is not the viewer's to
 * see, so the log does not tell which. `hidden` is one of an agent the viewer
 * is not told of, and `seen` a session they see, titled or not.
 */
export async function auditTargetNames(
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
  targets: readonly Target[],
): Promise<AuditTargetName[]> {
  const byKind = new Map<string, Set<string>>();
  for (const { kind, id } of targets) {
    if (id === null || !UUID.test(id) || !Object.hasOwn(LOOKUPS, kind)) {
      continue;
    }
    const ids = byKind.get(kind) ?? new Set();
    byKind.set(kind, ids.add(id.toLowerCase()));
  }
  const names = new Map<string, string>();
  const agentOf = new Map<string, string>();
  const seen = new Set<string>();
  await Promise.all(
    [...byKind].map(async ([kind, ids]) => {
      const lookup = LOOKUPS[kind];
      if (!lookup) return;
      const list = sql`${`{${[...ids].join(",")}}`}::uuid[]`;
      const rows = rowsOf<{ id: string; name: string | null }>(
        await db.execute(lookup(db, workspaceId, viewer, list)),
      );
      // The members' list leaves out a skill whose repository is switched off
      // or removed.
      const ofRepositories =
        kind === "extension_bundle"
          ? await repositorySkills(db, workspaceId)
          : undefined;
      for (const { id, name } of rows) {
        if (kind === "session") seen.add(`${kind}:${id}`);
        if (name === null) continue;
        if ((ofRepositories?.get(name) ?? "ok") !== "ok") continue;
        names.set(`${kind}:${id}`, name);
      }
      const ofAgents = AGENTS[kind];
      if (!ofAgents) return;
      for (const row of rowsOf<{ id: string; agent_id: string }>(
        await db.execute(ofAgents(list)),
      )) {
        agentOf.set(`${kind}:${row.id}`, row.agent_id);
      }
    }),
  );
  const told = await agentsNamedInSessions(db, viewer, [...agentOf.values()]);
  return targets.map(({ kind, id }) => {
    const target = `${kind}:${id?.toLowerCase()}`;
    const agentId = agentOf.get(target);
    const hidden = agentId !== undefined && !told.has(agentId);
    return {
      name: hidden ? null : (names.get(target) ?? null),
      hidden,
      ...(!hidden && seen.has(target) && { seen: true as const }),
    };
  });
}
