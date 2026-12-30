import type { RelationTo } from "@werft-ai/contracts";
import type { AgentAuthority, AgentUsageReader } from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessionLinks,
  sessions,
  surfaceBindings,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { usageOf as usageDecisionOf } from "../usage/index.ts";
import { agentRelationOf, agentUsable, teamRelationOf } from "./relations.ts";

/** The agent of each of the rows `question` finds by `asked.id` in `asked.workspace_id`. */
const agentOfEach = (question: SQL) =>
  readEach(async (db, asked: [workspaceId: string, id: string][]) =>
    (
      await rowsOfEach<{ agent_id: string }>(
        db,
        {
          workspace_id: ["uuid", asked.map(([workspace]) => workspace)],
          id: ["uuid", asked.map(([, id]) => id)],
        },
        question,
      )
    ).map(([row]) => row?.agent_id ?? null),
  );

/** A deleted agent is no agent, though its sessions still name it. */
const liveAgent = agentOfEach(sql`
  SELECT ${agents.id} AS agent_id FROM ${agents}
  WHERE ${agents.id} = asked.id AND ${agents.workspaceId} = asked.workspace_id
    AND ${notDeleted(agents)}`);

const agentOfSession = agentOfEach(sql`
  SELECT r.agent_id FROM ${sessions} s
  JOIN ${agentReleases} r ON r.id = s.agent_release_id
  JOIN ${agents} a ON a.id = r.agent_id AND a.workspace_id = asked.workspace_id
  WHERE s.id = asked.id AND s.owner_id = asked.workspace_id::text`);

const agentOfBinding = agentOfEach(sql`
  SELECT b.agent_id FROM ${surfaceBindings} b
  WHERE b.id = asked.id AND b.workspace_id = asked.workspace_id
    AND b.revoked_at IS NULL`);

const relationOf = readEach(
  async (db, asked: [workspaceId: string, agentId: string, userId: string][]) =>
    (
      await rowsOfEach<{ relation: RelationTo<"agent"> | null }>(
        db,
        {
          workspace_id: ["uuid", asked.map(([workspace]) => workspace)],
          agent_id: ["uuid", asked.map(([, agent]) => agent)],
          user_id: ["uuid", asked.map(([, , user]) => user)],
        },
        sql`SELECT ${agentRelationOf(
          db,
          sql`asked.workspace_id`,
          sql`asked.user_id`,
          sql`asked.agent_id`,
        )} AS relation
          FROM ${agents} WHERE ${agents.id} = asked.agent_id
            AND ${agents.workspaceId} = asked.workspace_id`,
      )
    ).map(([row]) => row?.relation ?? null),
);

/** The agents a person may use, or with none those open to the workspace. */
const usableByPerson = readEach(
  async (db, asked: [workspaceId: string, userId: string | null][]) =>
    (
      await rowsOfEach<{ id: string }>(
        db,
        {
          workspace_id: ["uuid", asked.map(([workspace]) => workspace)],
          user_id: ["uuid", asked.map(([, user]) => user)],
        },
        sql`SELECT ${agents.id} FROM ${agents}
          WHERE ${agents.workspaceId} = asked.workspace_id
            AND ${agentUsable(
              db,
              sql`asked.workspace_id`,
              { userId: sql`asked.user_id`, keyAgentId: null },
              agents.id,
            )}`,
      )
    ).map((rows) => rows.map(({ id }) => id)),
);

export function createDatabaseAgentAuthority(
  db: Database,
): Omit<AgentAuthority, "usageOf"> & { usageOf: AgentUsageReader } {
  return {
    async agentOf(workspaceId, resource) {
      // A malformed id would reach a uuid column as a 22P02.
      if (!UUID.test(resource.id) || !UUID.test(workspaceId)) return null;
      const id = resource.id.toLowerCase();
      if (resource.kind === "agent") {
        return liveAgent(db, workspaceId, id);
      }
      if (resource.kind === "session") {
        // A session belongs to the agent of the release it was pinned to.
        return agentOfSession(db, workspaceId, id);
      }
      if (resource.kind === "surface_binding") {
        // A revoked binding speaks for no agent any more.
        return agentOfBinding(db, workspaceId, id);
      }
      if (resource.kind === "session_link") {
        const [row] = await db
          .select({ agentId: sessionLinks.agentId })
          .from(sessionLinks)
          .where(
            and(
              eq(sessionLinks.id, id),
              eq(sessionLinks.workspaceId, workspaceId),
              isNull(sessionLinks.revokedAt),
            ),
          )
          .limit(1);
        return row?.agentId ?? null;
      }
      return null;
    },

    async agentOfRelease(workspaceId, releaseId) {
      if (!UUID.test(workspaceId)) return null;
      const [row] = await db
        .select({ agentId: agentReleases.agentId })
        .from(agentReleases)
        .innerJoin(
          agents,
          and(
            eq(agents.id, agentReleases.agentId),
            eq(agents.workspaceId, workspaceId),
          ),
        )
        .where(eq(agentReleases.id, releaseId))
        .limit(1);
      return row?.agentId ?? null;
    },

    async relationTo(workspaceId, agentId, userId) {
      if (![workspaceId, agentId, userId].every((v) => UUID.test(v))) {
        return null;
      }
      return relationOf(db, workspaceId, agentId, userId);
    },

    async relationToTeam(workspaceId, teamId, userId) {
      if (![workspaceId, teamId, userId].every((v) => UUID.test(v))) {
        return null;
      }
      return teamRelationOf(db, workspaceId, teamId, userId);
    },

    async usageOf(workspaceId, agentId, who) {
      if (![workspaceId, agentId].every((v) => UUID.test(v))) {
        return { allowed: false, relation: null };
      }
      return usageDecisionOf(db, {
        workspaceId,
        agentId: agentId.toLowerCase(),
        who,
        lock: false,
      });
    },

    async usableAgents(workspaceId, who) {
      if (!UUID.test(workspaceId)) return [];
      // No two people are behind one agent's key, so a read asks that once.
      if (who.keyAgentId === null) {
        const { userId } = who;
        const person = userId !== null && UUID.test(userId) ? userId : null;
        return usableByPerson(db, workspaceId, person);
      }
      const rows = await db
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            agentUsable(db, workspaceId, who, agents.id),
          ),
        );
      return rows.map((row) => row.id);
    },
  };
}
