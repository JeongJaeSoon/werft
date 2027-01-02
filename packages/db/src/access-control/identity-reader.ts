import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import type { IdentityReader } from "@werft-ai/platform";
import {
  and,
  arrayContains,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  agentTeamChanges,
  apiKeys,
  linkedAccounts,
  memberships,
  routineRuns,
  routines,
  users,
} from "../schema.ts";
import {
  apiKeyRecordOf,
  liveApiKey,
  selectLiveApiKey,
} from "./api-key-records.ts";
import { isPrimaryOwner } from "./people-locks.ts";
export const findLiveRole = readEach(
  async (
    db,
    asked: [userId: string, workspaceId: string][],
  ): Promise<(WorkspaceRole | null)[]> => {
    const rows = await db
      .select({
        userId: memberships.userId,
        workspaceId: memberships.workspaceId,
        role: memberships.role,
      })
      .from(users)
      .innerJoin(
        memberships,
        and(eq(memberships.userId, users.id), isNull(memberships.disabledAt)),
      )
      .where(
        and(
          inArray(users.id, [...new Set(asked.map(([user]) => user))]),
          inArray(memberships.workspaceId, [
            ...new Set(asked.map(([, workspace]) => workspace)),
          ]),
          isNull(users.disabledAt),
        ),
      );
    const roles = new Map(
      rows.map((row) => [`${row.userId} ${row.workspaceId}`, row.role]),
    );
    return asked.map(
      (one) =>
        (roles.get(one.join(" ").toLowerCase()) as WorkspaceRole | undefined) ??
        null,
    );
  },
);

