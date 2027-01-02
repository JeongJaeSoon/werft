import {
  type SessionViewer,
  SOURCE_SET_LIMIT,
  type SourceKey,
  type SourcePlace,
  sourceSetOf,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  fromFirstSourcedTurn,
  routineTitleWithheld,
  type SessionRowName,
  sourcedTurnsOf,
  sourcesColumn,
  sourcesThroughTurn,
  type TitleReader,
  workspaceOfSession,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  lockSlackChannelMarks,
  lockSlackSourceMark,
} from "./source-mark-lock.ts";
import { sourcesHoldPlace } from "./turn-sources.ts";

const placeOrder = (place: SourcePlace) =>
  `${place.teamId}|${place.channelId}|${place.ts}`;

/**
 * The first source Slack deleted, of a set as a turn or an outbox row stores
 * it, direct and inherited alike; null when none was. A key naming only a
 * web input is judged at that input's Slack alias, once it has one. A set that overflowed
 * is judged by the direct sources of its turn and its session's turns before
 * it as well, and by what the cut works its session was told of came from.
 *
 * Each source's mark lock is taken first, in one order (as a summary write
 * takes them), and held to the end of the caller's transaction: a delete
 * under way is waited for and seen, and one that comes later finds the send
 * begun or the turn in. The one check of every place a deleted source stops
 * work: a send, and a turn's insert.
 */
export async function lockedDeletedSource(
  tx: Database,
  input: {
    workspaceId: string;
    sessionId: string | null;
    sources: unknown;
    /** The set's own turn (public id); null when every turn is before it. */
    throughTurn: number | null;
  },
): Promise<SourcePlace | null> {
  const set = sourceSetOf(input.sources);
  const keys: SourceKey[] = [...set.direct, ...set.inherited];
  let pastCut: SourcePlace | null = null;
  if (set.overflow && input.sessionId !== null) {
    pastCut = await deletedPastToldWork(tx, input.workspaceId, input.sessionId);
    const earlier = await sourcesThroughTurn(
      tx,
      input.sessionId,
      input.throughTurn,
    );
    for (const row of earlier) keys.push(...sourceSetOf(row.sources).direct);
  }
  const places = new Map<string, SourcePlace>();
  for (const key of keys) {
    if (key.place !== null) places.set(placeOrder(key.place), key.place);
  }
  // A web input's key names no place: its Slack alias, once its mirror was
  // posted, is where it is. Held for share, so an alias being written is
  // waited for and seen; that write takes the row before the marks.
  const unplaced = [
    ...new Set(
      keys.flatMap((key) =>
        key.place === null && key.inputId !== null ? [key.inputId] : [],
      ),
    ),
  ].sort();
  if (unplaced.length > 0) {
    const aliases = rowsOf<{
      slack_team_id: string | null;
      slack_channel_id: string | null;
      slack_ts: string | null;
    }>(
      await tx.execute(sql`
        SELECT slack_team_id, slack_channel_id, slack_ts
        FROM conversation_inputs
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND id IN (${sql.join(
            unplaced.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
        ORDER BY id
        FOR SHARE`),
    );
    for (const alias of aliases) {
      if (
        alias.slack_team_id !== null &&
        alias.slack_channel_id !== null &&
        alias.slack_ts !== null
      ) {
        const place = {
          teamId: alias.slack_team_id,
          channelId: alias.slack_channel_id,
          ts: alias.slack_ts,
        };
        places.set(placeOrder(place), place);
      }
    }
  }
  if (places.size === 0) return pastCut;
  const ordered = [...places.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, place]) => place);
  for (const place of ordered) {
    await tx.execute(
      lockSlackSourceMark({ workspaceId: input.workspaceId, ...place }),
    );
  }
  const [deleted] = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
    await tx.execute(sql`
      SELECT team_id, channel_id, ts FROM deleted_sources
      WHERE workspace_id = ${input.workspaceId}::uuid
        AND (team_id, channel_id, ts) IN (${sql.join(
          ordered.map(
            (place) =>
              sql`(${place.teamId}::text, ${place.channelId}::text, ${place.ts}::text)`,
          ),
          sql`, `,
        )})
      LIMIT 1`),
  );
  return deleted === undefined ? pastCut : placeOf(deleted);
}

