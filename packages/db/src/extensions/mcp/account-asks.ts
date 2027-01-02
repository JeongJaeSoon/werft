import {
  brandedUserIdSchema,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
} from "@werft-ai/contracts";
import {
  MCP_ACCOUNT_ASK_OPEN_FOR_MS,
  type McpAccountAskForPress,
  type McpAccountAskStore,
  type OwnWorkNotStarted,
} from "@werft-ai/platform";
import { and, eq, gt, isNull, lte, not, or, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../../db-clock.ts";
import type { Database } from "../../queries.ts";
import { mcpAccountAsks, turns, workspaceMcpServers } from "../../schema.ts";
import { wakeSlack } from "../../slack-wake.ts";
import { notDeleted } from "../../soft-delete.ts";

const asks = mcpAccountAsks;

type McpAskChoice = McpAccountAskForPress["offered"][number];

const OPEN_UNTIL = sql`${DB_NOW} + make_interval(secs => ${MCP_ACCOUNT_ASK_OPEN_FOR_MS / 1000})`;

/** Whether the server takes a connection of a person's own. */
export const takesOwnAccount = (
  server: Pick<
    typeof workspaceMcpServers.$inferSelect,
    "acceptedAuthKinds" | "authKind" | "connectionLayers"
  >,
): boolean =>
  (server.acceptedAuthKinds !== null || server.authKind !== "none") &&
  (server.connectionLayers?.includes("user") ?? true);

/** Whose turn it was, and the channel thread they asked in; null on the web. */
export type AccountNeedOf = {
  workspaceId: string;
  agentId: string;
  requesterUserId: string;
  slack: {
    requesterSlackUserId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
  } | null;
};

/**
 * Keeps that a turn needs its requester's own account of the server, to ask
 * them once it ended: once for a turn and server. False, and nothing, for a
 * server that takes no person's account. What the turn itself says of its
 * answer (`answeredRest`) holds over a call of its that was only refused.
 */
export async function insertAccountNeed(
  tx: Database,
  need: {
    sessionId: string;
    turn: number;
    serverId: string;
    answeredRest?: boolean;
  },
  of: AccountNeedOf,
): Promise<boolean> {
  const [server] = await tx
    .select()
    .from(workspaceMcpServers)
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, of.workspaceId),
        eq(workspaceMcpServers.id, need.serverId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .limit(1);
  if (server === undefined || !takesOwnAccount(server)) return false;
  const { answeredRest } = need;
  const adding = tx.insert(asks).values({
    id: crypto.randomUUID(),
    workspaceId: of.workspaceId,
    agentId: of.agentId,
    serverId: need.serverId,
    sessionId: need.sessionId,
    turnSequence: need.turn,
    requesterUserId: of.requesterUserId,
    requesterSlackUserId: of.slack?.requesterSlackUserId,
    slackTeamId: of.slack?.teamId,
    slackChannelId: of.slack?.channelId,
    slackThreadTs: of.slack?.threadTs,
    offered: [],
    state: "needed",
    ...(answeredRest === undefined ? {} : { answeredRest }),
    openedAt: DB_NOW,
    expiresAt: OPEN_UNTIL,
  });
  await (answeredRest === undefined
    ? adding.onConflictDoNothing()
    : adding.onConflictDoUpdate({
        target: [asks.sessionId, asks.turnSequence, asks.serverId],
        set: { answeredRest },
      }));
  return true;
}

// The card that says to connect the account, with nothing to use yet.
const ONLY_WAITS = sql`ARRAY['decline']::text[]`;

/** Whether question `a` only waits for its person to connect the account. */
export const askWaitsForAccount = sql`(a.state = 'open'
  AND a.offered = ${ONLY_WAITS} AND a.expires_at > now())`;

/** Whether question `a` asks its person whether to use the account they have. */
export const askToUse = sql`(a.state = 'open' AND a.offered <> ${ONLY_WAITS})`;

/**
 * Whether question `a` waited its day for an account that did not come. One
 * whose account is there stays open until its person answers.
 */
export const askLapsed = sql`(a.state = 'open'
  AND a.offered = ${ONLY_WAITS} AND a.expires_at <= now())`;

/** The same of a question's own row. */
const lapsed = sql<boolean>`(${asks.offered} = ${ONLY_WAITS} AND ${asks.expiresAt} <= ${DB_NOW})`;

/** Question `id` while it is a need, or waits for an account alone. */
const stillToAsk = (id: string) =>
  and(
    eq(asks.id, id),
    or(
      eq(asks.state, "needed"),
      and(
        eq(asks.state, "open"),
        eq(asks.offered, ["decline"]),
        gt(asks.expiresAt, DB_NOW),
      ),
    ),
  );

/**
 * A need, or a question that only waited for an account, becomes a question
 * with the buttons its card shows, open for a day from now. False when it is
 * neither any more.
 */
export async function openAccountAsk(
  db: Database,
  id: string,
  offered: readonly McpAskChoice[],
): Promise<boolean> {
  const rows = await db
    .update(asks)
    .set({
      state: "open",
      offered: [...offered],
      openedAt: DB_NOW,
      expiresAt: OPEN_UNTIL,
    })
    .where(stillToAsk(id))
    .returning({ id: asks.id });
  return rows.length === 1;
}

/**
 * A need of a person who chose here before of the server is as if chosen so
 * again, with no card. False when it is no need any more.
 */
export async function chooseAsBefore(
  db: Database,
  id: string,
  choice: McpAskChoice,
): Promise<boolean> {
  const rows = await db
    .update(asks)
    .set({
      state: "chosen",
      offered: [choice],
      chosen: choice,
      remember: false,
      chosenAt: DB_NOW,
    })
    .where(and(eq(asks.id, id), eq(asks.state, "needed")))
    .returning({ id: asks.id });
  return rows.length === 1;
}

/** A need nobody is asked about after all, or not any more. */
export async function dropAccountNeed(db: Database, id: string): Promise<void> {
  await db.update(asks).set({ state: "dropped" }).where(stillToAsk(id));
}

/**
 * The same of every need `which` says of `a`, and of every answer that allowed
 * one and is not carried out yet: it opens no work any more. An answer carried
 * out stays, and so does a question still open.
 */
export async function dropAccountNeedsOf(
  tx: Database,
  which: SQL,
): Promise<void> {
  await tx.execute(sql`UPDATE mcp_account_asks a SET state = 'dropped',
      chosen = NULL, chosen_at = NULL, remember = NULL
    WHERE (a.state = 'needed' OR (a.state = 'chosen'
      AND a.chosen <> 'decline' AND a.carried_out_at IS NULL)) AND ${which}`);
}

/** Drops the needs that waited a day for their turn to end or Slack to say. */
export async function dropOldAccountNeeds(db: Database): Promise<void> {
  await db
    .update(asks)
    .set({ state: "dropped" })
    .where(and(eq(asks.state, "needed"), lte(asks.expiresAt, DB_NOW)));
}

/** A question still open that may be answered no more. */
export async function closeAccountAsk(db: Database, id: string): Promise<void> {
  await db
    .update(asks)
    .set({ state: "dropped" })
    .where(and(eq(asks.id, id), eq(asks.state, "open")));
}

/** What was chosen is done, or did not begin and why. */
export async function accountAskCarriedOut(
  tx: Database,
  id: string,
  notStarted?: OwnWorkNotStarted,
): Promise<void> {
  await tx
    .update(asks)
    .set({ carriedOutAt: DB_NOW, notStarted })
    .where(
      and(eq(asks.id, id), eq(asks.state, "chosen"), isNull(asks.carriedOutAt)),
    );
}

/**
 * The questions a turn's requester alone is asked in Slack about their own
 * account of an MCP server. Time is the database's: one that waits for an
 * account opens and runs out by its clock, whatever the caller's says.
 */
export function createPostgresMcpAccountAskStore(
  db: Database,
): McpAccountAskStore {
  return {
    async forPress(id) {
      const [row] = await db
        .select({
          workspaceId: asks.workspaceId,
          agentId: asks.agentId,
          serverName: workspaceMcpServers.name,
          requesterUserId: asks.requesterUserId,
          requesterSlackUserId: asks.requesterSlackUserId,
          teamId: asks.slackTeamId,
          channelId: asks.slackChannelId,
          threadTs: asks.slackThreadTs,
          offered: asks.offered,
          state: asks.state,
          expired: lapsed,
          turnRequesterKind: turns.requesterKind,
          turnRequesterId: turns.requesterId,
        })
        .from(asks)
        .innerJoin(
          workspaceMcpServers,
          eq(workspaceMcpServers.id, asks.serverId),
        )
        .innerJoin(
          turns,
          and(
            eq(turns.sessionId, asks.sessionId),
            eq(turns.sequence, asks.turnSequence),
          ),
        )
        .where(eq(asks.id, id))
        .limit(1);
      if (row === undefined) return null;
      const turnRequester =
        row.turnRequesterKind === "user"
          ? brandedUserIdSchema.safeParse(row.turnRequesterId)
          : null;
      return {
        workspaceId: parseWorkspaceId(row.workspaceId),
        agentId: parseAgentId(row.agentId),
        serverName: row.serverName,
        requesterUserId: parseUserId(row.requesterUserId),
        slack:
          row.requesterSlackUserId === null ||
          row.teamId === null ||
          row.channelId === null ||
          row.threadTs === null
            ? null
            : {
                requesterSlackUserId: row.requesterSlackUserId,
                teamId: row.teamId,
                channelId: row.channelId,
                threadTs: row.threadTs,
              },
        offered: row.offered,
        turnRequesterUserId: turnRequester?.success ? turnRequester.data : null,
        standing:
          row.state === "chosen"
            ? "chosen"
            : row.state === "open" && !row.expired
              ? "open"
              : "expired",
      };
    },

    async choose({ id, choice }) {
      const taken = await db
        .update(asks)
        .set({
          state: "chosen",
          chosen: choice,
          remember: false,
          chosenAt: DB_NOW,
        })
        .where(
          and(
            eq(asks.id, id),
            eq(asks.state, "open"),
            not(lapsed),
            sql`${choice} = ANY(${asks.offered})`,
          ),
        )
        .returning({ id: asks.id });
      if (taken.length === 0) return false;
      // The pass that carries it out is the Slack role's, on the web too.
      await wakeSlack(db, "outbox");
      return true;
    },
  };
}
