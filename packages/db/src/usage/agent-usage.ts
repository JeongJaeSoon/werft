import { type AgentUsageScope, relationHolds } from "@werft-ai/contracts";
import {
  type AgentUsageState,
  type AgentUsageStore,
  decideUsage,
  needsOf,
  type PutAgentUsageResult,
  roleHolds,
  standingOf,
  type UsageFacts,
  type UsageReading,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  liveTeamsOf,
  lockPeople,
  notifyPermissionChange,
  readAgentStanding,
  relationColumns,
} from "../access-control/index.ts";
import { UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentUsage,
  agentUsageTargets,
  memberTeams,
} from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";

// The edit takes rows in this order (see also the list in requester-locks.ts):
// user → membership → agent → agent_usage → manager rows → every team it reads
// (id order) → relation rows → the actor's member rows. A team's archive takes
// agent_usage before the team, so the two meet in that order and one waits for
// the other.

/** Opens the agent to the teams, by the person's hand. */
export async function insertUsageTargets(
  tx: Database,
  by: { workspaceId: string; agentId: string; userId: string },
  teamIds: readonly string[],
): Promise<void> {
  if (teamIds.length === 0) return;
  const { userId: createdBy, ...agent } = by;
  await tx
    .insert(agentUsageTargets)
    .values(teamIds.map((teamId) => ({ ...agent, teamId, createdBy })));
}

type Reader = Pick<Database, "select">;

const EDIT = "agent.usage.manage";
const EDIT_NEEDS = needsOf(EDIT)?.agent ?? "manager";

type Lockable<R> = PromiseLike<R> & {
  for(strength: "share"): PromiseLike<R>;
};

/**
 * Whether `who` may use the agent and who they are to it, as of this read, or
 * as of these locks. One function for both so the policy's answer and the
 * store's re-decision cannot differ. With `lock`, rows are taken FOR SHARE in this order, in one pass and
 * never through another helper: agent → agent_usage → manager rows → every team
 * it reads (id order) → relation rows → the requester's member rows. The caller
 * holds the user, membership, key and session rows already, which come before
 * the agent. A team's archive and an edit of the usage take the agent_usage row
 * first, so each waits for this transaction or is seen by it.
 */
export async function usageOf(
  tx: Reader,
  input: {
    workspaceId: string;
    agentId: string;
    who: {
      userId: string | null;
      role: string | null;
      keyAgentId: string | null;
    };
    lock: boolean;
  },
): Promise<UsageReading> {
  const { workspaceId, agentId, who, lock } = input;
  const run = <R>(query: Lockable<R>): PromiseLike<R> =>
    lock ? query.for("share") : query;
  const [agent] = await run(
    tx
      .select({ ...relationColumns, kind: agents.kind })
      .from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId))),
  );
  if (!agent) return { allowed: false, relation: null };
  // Before it is published an agent is its own people's and the workspace's
  // owners' alone: neither the workspace scope nor a usage team counts.
  const published = agent.activeReleaseId !== null;
  // An agent made by hand without its row reads as the default it would get.
  const [usage] = await run(
    tx
      .select({ scope: agentUsage.scope })
      .from(agentUsage)
      .where(eq(agentUsage.agentId, agentId)),
  );
  const scope: AgentUsageScope = published
    ? ((usage?.scope ?? "workspace") as AgentUsageScope)
    : "private";
  const agentKey =
    who.keyAgentId !== null && who.keyAgentId.toLowerCase() === agentId;
  const facts: UsageFacts = {
    scope,
    agentKey,
    personless: who.userId === null,
    assistant: agent.kind === "assistant",
    workspaceAdmin: roleHolds(who.role, "agent.manage"),
    named: false,
    usageTeams: [],
    teams: [],
  };
  const reading = (): UsageReading => ({
    ...decideUsage(facts),
    relation: standingOf(facts),
  });
  // A public agent is read on too: who is inside it does not follow from use.
  if (agentKey || who.userId === null) return reading();
  const userId = who.userId.toLowerCase();

  // The usage row is held, so its targets cannot move under the read below;
  // the agent row is held too, which its managers' and teams' changes take.
  const targets = (
    await tx
      .select({ teamId: agentUsageTargets.teamId })
      .from(agentUsageTargets)
      .where(eq(agentUsageTargets.agentId, agentId))
  ).flatMap((row) => (row.teamId === null ? [] : [row.teamId]));
  const standing = await readAgentStanding(tx, {
    workspaceId,
    agent,
    userId,
    alsoTeams: targets,
    lock,
  });
  facts.named = standing.named;
  facts.teams = standing.teams;
  facts.usageTeams = published
    ? targets.filter((id) => standing.roleIn.has(id))
    : [];
  return reading();
}