const placeOf = (row: { team_id: string; channel_id: string; ts: string }) => ({
  teamId: row.team_id,
  channelId: row.channel_id,
  ts: row.ts,
});

/**
 * A message deleted since the session, or one it carries on, was told of a
 * work whose list of sources was cut, that the work can have come from: as
 * `deletedPastCut` of that work.
 */
async function deletedPastToldWork(
  tx: Database,
  workspaceId: string,
  sessionId: string,
): Promise<SourcePlace | null> {
  const [deleted] = rowsOf<{ team_id: string; channel_id: string; ts: string }>(
    await tx.execute(sql`
      ${carriedOnFrom(sql`${sessionId}::uuid`)}
      SELECT pd.team_id, pd.channel_id, pd.ts
      FROM went JOIN agent_work_reads w ON w.session_id = went.id
      CROSS JOIN LATERAL (SELECT bool_or(wt.sources ? 'overflow') AS cut,
          max(coalesce(wt.ended_at, 'infinity')) AS ended_at
        FROM turns wt WHERE wt.session_id = w.work_id) work
      JOIN deleted_sources pd ON pd.workspace_id = ${workspaceId}::uuid
        AND pd.marked_at >= w.read_at
      WHERE work.cut AND NOT ${postedAfter(sql`work.ended_at`)}
      LIMIT 1`),
  );
  return deleted === undefined ? null : placeOf(deleted);
}

/**
 * Whether a message `sources` names directly was edited in Slack at `since`
 * (a database time, as text) or after it. Each message's mark lock is held to
 * the end of the caller's transaction, as lockedDeletedSource holds them: an
 * edit under way is waited for and seen. A web input is not judged at its
 * Slack alias: what was typed on the web is edited nowhere.
 */
