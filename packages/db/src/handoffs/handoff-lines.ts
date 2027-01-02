import { createHash } from "node:crypto";
import {
  type HandoffId,
  type HandoffLineStanding,
  type SessionId,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import {
  type HandoffGiver,
  type HandoffLine,
  handoffFailure,
  handoffOver,
  handoffStanding,
  maskSecrets,
  type SessionViewer,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  not,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { sessionVisibleTo, userDisplayName } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  handoffLines,
  handoffMessages,
  handoffWakes,
  sessions,
} from "../schema.ts";
import { actionableOfSession, sessionCleanedUp } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import {
  endReasonOf,
  type HandoffMessageRow,
  type HandoffRow,
  isPiece,
} from "./handoff-rows.ts";
import { handoffUnconfirmed } from "./silent-handoffs.ts";

// The one line a thread has for the work a turn handed on: what it says, and
// whose words may be in it. Where it stands and how it gets there is the
// surface's.

export type HandoffLineRow = typeof handoffLines.$inferSelect;

/** The turn handed something on: its thread is to have a line for it. */
export async function startLine(
  tx: Database,
  { workspaceId, giver }: { workspaceId: string; giver: HandoffGiver },
): Promise<void> {
  await tx
    .insert(handoffLines)
    .values({
      workspaceId,
      ...(giver.at === "session"
        ? {
            giverSessionId: giver.sessionId,
            giverTurnSequence: giver.turnSequence,
          }
        : { giverTurnId: giver.turnId }),
      lookAt: DB_NOW,
      createdAt: DB_NOW,
    })
    .onConflictDoNothing();
}

/**
 * An emergency stop met the work before its line was first queued: the line
 * never goes up, the stop over or not. `which` is over the handoffs.
 */
export async function endUnseenLines(tx: Database, which: SQL): Promise<void> {
  await tx
    .update(handoffLines)
    .set({ live: false })
    .where(
      and(
        eq(handoffLines.live, true),
        eq(handoffLines.version, 0),
        exists(
          tx
            .select({ id: agentHandoffs.id })
            .from(agentHandoffs)
            .where(
              and(
                which,
                or(
                  eq(agentHandoffs.giverTurnId, handoffLines.giverTurnId),
                  and(
                    eq(
                      agentHandoffs.giverSessionId,
                      handoffLines.giverSessionId,
                    ),
                    eq(
                      agentHandoffs.giverTurnSequence,
                      handoffLines.giverTurnSequence,
                    ),
                  ),
                ),
              ),
            ),
        ),
      ),
    );
}

/** The lines of these handoffs that show words are judged and drawn next. */
const hasten = (tx: Database, which: SQL) =>
  tx.execute(sql`
    UPDATE handoff_lines l SET look_at = ${DB_NOW}, judged_at = NULL
    FROM agent_handoffs h
    WHERE ${which} AND cardinality(l.shown) > 0
      AND (l.giver_turn_id = h.giver_turn_id
        OR (l.giver_session_id = h.giver_session_id
          AND l.giver_turn_sequence = h.giver_turn_sequence))`);

/** Words of these handoffs were emptied. */
export async function hastenLines(
  tx: Database,
  ids: readonly HandoffId[],
): Promise<void> {
  await hasten(
    tx,
    sql`h.id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
}

/** Who may see the session changed, and so who may see the work it is of. */
export async function hastenLinesOfSession(
  tx: Database,
  sessionId: string,
): Promise<void> {
  await hasten(
    tx,
    sql`(h.giver_session_id = ${sessionId}::uuid
      OR h.receiver_session_id = ${sessionId}::uuid)`,
  );
}

/**
 * Who reads the channel, or with none each of them, may have changed. What
 * stands in a code channel or in the channel its work came from is judged by
 * who is in the other one too.
 */
export async function hastenLinesIn(
  db: Database,
  installationId: string,
  channelId?: string,
): Promise<void> {
  await db
    .update(handoffLines)
    .set({ lookAt: DB_NOW, judgedAt: null })
    .where(
      and(
        eq(handoffLines.installationId, installationId),
        channelId === undefined
          ? undefined
          : or(
              eq(handoffLines.channelId, channelId),
              sql`EXISTS (SELECT 1 FROM code_channels cc
                WHERE cc.session_id = ${handoffLines.giverSessionId}
                  AND cc.link_id IS NOT NULL
                  AND cc.installation_id = ${handoffLines.installationId}
                  AND ${channelId} IN (cc.channel_id, cc.origin_channel_id))`,
            ),
        sql`cardinality(${handoffLines.shown}) > 0`,
      ),
    );
}

export async function linesDue(db: Database, limit: number): Promise<string[]> {
  const rows = await db
    .select({ id: handoffLines.id })
    .from(handoffLines)
    .where(
      and(
        or(
          eq(handoffLines.live, true),
          sql`cardinality(${handoffLines.shown}) > 0`,
        ),
        sql`${handoffLines.lookAt} <= ${DB_NOW}`,
      ),
    )
    .orderBy(asc(handoffLines.lookAt))
    .limit(limit);
  return rows.map(({ id }) => id);
}

/** Held to the end of the transaction; with `skip`, null while another holds it. */
export async function lockLine(
  tx: Database,
  id: string,
  held: "skip" | "wait",
): Promise<HandoffLineRow | null> {
  const [line] = await tx
    .select()
    .from(handoffLines)
    .where(eq(handoffLines.id, id))
    .for("update", held === "skip" ? { skipLocked: true } : {});
  return line ?? null;
}

export async function readLine(
  db: Database,
  id: string,
): Promise<HandoffLineRow | null> {
  const [line] = await db
    .select()
    .from(handoffLines)
    .where(eq(handoffLines.id, id));
  return line ?? null;
}

export async function setLine(
  tx: Database,
  id: string,
  set: Partial<{
    installationId: string;
    channelId: string;
    version: number;
    look: string;
    live: boolean;
    shown: SessionId[];
    lookAt: SQL<Date>;
    judgedAt: SQL<Date> | null;
  }>,
): Promise<void> {
  await tx.update(handoffLines).set(set).where(eq(handoffLines.id, id));
}

const madeByGiver = (line: HandoffLineRow): SQL =>
  line.giverTurnId !== null
    ? eq(agentHandoffs.giverTurnId, line.giverTurnId)
    : (and(
        eq(agentHandoffs.giverSessionId, line.giverSessionId as SessionId),
        eq(agentHandoffs.giverTurnSequence, line.giverTurnSequence as number),
      ) as SQL);

type LineWork = {
  handoff: HandoffRow;
  receiverName: string | null;
  standing: HandoffLineStanding;
  /** As `HandoffLineWork.piece`. */
  piece: { queued: boolean } | undefined;
  messages: Pick<HandoffMessageRow, "id" | "kind" | "body">[];
};

/** What a line is of, whoever reads it. */
export type LineContent = {
  giverName: string | null;
  askerName: string | null;
  /** Who started the session that handed it on; null for a conversation. */
  giverStartedBy: string | null;
  works: LineWork[];
  /**
   * Names what an edit is made for: work handed on, a person waited for and no
   * more, a question asked, work nobody can say the end of, an end, a text emptied,
   * and a piece of the giver's own work that starts. All else that changes waits for the next of them.
   */
  look: string;
  /**
   * Some of it was only just handed on and has no session yet. It is not in
   * `look` till it has, so that the edit made for it can show its words.
   */
  opening: boolean;
  /** Nothing more is to come of the work. */
  settled: boolean;
};

const nameOf = (id: "giver_agent_id" | "receiver_agent_id") =>
  sql<
    string | null
  >`(SELECT a.name FROM agents a WHERE a.id = agent_handoffs.${sql.identifier(id)})`;

export async function lineContent(
  db: Database,
  line: HandoffLineRow,
): Promise<LineContent> {
  const made = madeByGiver(line);
  const rows = await db
    .select({
      handoff: agentHandoffs,
      giverName: nameOf("giver_agent_id"),
      receiverName: nameOf("receiver_agent_id"),
      askerName: userDisplayName(sql`${agentHandoffs.askedByUserId}`),
      giverStartedBy: sql<string | null>`(SELECT gs.created_by_user_id
        FROM sessions gs WHERE gs.id = ${agentHandoffs.giverSessionId})`,
      opening: sql<boolean>`(${agentHandoffs.state} = 'opening'
        AND ${agentHandoffs.createdAt} > ${DB_NOW} - interval '1 minute')`,
      awaitsApproval: sql<boolean>`(${sessions.id} IS NOT NULL
        AND EXISTS (${actionableOfSession(db)}))`,
      unconfirmed: handoffUnconfirmed(sql`agent_handoffs`),
      queued: sql<boolean>`NOT EXISTS (SELECT 1 FROM turns rt
        WHERE rt.session_id = ${agentHandoffs.receiverSessionId}
          AND rt.started_at IS NOT NULL)`,
      giverAtWork: sql<boolean>`EXISTS (SELECT 1 FROM turns gt
        WHERE gt.session_id = ${agentHandoffs.giverSessionId}
          AND gt.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))`,
    })
    .from(agentHandoffs)
    .leftJoin(sessions, eq(sessions.id, agentHandoffs.receiverSessionId))
    .where(made)
    .orderBy(asc(agentHandoffs.createdAt), asc(agentHandoffs.id));
  const messages = await db
    .select({
      handoffId: handoffMessages.handoffId,
      id: handoffMessages.id,
      kind: handoffMessages.kind,
      body: handoffMessages.body,
      deliveredAt: handoffMessages.deliveredAt,
    })
    .from(handoffMessages)
    .innerJoin(agentHandoffs, eq(agentHandoffs.id, handoffMessages.handoffId))
    .where(made)
    .orderBy(asc(handoffMessages.sequence));
  const wakes = await db
    .select({ state: handoffWakes.state, told: handoffWakes.told })
    .from(handoffWakes)
    .innerJoin(agentHandoffs, eq(agentHandoffs.id, handoffWakes.handoffId))
    .where(made);
  const waking = wakes.some(({ state }) => state === "open");
  const works = rows.map((row): LineWork => {
    const { handoff } = row;
    const said = messages.filter(({ handoffId }) => handoffId === handoff.id);
    const question = said.filter(({ kind }) => kind === "question").at(-1);
    return {
      handoff,
      receiverName: row.receiverName,
      messages: said,
      piece: isPiece(handoff) ? { queued: row.queued } : undefined,
      standing: handoffStanding({
        state: handoff.state,
        endReason: endReasonOf(handoff),
        awaitsApproval: row.awaitsApproval,
        unconfirmed: row.unconfirmed,
        questionOnItsWay: question?.deliveredAt === null,
        giverAtWork: row.giverAtWork || waking,
        neverTold: wakes.some(
          ({ state, told }) =>
            state === "given_up" && told.some(({ id }) => id === handoff.id),
        ),
      }),
    };
  });
  return {
    giverName: rows[0]?.giverName ?? null,
    askerName: rows[0]?.askerName ?? null,
    giverStartedBy: rows[0]?.giverStartedBy ?? null,
    works,
    look: createHash("sha256")
      .update(
        JSON.stringify(
          works
            .filter((_, index) => !rows[index]?.opening)
            .map(({ handoff, standing, piece, messages: said }) => [
              handoff.id,
              (handoffOver(standing) || standing === "unconfirmed") && standing,
              said.filter(({ kind }) => kind === "question").length,
              said.flatMap(({ id, body }) => (body === null ? [id] : [])),
              // Only while it waits: any other line keeps the look it had.
              ...(standing === "approval" ? [standing] : []),
              ...(piece?.queued && !handoffOver(standing) ? ["queued"] : []),
            ]),
        ),
      )
      .digest("hex"),
    opening: rows.some(({ opening }) => opening),
    settled:
      !waking &&
      works.every(
        ({ handoff }) =>
          handoff.state === "ended" &&
          (handoff.endToldAt !== null || handoff.endReason === "giver_stopped"),
      ),
  };
}

/** The content as those see it who see the sessions `seen` and no other. */
export const lineShown = (
  { giverName, askerName, works }: LineContent,
  seen: ReadonlySet<string>,
): HandoffLine => ({
  giverName,
  askerName,
  works: works.map(({ handoff, receiverName, standing, piece, messages }) => {
    const { id, title, receiverAgentId, receiverSessionId } = handoff;
    const readable = receiverSessionId !== null && seen.has(receiverSessionId);
    return {
      id,
      receiverId: receiverAgentId,
      receiverName,
      standing,
      piece,
      readable,
      title: readable && title !== null ? maskSecrets(title) : null,
      failure: handoffFailure(endReasonOf(handoff)),
      sessionId: readable ? receiverSessionId : null,
      messages: messages.map(({ kind, body }) => ({
        kind,
        text: readable && body !== null ? maskSecrets(body) : null,
      })),
    };
  }),
});

// Each viewer is a condition of its own in the one statement.
const VIEWERS_PER_STATEMENT = 20;

/**
 * Those of the sessions that every one of the viewers sees. With
 * `toldNothing`, not one that was told of other channels: who may be told of
 * those is not read here.
 */
export async function sessionsSeenByAll(
  db: Database,
  ids: readonly SessionId[],
  viewers: readonly SessionViewer[],
  { toldNothing }: { toldNothing: boolean },
): Promise<Set<SessionId>> {
  let seen = [...ids];
  for (
    let from = 0;
    from < viewers.length && seen.length > 0;
    from += VIEWERS_PER_STATEMENT
  ) {
    const rows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          inArray(sessions.id, seen),
          not(sessionCleanedUp(sessions.id)),
          ...(toldNothing ? [eq(sessions.closedToGuests, false)] : []),
          ...viewers
            .slice(from, from + VIEWERS_PER_STATEMENT)
            .map((viewer) => sessionVisibleTo(db, viewer)),
        ),
      );
    seen = rows.map(({ id }) => id as SessionId);
  }
  // With nobody asked, nobody is known to see them.
  return new Set(viewers.length === 0 ? [] : seen);
}
