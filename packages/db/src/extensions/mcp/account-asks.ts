import {
  brandedUserIdSchema,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import {
  MCP_ACCOUNT_ASK_OPEN_FOR_MS,
  type McpAccountAskStore,
} from "@werft-ai/platform";
import { and, eq, gt, sql } from "drizzle-orm";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { mcpAccountAsks, turns } from "../../schema.ts";

/**
 * The questions a turn's requester alone is asked in Slack about which
 * account to try an MCP server with again. Time is the database's: a
 * question opens and runs out by its clock, whatever the caller's says.
 */
export function createPostgresMcpAccountAskStore(
  db: Database,
): McpAccountAskStore {
  return {
    async open(input) {
      const id = crypto.randomUUID();
      // No foreign key holds the turn: the row is written only while the
      // session has that turn, which stays put while this transaction runs.
      await db.transaction(async (tx) => {
        const [turn] = await tx
          .select({ id: turns.id })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, input.sessionId),
              eq(turns.sequence, input.turn),
            ),
          )
          .limit(1)
          .for("key share");
        if (turn === undefined) {
          throw new Error(
            `Session ${input.sessionId} has no turn ${input.turn} to ask about`,
          );
        }
        await tx.insert(mcpAccountAsks).values({
          id,
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          serverId: input.serverId,
          sessionId: input.sessionId,
          turnSequence: input.turn,
          requesterUserId: input.requesterUserId,
          requesterSlackUserId: input.requesterSlackUserId,
          slackTeamId: input.slack.teamId,
          slackChannelId: input.slack.channelId,
          slackThreadTs: input.slack.threadTs,
          offered: [...input.offered],
          openedAt: DB_NOW,
          expiresAt: sql`${DB_NOW} + make_interval(secs => ${MCP_ACCOUNT_ASK_OPEN_FOR_MS / 1000})`,
        });
      });
      return id;
    },

    async forPress(id) {
      const [row] = await db
        .select({
          workspaceId: mcpAccountAsks.workspaceId,
          agentId: mcpAccountAsks.agentId,
          requesterUserId: mcpAccountAsks.requesterUserId,
          requesterSlackUserId: mcpAccountAsks.requesterSlackUserId,
          teamId: mcpAccountAsks.slackTeamId,
          channelId: mcpAccountAsks.slackChannelId,
          threadTs: mcpAccountAsks.slackThreadTs,
          offered: mcpAccountAsks.offered,
          state: mcpAccountAsks.state,
          expired: sql<boolean>`${mcpAccountAsks.expiresAt} <= ${DB_NOW}`,
          turnRequesterKind: turns.requesterKind,
          turnRequesterId: turns.requesterId,
        })
        .from(mcpAccountAsks)
        .innerJoin(
          turns,
          and(
            eq(turns.sessionId, mcpAccountAsks.sessionId),
            eq(turns.sequence, mcpAccountAsks.turnSequence),
          ),
        )
        .where(eq(mcpAccountAsks.id, id))
        .limit(1);
      if (row === undefined) return null;
      const turnRequester =
        row.turnRequesterKind === "user"
          ? brandedUserIdSchema.safeParse(row.turnRequesterId)
          : null;
      return {
        workspaceId: parseWorkspaceId(row.workspaceId),
        agentId: parseAgentId(row.agentId),
        requesterUserId: parseUserId(row.requesterUserId),
        requesterSlackUserId: row.requesterSlackUserId,
        slack: {
          teamId: row.teamId,
          channelId: row.channelId,
          threadTs: row.threadTs,
        },
        offered: row.offered,
        turnRequesterUserId: turnRequester?.success ? turnRequester.data : null,
        standing:
          row.state === "chosen" ? "chosen" : row.expired ? "expired" : "open",
      };
    },

    async choose({ id, choice, remember }) {
      const taken = await db
        .update(mcpAccountAsks)
        .set({ state: "chosen", chosen: choice, remember, chosenAt: DB_NOW })
        .where(
          and(
            eq(mcpAccountAsks.id, id),
            eq(mcpAccountAsks.state, "open"),
            gt(mcpAccountAsks.expiresAt, DB_NOW),
            sql`${choice} = ANY(${mcpAccountAsks.offered})`,
          ),
        )
        .returning({ id: mcpAccountAsks.id });
      return taken.length === 1;
    },
  };
}