export async function directSourceEditedSince(
  tx: Database,
  input: { workspaceId: string; sources: unknown; since: string },
): Promise<boolean> {
  const places = new Map<string, SourcePlace>();
  for (const { place } of sourceSetOf(input.sources).direct) {
    if (place !== null) places.set(placeOrder(place), place);
  }
  const ordered = [...places.keys()].sort();
  for (const name of ordered) {
    const place = places.get(name) as SourcePlace;
    await tx.execute(
      lockSlackSourceMark({ workspaceId: input.workspaceId, ...place }),
    );
    const edited = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM edited_sources
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND team_id = ${place.teamId} AND channel_id = ${place.channelId}
          AND ts = ${place.ts} AND marked_at >= ${input.since}::timestamptz`),
    );
    if (edited.length > 0) return true;
  }
  return false;
}

/**
 * One message a model call read, as the check before a result is written sees
 * it.
 */
export type ReadMessage = {
  ts: string;
  /** Its edit mark as the call read it (marked_at); null for none. */
  editMark: string | null;
  /**
   * A buffered message: its row (null once it went) and the text the call
   * read. None for one whose text is kept nowhere (a reply that became a
   * turn): any edit mark changed what the call read.
   */
  buffered: { inputId: string | null; body: string } | null;
};

/** What became of the messages a call read while it ran. */
export type ReadChanges = {
  /** The ts of the messages read that Slack (or an owner) deleted. */
  deleted: string[];
  /** Whether a context message the call read was deleted. */
  contextDeleted: boolean;
  /** The ts edited since, with the buffer's new text and that edit's time; null when kept nowhere. */
  edited: { ts: string; body: string | null; editedAt: Date | null }[];
  /** Buffered messages read whose row went without a delete. */
  gone: string[];
  /** Each message's edit mark now, for one read again. */
  editMarks: Record<string, string | null>;
  /** Whether a context message the call read was edited since it read. */
  contextEdited: boolean;
};

/**
 * What became of the messages of one channel a model call read, right before
 * its result is written. Each message's mark lock is taken first, in
 * lockedDeletedSource's order, and held to the end of the caller's transaction:
 * a delete or an edit under way is waited for and seen, and one that comes
 * later finds the result written. A buffered message was edited when its row's
 * text is no longer the text read, or its edit mark is not the one read (an
 * edit Slack gave with no text); a message whose text is kept nowhere (never
 * buffered, or its row went without a delete) when it has an edit mark at all.
 * Every write of a result a call made from Slack messages (a judgment record, a
 * summary line) asks this.
 */
/**
 * Waits out every delete and edit mark of the channel in progress and
 * returns the database's time after them. A judgment that reads its context
 * after this sees each such mark, and a later one is dated after it: so a
 * context message's mark since this time is one the judgment did not read.
 */
export async function channelMarksSettledAt(
  db: Database,
  channel: { workspaceId: string; teamId: string; channelId: string },
): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(lockSlackChannelMarks(channel, "exclusive"));
    const [row] = rowsOf<{ at: string }>(
      await tx.execute(sql`SELECT clock_timestamp()::text AS at`),
    );
    if (row === undefined) throw new Error("no clock");
    return row.at;
  });
}

export async function lockedReadChanges(
  tx: Database,
  input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    messages: readonly ReadMessage[];
    /**
     * The other sources the call read (earlier context): a delete of one
     * voids the result as well. A key naming only a web input is judged at
     * its Slack alias.
     */
    context?: readonly SourceKey[];
    /**
     * When the call read its input. A context message edited since voids
     * the result (its text as read is not kept, so its mark's time tells);
     * with `overflow` (the context's sources were cut, so those past the
     * cut are not named), so does any delete or edit in the channel since.
     */
    readAt: SQL;
    overflow?: boolean;
  },
): Promise<ReadChanges> {
  const changes: ReadChanges = {
    deleted: [],
    contextDeleted: false,
    edited: [],
    gone: [],
    editMarks: {},
    contextEdited: false,
  };
  const read = input.messages.map((message) => ({
    teamId: input.teamId,
    channelId: input.channelId,
    ts: message.ts,
  }));
  const context = input.context ?? [];
  const places = new Map<string, SourcePlace>();
  for (const place of read) places.set(placeOrder(place), place);
  for (const key of context) {
    if (key.place !== null) places.set(placeOrder(key.place), key.place);
  }
  if (input.overflow === true) {
    await tx.execute(lockSlackChannelMarks(input, "exclusive"));
  }
  // As lockedDeletedSource: an alias row first, held for share, then marks.
  const unplaced = [
    ...new Set(
      context.flatMap((key) =>
        key.place === null && key.inputId !== null ? [key.inputId] : [],
      ),
    ),
  ].sort();
  if (unplaced.length > 0) {
    const aliases = rowsOf<{
      slack_team_id: string | null;
      slack_channel_id: string | null;
      slack_ts: string | null;
    }>(
      await tx.execute(sql`
        SELECT slack_team_id, slack_channel_id, slack_ts
        FROM conversation_inputs
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND id IN (${sql.join(
            unplaced.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
        ORDER BY id
        FOR SHARE`),
    );
    for (const alias of aliases) {
      if (alias.slack_team_id && alias.slack_channel_id && alias.slack_ts) {
        const place = {
          teamId: alias.slack_team_id,
          channelId: alias.slack_channel_id,
          ts: alias.slack_ts,
        };
        places.set(placeOrder(place), place);
      }
    }
  }
  const ordered = [...places.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, place]) => place);
  if (ordered.length === 0) return changes;
  for (const place of ordered) {
    await tx.execute(
      lockSlackSourceMark({ workspaceId: input.workspaceId, ...place }),
    );
  }
  const tuples = (of: readonly SourcePlace[]) =>
    sql.join(
      of.map(
        (place) =>
          sql`(${place.teamId}::text, ${place.channelId}::text, ${place.ts}::text)`,
      ),
      sql`, `,
    );
  const deleted = new Set(
    rowsOf<{ team_id: string; channel_id: string; ts: string }>(
      await tx.execute(sql`
        SELECT team_id, channel_id, ts FROM deleted_sources
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND (team_id, channel_id, ts) IN (${tuples(ordered)})`),
    ).map((row) =>
      placeOrder({
        teamId: row.team_id,
        channelId: row.channel_id,
        ts: row.ts,
      }),
    ),
  );
  const readOrder = new Set(read.map(placeOrder));
  changes.contextDeleted = [...deleted].some((place) => !readOrder.has(place));
  if (!changes.contextDeleted && input.overflow === true) {
    // Sources past the cut are not named: a delete in the channel since.
    const [since] = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM deleted_sources
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND team_id = ${input.teamId} AND channel_id = ${input.channelId}
          AND marked_at >= ${input.readAt}
        LIMIT 1`),
    );
    changes.contextDeleted = since !== undefined;
  }
  if (input.overflow === true && input.messages.length > 0) {
    // An edit there since, as with deletes.
    const [since] = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM edited_sources
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND team_id = ${input.teamId} AND channel_id = ${input.channelId}
          AND marked_at >= ${input.readAt}
          AND ts NOT IN (${sql.join(
            input.messages.map((message) => sql`${message.ts}`),
            sql`, `,
          )})
        LIMIT 1`),
    );
    if (since !== undefined) changes.contextEdited = true;
  }
  const contextPlaces = ordered.filter(
    (place) =>
      !readOrder.has(placeOrder(place)) && !deleted.has(placeOrder(place)),
  );
  if (contextPlaces.length > 0) {
    const [edited] = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM edited_sources
        WHERE workspace_id = ${input.workspaceId}::uuid
          AND (team_id, channel_id, ts) IN (${tuples(contextPlaces)})
          AND marked_at >= ${input.readAt}
        LIMIT 1`),
    );
    if (edited !== undefined) changes.contextEdited = true;
  }
  const isDeleted = (ts: string) =>
    deleted.has(
      placeOrder({ teamId: input.teamId, channelId: input.channelId, ts }),
    );
  const live = input.messages.filter((message) => !isDeleted(message.ts));
  const rowIds = live.flatMap((message) =>
    message.buffered?.inputId ? [message.buffered.inputId] : [],
  );
  const held = new Map(
    rowIds.length === 0
      ? []
      : rowsOf<{
          id: string;
          body: string | null;
          body_edited_at: Date | string | null;
        }>(
          await tx.execute(sql`
            SELECT id, body, body_edited_at FROM conversation_inputs
            WHERE id IN (${sql.join(
              rowIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )}) AND buffer_expires_at IS NOT NULL`),
        ).map((row) => [row.id, row] as const),
  );
  const marks =
    live.length === 0
      ? []
      : rowsOf<{ ts: string; mark: string }>(
          await tx.execute(sql`
            SELECT ts, marked_at::text AS mark
            FROM edited_sources
            WHERE workspace_id = ${input.workspaceId}::uuid
              AND (team_id, channel_id, ts) IN (${tuples(
                live.map((message) => ({
                  teamId: input.teamId,
                  channelId: input.channelId,
                  ts: message.ts,
                })),
              )})`),
        );
  const marked = new Map(marks.map((row) => [row.ts, row.mark]));
  for (const message of input.messages) {
    if (isDeleted(message.ts)) {
      changes.deleted.push(message.ts);
      continue;
    }
    const row =
      message.buffered?.inputId == null
        ? undefined
        : held.get(message.buffered.inputId);
    const now = row?.body;
    if (message.buffered !== null && typeof now !== "string") {
      changes.gone.push(message.ts);
    }
    const mark = marked.get(message.ts) ?? null;
    changes.editMarks[message.ts] = mark;
    if (typeof now === "string" && now !== message.buffered?.body) {
      // The buffer holds the edit's text.
      const at = row?.body_edited_at ?? null;
      changes.edited.push({
        ts: message.ts,
        body: now,
        editedAt: at === null ? null : new Date(at),
      });
    } else if (
      message.buffered === null ? mark !== null : mark !== message.editMark
    ) {
      // Marked since the read with no new text held (an edit Slack gave
      // without one), or kept nowhere: what was read is out of date.
      changes.edited.push({ ts: message.ts, body: null, editedAt: null });
    }
  }
  return changes;
}