// One statement, so the scope and revision belong to the teams beside them.
async function readState(
  tx: Reader,
  agentId: string,
): Promise<AgentUsageState | null> {
  const rows = await tx
    .select({
      scope: agentUsage.scope,
      revision: agentUsage.revision,
      teamId: memberTeams.id,
      teamName: memberTeams.name,
    })
    .from(agentUsage)
    .leftJoin(
      agentUsageTargets,
      eq(agentUsageTargets.agentId, agentUsage.agentId),
    )
    .leftJoin(memberTeams, eq(memberTeams.id, agentUsageTargets.teamId))
    .where(eq(agentUsage.agentId, agentId))
    .orderBy(asc(memberTeams.name), asc(memberTeams.id));
  const first = rows[0];
  if (!first) return null;
  return {
    scope: first.scope as AgentUsageScope,
    teams: rows.flatMap((row) =>
      row.teamId !== null && row.teamName !== null
        ? [{ id: row.teamId, name: row.teamName }]
        : [],
    ),
    revision: first.revision,
  };
}

/**
 * The tail of an edit's lock order, shared by every edit that needs the
 * agent's `agent.usage.manage` right (usage, caller limits): the rows that
 * make the actor its manager and the teams being `added`, as
 * `readAgentStanding` takes them. The caller holds the agent and agent_usage
 * rows already. Someone whose role holds the right needs no team, so only the
 * added ones are read. Null when the actor no longer manages the agent.
 */
export async function lockEditRight(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    actorUserId: string;
    manager: boolean;
    added: readonly string[];
  },
): Promise<{
  liveTeams: ReadonlySet<string>;
  roleIn: ReadonlyMap<string, string>;
} | null> {
  const { workspaceId, added } = input;
  if (input.manager) {
    const liveTeams = await liveTeamsOf(tx, {
      workspaceId,
      teamIds: added,
      lock: true,
    });
    return { liveTeams, roleIn: new Map<string, string>() };
  }
  const [agent] = await tx
    .select(relationColumns)
    .from(agents)
    .where(eq(agents.id, input.agentId));
  if (!agent) return null;
  const standing = await readAgentStanding(tx, {
    workspaceId,
    agent,
    userId: input.actorUserId,
    alsoTeams: added,
    lock: true,
  });
  return relationHolds("agent", standing.relation, EDIT_NEEDS)
    ? standing
    : null;
}

/**
 * How an edit of an agent's usage or caller limits opens: the actor, the
 * agent row, then the agent_usage row, which every writer of what the agent
 * lists holds.
 */
export async function lockAgentUsageForWrite(
  tx: Database,
  input: {
    workspaceId: string;
    agentId: string;
    actorUserId: string;
  },
): Promise<
  | { outcome: "actor_inactive" | "not_found" }
  | { manager: boolean; usage: typeof agentUsage.$inferSelect }
> {
  const { workspaceId, agentId } = input;
  const people = await lockPeople(tx, workspaceId, [input.actorUserId]);
  const me = people.find((p) => p.userId === input.actorUserId);
  if (!me?.live) return { outcome: "actor_inactive" };
  const manager = roleHolds(me.role, EDIT);

  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)))
    .for("no key update");
  if (!agent) return { outcome: manager ? "not_found" : "actor_inactive" };

  // Every agent has its row; one inserted by hand without it gets it here.
  await tx
    .insert(agentUsage)
    .values({ agentId, workspaceId })
    .onConflictDoNothing();
  const [usage] = await tx
    .select()
    .from(agentUsage)
    .where(eq(agentUsage.agentId, agentId))
    .for("update");
  if (!usage) throw new Error(`agent_usage ${agentId} vanished under a lock`);
  return { manager, usage };
}

