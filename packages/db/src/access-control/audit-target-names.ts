import type { AuditEvent } from "@werft-ai/contracts";
import type { SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { servedTitle } from "../conversations/index.ts";
import { repositorySkills } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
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
import { agentReachable } from "./administers.ts";
import { sessionVisibleTo } from "./session-shares.ts";

type Target = AuditEvent["target"];
type Lookup = (
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
  ids: SQL,
) => SQL;

const personOf = ({ userId }: SessionViewer) => ({ userId, keyAgentId: null });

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
    SELECT ${sessions.id} AS id, ${servedTitle("sessions")} AS name
    FROM ${sessions}
    WHERE ${sessions.ownerId} = ${workspaceId}
      AND ${sessions.id} = ANY(${ids})
      AND NOT ${sessionCleanedUp(sessions.id)}
      AND ${sessionVisibleTo(db, viewer)}`,
  agent: (db, workspaceId, viewer, ids) => sql`
    SELECT ${agents.id} AS id, ${agents.name} AS name FROM ${agents}
    WHERE ${agents.workspaceId} = ${workspaceId}::uuid
      AND ${agents.id} = ANY(${ids})
      AND ${agents.deletedAt} IS NULL
      AND ${agentReachable(db, workspaceId, personOf(viewer), agents.id)}`,
  // A routine is its agent's.
  routine: (db, workspaceId, viewer, ids) => sql`
    SELECT ${routines.id} AS id, ${routines.name} AS name FROM ${routines}
    WHERE ${routines.workspaceId} = ${workspaceId}::uuid
      AND ${routines.id} = ANY(${ids})
      AND ${routines.deletedAt} IS NULL
      AND ${agentReachable(db, workspaceId, personOf(viewer), routines.agentId)}`,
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
 * see, so the log does not tell which.
 */
export async function auditTargetNames(
  db: Database,
  workspaceId: string,
  viewer: SessionViewer,
  targets: readonly Target[],
): Promise<(string | null)[]> {
  const byKind = new Map<string, Set<string>>();
  for (const { kind, id } of targets) {
    if (id === null || !UUID.test(id) || !Object.hasOwn(LOOKUPS, kind)) {
      continue;
    }
    const ids = byKind.get(kind) ?? new Set();
    byKind.set(kind, ids.add(id.toLowerCase()));
  }
  const names = new Map<string, string>();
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
        if (name === null) continue;
        if ((ofRepositories?.get(name) ?? "ok") !== "ok") continue;
        names.set(`${kind}:${id}`, name);
      }
    }),
  );
  return targets.map(
    ({ kind, id }) => names.get(`${kind}:${id?.toLowerCase()}`) ?? null,
  );
}