/**
 * Whether a turn of the session has the deleted message among its sources,
 * directly or inherited: lockedDeletedSource read the other way, from a
 * deleted place to the sessions it stops. A key naming only a web input
 * holds the place its input took as its Slack alias. `session` names the
 * sessions row's id column.
 */
export function sessionHoldsSource(session: "s.id", place: SourcePlace): SQL {
  const holdsInput = (part: "direct" | "inherited") =>
    sql`st.sources @> jsonb_build_object('${sql.raw(part)}', jsonb_build_array(jsonb_build_object('input_id', ci.id::text)))`;
  return sql`EXISTS (
    ${sourcedTurnsOf(session)}
      AND (${sourcesHoldPlace(sourcesColumn("st.sources"), place)}
        OR EXISTS (
          SELECT 1 FROM conversation_inputs ci
          WHERE ci.workspace_id = (
              ${workspaceOfSession(session)})
            AND ci.slack_team_id = ${place.teamId}
            AND ci.slack_channel_id = ${place.channelId}
            AND ci.slack_ts = ${place.ts}
            AND (${holdsInput("direct")} OR ${holdsInput("inherited")}))))`;
}

/**
 * When Slack deleted a direct source of a turn: the earliest deleted_at of
 * the messages its `sources` column lists as direct, by their place or, for
 * a key naming only a web input, by the place its input took as its Slack
 * alias (as sessionHoldsSource reads it); null when none was. The read side
 * of lockedDeletedSource, for what a reader withholds: no lock, since a read
 * that misses a delete under way withholds on the next one, and no
 * inherited source, which stops a session and a send but hides nothing (a
 * later turn only inherited it).
 */