/** Whether the live agent answers `botUserId`'s mentions now. */
export async function agentAllowsSlackBot(
  db: Database,
  workspaceId: string,
  agentId: string,
  botUserId: string,
): Promise<boolean> {
  if (!UUID.test(agentId)) return false;
  const [row] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        eq(agents.id, agentId.toLowerCase()),
        ne(agents.status, "archived"),
        arrayContains(agents.slackAllowedBotUserIds, [botUserId]),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether a routine's row lets its run act now: it is on, or it is paused and
 * a run a person started is open. One started before the agent's managing team
 * last changed acts no more, as that change stops the runs of those on.
 */
export const routineRunsNow = (db: Database) =>
  or(
    eq(routines.state, "on"),
    and(
      eq(routines.state, "paused"),
      exists(
        db
          .select({ id: routineRuns.id })
          .from(routineRuns)
          .where(
            and(
              eq(routineRuns.routineId, routines.id),
              eq(routineRuns.state, "open"),
              routineRuns.manual,
              notExists(
                db
                  .select({ id: agentTeamChanges.agentId })
                  .from(agentTeamChanges)
                  .where(
                    and(
                      eq(agentTeamChanges.agentId, routines.agentId),
                      gte(agentTeamChanges.changedAt, routineRuns.createdAt),
                    ),
                  ),
              ),
            ),
          ),
      ),
    ),
  );

/**
 * The routine whose run may act now, as `agentId`'s in the workspace, posting
 * through the install that speaks for it: the channel it posts in, or null
 * when it is not. One that runs in a team's talk posts through no install: it
 * is its own, and has no channel. With `lock` its row is share-locked: a stop that commits
 * later waits for the caller's transaction, and one that committed earlier is
 * seen.
 */
export async function routineOnFor(
  db: Database,
  run: {
    workspaceId: string;
    installationId: string;
    agentId: string;
    routineId: string;
  },
  lock = false,
): Promise<{ channelId: string | null } | null> {
  if (
    !UUID.test(run.installationId) ||
    !UUID.test(run.agentId) ||
    !UUID.test(run.routineId)
  ) {
    return null;
  }
  const found = db
    .select({ channelId: routines.channelId })
    .from(routines)
    .where(
      and(
        eq(routines.id, run.routineId.toLowerCase()),
        eq(routines.workspaceId, run.workspaceId),
        sql`coalesce(${routines.installationId}, ${routines.id}) = ${run.installationId}::uuid`,
        eq(routines.agentId, run.agentId.toLowerCase()),
        routineRunsNow(db),
      ),
    )
    .limit(1);
  const [row] = await (lock ? found.for("share") : found);
  return row ?? null;
}

/**
 * The agent a routine runs, a deleted routine's too, as a subquery; with
 * `closedToGuests`, only of a routine no guest is to know of.
 */
export const agentOfRoutine = (
  db: Database,
  routineId: string,
  { closedToGuests = false } = {},
) =>
  db
    .select({ id: routines.agentId })
    .from(routines)
    .where(
      and(
        eq(routines.id, routineId),
        closedToGuests ? isNotNull(routines.toldUpdates) : undefined,
      ),
    );

type LinkReading =
  | { status: "ok"; userId: string; role: WorkspaceRole }
  | { status: "unlinked" | "disabled" | "stale_link" };

/**
 * The linked account a decision was resolved with, read again now. The
 * revision is part of the check: a link that went stale and was linked
 * again since is not the reading the caller resolved, so it re-resolves.
 */
async function rereadLink(
  db: Database,
  link: { id: string; revision: number },
  actorUserId: string | undefined,
  workspaceId: string,
): Promise<LinkReading> {
  if (!UUID.test(link.id)) return { status: "unlinked" };
  const [row] = await db
    .select({
      userId: linkedAccounts.userId,
      workspaceId: linkedAccounts.workspaceId,
      status: linkedAccounts.status,
      revokedReason: linkedAccounts.revokedReason,
      revision: linkedAccounts.revision,
    })
    .from(linkedAccounts)
    .where(eq(linkedAccounts.id, link.id))
    .limit(1);
  if (!row || row.workspaceId !== workspaceId) return { status: "unlinked" };
  if (row.userId !== actorUserId) return { status: "unlinked" };
  if (row.status === "revoked") {
    return {
      status: row.revokedReason === "offboarded" ? "disabled" : "unlinked",
    };
  }
  if (row.status === "stale" || row.revision !== link.revision) {
    return { status: "stale_link" };
  }
  const role = await findLiveRole(db, row.userId, row.workspaceId);
  return role === null
    ? { status: "disabled" }
    : { status: "ok", userId: row.userId, role };
}

export function createDatabaseIdentityReader(db: Database): IdentityReader {
  return {
    async reread(subject) {
      const { principal } = subject;
      if (subject.linked_account !== undefined) {
        const workspaceId = principal.workspace_id;
        const link =
          workspaceId === null
            ? ({ status: "unlinked" } as const)
            : await rereadLink(
                db,
                subject.linked_account,
                subject.actor_user_id,
                workspaceId,
              );
        if (link.status !== "ok") return { status: link.status };
        // A Slack event authenticates as the installation; the person it
        // resolved to is who is judged, with their role as it stands now.
        // Only on Slack: anywhere else an installation stands for no one.
        if (
          principal.kind === "installation" &&
          workspaceId !== null &&
          subject.surface.kind === "slack"
        ) {
          return {
            status: "ok",
            principal: {
              kind: "user",
              id: link.userId,
              workspace_id: workspaceId,
              role: link.role,
              scopes: [...scopesForRole(link.role)],
            },
          };
        }
      }
      // A bot's mention stands for no person: the agent that allows the bot
      // now, read again here, is who acts, as its key would.
      const { surface } = subject;
      if (
        principal.kind === "installation" &&
        principal.workspace_id !== null &&
        surface.kind === "slack" &&
        surface.slack_bot_user_id !== undefined &&
        surface.agent_id !== undefined
      ) {
        return (await agentAllowsSlackBot(
          db,
          principal.workspace_id,
          surface.agent_id,
          surface.slack_bot_user_id,
        ))
          ? {
              status: "ok",
              principal,
              keyAgentId: surface.agent_id.toLowerCase(),
            }
          : { status: "unlinked" };
      }
      // A routine's run stands for no person either: the routine, read again
      // here as on and as that agent's, is what lets its agent act.
      if (
        principal.kind === "installation" &&
        principal.workspace_id !== null &&
        surface.routine_id !== undefined &&
        surface.agent_id !== undefined
      ) {
        const routine = await routineOnFor(db, {
          workspaceId: principal.workspace_id,
          installationId: principal.id,
          agentId: surface.agent_id,
          routineId: surface.routine_id,
        });
        return routine === null
          ? { status: "unlinked" }
          : {
              status: "ok",
              principal,
              keyAgentId: surface.agent_id.toLowerCase(),
              ...(routine.channelId !== null && {
                routineChannelId: routine.channelId,
              }),
            };
      }
      if (principal.kind === "installation") return { status: "unlinked" };
      if (principal.kind === "user") {
        const role = await findLiveRole(
          db,
          principal.id,
          principal.workspace_id,
        );
        if (role === null) return { status: "disabled" };
        const ceiling = new Set(scopesForRole(role));
        const primaryOwner = await isPrimaryOwner(
          db,
          principal.id,
          principal.workspace_id,
        );
        return {
          status: "ok",
          ...(primaryOwner ? { primaryOwner } : {}),
          principal: {
            ...principal,
            role,
            scopes: principal.scopes.filter((scope) => ceiling.has(scope)),
          },
        };
      }
      if (!UUID.test(principal.id)) return { status: "disabled" };
      const [row] = await selectLiveApiKey(db)
        .where(and(eq(apiKeys.id, principal.id), liveApiKey()))
        .limit(1);
      if (!row) return { status: "disabled" };
      const key = apiKeyRecordOf(row);
      const stored = {
        kind: "api_key" as const,
        id: key.id,
        owner_id: key.ownerId,
        workspace_id: key.workspaceId,
        scopes: key.scopes === null ? [] : [...key.scopes],
      };
      if (key.kind === "agent" && key.agentId != null) {
        return { status: "ok", principal: stored, keyAgentId: key.agentId };
      }
      if (key.kind === "operator") return { status: "ok", principal: stored };
      if (key.createdByUserId === null || key.creatorRole === null) {
        return { status: "disabled" };
      }
      return {
        status: "ok",
        principal: stored,
        keyCreator: { userId: key.createdByUserId, role: key.creatorRole },
      };
    },
  };
}