async function put(
  db: Database,
  input: Parameters<AgentUsageStore["put"]>[0],
): Promise<PutAgentUsageResult> {
  const { actor } = input;
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  const agentId = input.agentId.toLowerCase();
  const workspaceId = actor.workspaceId;
  if (!input.teamIds.every((id) => UUID.test(id))) {
    return { outcome: "team_not_found" };
  }
  const wanted = [
    ...new Set(input.teamIds.map((id) => id.toLowerCase())),
  ].sort();
  return db.transaction(async (tx) => {
    const locked = await lockAgentUsageForWrite(tx, {
      workspaceId,
      agentId,
      actorUserId: actor.userId,
    });
    if ("outcome" in locked) return locked;
    const { manager, usage } = locked;

    // Whoever writes this agent's targets holds its agent_usage row (this
    // edit, a team's archive), so the list cannot move under the reads below
    // and its own rows need no lock of their own.
    const listed = await tx
      .select({ teamId: agentUsageTargets.teamId })
      .from(agentUsageTargets)
      .where(eq(agentUsageTargets.agentId, agentId));
    const current = listed.flatMap((row) => (row.teamId ? [row.teamId] : []));
    const added = wanted.filter((id) => !current.includes(id));
    const removed = current.filter((id) => !wanted.includes(id));

    const right = await lockEditRight(tx, {
      workspaceId,
      agentId,
      actorUserId: actor.userId,
      manager,
      added,
    });
    if (!right) return { outcome: "actor_inactive" };
    const { liveTeams, roleIn } = right;
    if (usage.revision !== input.ifMatch) {
      return { outcome: "version_mismatch", current: usage.revision };
    }
    if (added.some((id) => !liveTeams.has(id))) {
      return { outcome: "team_not_found" };
    }
    if (!manager && added.some((id) => !roleIn.has(id))) {
      return { outcome: "team_not_allowed" };
    }

    const stored = await readState(tx, agentId);
    if (!stored) throw new Error(`agent_usage ${agentId} vanished in its tx`);
    if (
      stored.scope === input.scope &&
      added.length === 0 &&
      removed.length === 0
    ) {
      return { outcome: "unchanged", usage: stored };
    }

    if (removed.length > 0) {
      await tx
        .delete(agentUsageTargets)
        .where(
          and(
            eq(agentUsageTargets.agentId, agentId),
            inArray(agentUsageTargets.teamId, removed),
          ),
        );
    }
    await insertUsageTargets(
      tx,
      { workspaceId, agentId, userId: actor.userId },
      added,
    );
    await tx
      .update(agentUsage)
      .set({
        scope: input.scope,
        revision: sql`${agentUsage.revision} + 1`,
        updatedBy: actor.userId,
        updatedAt: DB_NOW,
      })
      .where(eq(agentUsage.agentId, agentId));
    const next = await readState(tx, agentId);
    if (!next) throw new Error(`agent_usage ${agentId} vanished in its tx`);
    await writeSucceededReceipt(tx, actor.principal, {
      id: input.receiptId,
      operation: "set_agent_usage",
      resource: { kind: "agent", id: agentId },
      workspaceId,
      result: {
        from: { scope: stored.scope, team_ids: stored.teams.map((t) => t.id) },
        to: { scope: next.scope, team_ids: next.teams.map((t) => t.id) },
        revision: next.revision,
      },
    });
    await notifyPermissionChange(tx, workspaceId);
    return { outcome: "set", usage: next };
  });
}

export function createPostgresAgentUsageStore(db: Database): AgentUsageStore {
  return {
    async get(workspaceId, agentId) {
      if (!UUID.test(workspaceId) || !UUID.test(agentId)) return null;
      const id = agentId.toLowerCase();
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, id)));
      if (!agent) return null;
      // An agent without a row reads as the default it would be given.
      return (
        (await readState(db, id)) ?? {
          scope: "workspace",
          teams: [],
          revision: 1,
        }
      );
    },
    put: (input) => put(db, input),
  };
}