export function directSourceDeletedAt(sources: SQL, workspaceId: SQL): SQL {
  const keys = sql`jsonb_array_elements(
      CASE WHEN jsonb_typeof(${sources} -> 'direct') = 'array'
        THEN ${sources} -> 'direct' ELSE '[]'::jsonb END) AS k(key)`;
  return sql`(SELECT min(deleted_at) FROM (
    SELECT d.deleted_at FROM ${keys}
    JOIN deleted_sources d ON d.workspace_id = ${workspaceId}
      AND d.team_id = k.key ->> 'team_id'
      AND d.channel_id = k.key ->> 'channel_id'
      AND d.ts = k.key ->> 'ts'
    UNION ALL
    SELECT d.deleted_at FROM ${keys}
    JOIN conversation_inputs ci ON ci.workspace_id = ${workspaceId}
      AND ci.id = CASE WHEN k.key ->> 'input_id'
        ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (k.key ->> 'input_id')::uuid END
    JOIN deleted_sources d ON d.workspace_id = ci.workspace_id
      AND d.team_id = ci.slack_team_id
      AND d.channel_id = ci.slack_channel_id
      AND d.ts = ci.slack_ts) AS deleted)`;
}

/** directSourceDeletedAt over every source the set lists, inherited ones too. */
export const sourceDeletedAt = (sources: SQL, workspaceId: SQL): SQL =>
  directSourceDeletedAt(
    sql`jsonb_build_object('direct', coalesce(${sources} -> 'direct', '[]'::jsonb)
      || coalesce(${sources} -> 'inherited', '[]'::jsonb))`,
    workspaceId,
  );

/**
 * Whether a text of these sources may be told to a turn that then lists them
 * all as read: a deleted one among them voids that turn's own answer. Past its
 * list, a deleted source would not be seen.
 */
export const sourcesStand = (sources: SQL, workspaceId: SQL): SQL =>
  sql`(NOT coalesce(${sources} ? 'overflow', false)
    AND ${sourceDeletedAt(sources, workspaceId)} IS NULL)`;

/** The session and, back from it, each one it carries the words of, as `went`. */
const carriedOnFrom = (sessionId: SQL): SQL =>
  sql`WITH RECURSIVE went(id) AS (SELECT ${sessionId}
    UNION SELECT wc.from_session_id FROM went
    JOIN session_carried_turns wc ON wc.session_id = went.id)`;

/**
 * Whether what the deleted message `pd` says was only there after `at`, null
 * for never. Words typed on the web are read before Slack has their post, so
 * the time of that post tells nothing; nor does one's whose record went with
 * its conversation, which may have been such.
 */
const postedAfter = (at: SQL): SQL =>
  sql`(coalesce(CASE WHEN pd.ts ~ '^[0-9]{1,12}[.]'
      THEN to_timestamp(split_part(pd.ts, '.', 1)::bigint) > ${at} END, false)
    AND pd.reason <> 'admin_deleted'
    AND NOT EXISTS (SELECT 1 FROM conversation_inputs typed
      WHERE typed.workspace_id = pd.workspace_id
        AND typed.slack_team_id = pd.team_id
        AND typed.slack_channel_id = pd.channel_id
        AND typed.slack_ts = pd.ts AND typed.client_message_id IS NOT NULL))`;

/**
 * Whether a message that the turn can have come from may be gone, though no
 * list names it: any that was there before the turn ended and was deleted
 * since its session first read, in whatever channel. What was handed on with
 * an agent's message was read at a time not known.
 */
const deletedPastCut = (turn: SQL, workspaceId: SQL): SQL =>
  sql`(${carriedOnFrom(sql`${turn}.session_id`)}
    SELECT EXISTS (SELECT 1 FROM went JOIN agent_handoffs ph
        ON ph.receiver_session_id = went.id OR ph.giver_session_id = went.id)
      OR EXISTS (SELECT 1 FROM deleted_sources pd
        WHERE pd.workspace_id = ${workspaceId}
          AND pd.marked_at >= (SELECT least(min(ps.created_at), min(pc.said_at))
            FROM went LEFT JOIN sessions ps ON ps.id = went.id
            LEFT JOIN session_carried_turns pc ON pc.session_id = went.id)
          AND NOT ${postedAfter(sql`${turn}.ended_at`)}))`;

/** Fewer than a cut set holds: what it came from is no longer listed. */
const listsTooFew = (sources: SQL): SQL =>
  sql`((SELECT count(DISTINCT listed.source)
      FROM jsonb_array_elements((${sources} -> 'direct')
        || (${sources} -> 'inherited')) listed(source))
    < ${SOURCE_SET_LIMIT}::int)`;

/**
 * `sourcesStand` of the set of a session's `turn`, one that was cut too: what
 * that left out is not known, so any message it can be of counts.
 */
export const turnSourcesStand = (turn: SQL, workspaceId: SQL): SQL =>
  sql`(${sourceDeletedAt(sql`${turn}.sources`, workspaceId)} IS NULL
    AND CASE WHEN coalesce(${turn}.sources ? 'overflow', false)
      THEN NOT ${listsTooFew(sql`${turn}.sources`)}
        AND NOT ${deletedPastCut(turn, workspaceId)}
      ELSE true END)`;

/** Whether the title was made from the session's first turn, not given. */
export const titleMade = (session: SessionRowName): SQL =>
  sql`coalesce(${sql.raw(session)}.title_source IN ('derived', 'generated'), false)`;

/**
 * The session's title as a turn is told it: one made from the session's first
 * turn only while the sources of that turn `stand`; none that one of
 * `viewers`, whom the turn answers, is not told. With none of them known, it
 * is told as to nobody.
 */
export const toldTitle = (
  session: SessionRowName,
  stand: SQL,
  db: Database,
  viewers: readonly SessionViewer[],
): SQL => {
  const s = sql.raw(session);
  const to = viewers.length > 0 ? viewers : [{ userId: null, apiKeyId: null }];
  return sql`(CASE WHEN (NOT ${titleMade(session)} OR ${stand})
      AND NOT (${sql.join(
        to.map((viewer) => routineTitleWithheld(db, viewer, session)),
        sql` OR `,
      )})
    THEN ${s}.title END)`;
};

/**
 * When Slack deleted a direct source of the session's first turn, whose
 * instruction a derived or generated title was cut or made from; null when
 * none was. `session` names a sessions row as the query calls it.
 */
export function firstTurnDeletedAt(session: SessionRowName): SQL {
  const s = sql.raw(session);
  return sql`(SELECT ${directSourceDeletedAt(sql.raw("tt.sources"), sql`${s}.workspace_id`)}
    ${fromFirstSourcedTurn(session)})`;
}

/**
 * firstTurnDeletedAt for a derived or generated title; null for a title a
 * person gave.
 */
export function titleDeletedAt(session: SessionRowName): SQL {
  const s = sql.raw(session);
  return sql`(CASE WHEN ${s}.title_source IN ('derived', 'generated')
    THEN ${firstTurnDeletedAt(session)} END)`;
}

/** The session's title as `reader` is served it: none once withheld. */
export function servedTitle(session: SessionRowName, reader: TitleReader): SQL {
  const told =
    reader === "posted"
      ? sql``
      : sql` AND NOT ${routineTitleWithheld(reader.db, reader.viewer, session)}`;
  return sql`(CASE WHEN ${titleDeletedAt(session)} IS NULL${told} THEN ${sql.raw(session)}.title END)`;
}
