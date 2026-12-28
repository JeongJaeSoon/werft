import {
  openWithKey,
  type SecretBox,
  SecretDecryptError,
  sealWithKey,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { lockSlackSourceMark } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The text of a Slack message edited before the message itself was taken: kept
// sealed on its edit mark, put into the message's waiting inbox rows, and let
// go once none waits any more, however the last one ended, or once the message
// is deleted or late.

/** How long an edited text waits for its message, from the edit. */
export const EDITED_TEXT_RETENTION_MS = 15 * 60_000;

/** The key an edited text is sealed under: had before the transaction it is for. */
export const editedTextKey = (box: SecretBox): Promise<Buffer> =>
  box.useKey("slack-edited-text");

/** What keeps and reads edited texts. */
export type EditedTexts = {
  secretKey: SecretBox;
  /** A waiting row's payload with the edited text in place of its own. */
  rewrite(
    payload: Record<string, unknown>,
    edit: { text: string; at: Date },
    botUserId: string | null,
  ): { payload: { event: { type: string } }; stopWord: boolean };
};

/** One Slack message in one workspace. */
export type EditedPlace = {
  workspaceId: string;
  teamId: string;
  channelId: string;
  ts: string;
};

/** An edited text as intake hands it over for a message still to be taken. */
export type EditedOriginal = {
  agentId: string;
  text: string;
  /** The thread of the message, as its inbox row keeps it. */
  conversationKey: string;
  /** The Slack id of the person who wrote it. */
  authorUserId: string;
};

const placeKey = (place: EditedPlace) =>
  sql`(${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId}, ${place.ts})`;

/** The inbox rows, as `e`, in which an app waits to hand on the message. */
const waitingRowsOf = (place: EditedPlace) => sql`
  SELECT 1 FROM slack_inbound_events e
  WHERE e.status = 'received'
    AND e.workspace_id = ${place.workspaceId}::uuid
    AND e.team_id = ${place.teamId}
    AND e.payload->'event'->>'channel' = ${place.channelId}
    AND e.payload->'event'->>'ts' = ${place.ts}`;

/**
 * Whether the agent's inbox is done with the message: a row of it ended and
 * none waits. An ended row keeps no message's ts, only its thread, its writer
 * and Slack's time, so any the same person wrote there from the message on
 * counts as it; one dropped keeps no thread either.
 */
export async function messageEnded(
  tx: Database,
  place: EditedPlace,
  original: EditedOriginal,
): Promise<boolean> {
  const own = sql`e.agent_id = ${original.agentId}::uuid`;
  const waits = await tx.execute(
    sql`${waitingRowsOf(place)} AND ${own} LIMIT 1`,
  );
  if (rowsOf(waits).length > 0) return false;
  const since = sql`${own}
    AND e.event_type IN ('message', 'app_mention')
    AND COALESCE(e.event_time, e.received_at)
      >= to_timestamp(floor(${place.ts}::numeric)::double precision)`;
  // Its two halves apart: slack_inbound_events_thread_received_idx finds the
  // first, and only a message with no row there asks for the second.
  const ended = await tx.execute(sql`
    SELECT 1 FROM slack_inbound_events e
    WHERE e.conversation_key = ${original.conversationKey}
      AND e.from_bot IS NOT TRUE AND e.status <> 'received' AND ${since}
      AND (e.author_user_id IS NULL
        OR e.author_user_id = ${original.authorUserId})
    LIMIT 1`);
  if (rowsOf(ended).length > 0) return true;
  const dropped = await tx.execute(sql`
    SELECT 1 FROM slack_inbound_events e
    WHERE e.status = 'dropped' AND ${since}
      AND e.author_user_id = ${original.authorUserId}
    LIMIT 1`);
  return rowsOf(dropped).length > 0;
}

// Bound to its edit too: an older version of Werft moves the mark's time and
// leaves the text, which then opens no more.
const aadOf = (place: EditedPlace, at: Date) =>
  Buffer.from(
    JSON.stringify([
      "edited_sources",
      place.workspaceId,
      place.teamId,
      place.channelId,
      place.ts,
      at.getTime(),
    ]),
    "utf8",
  );

export const sealEditedText = (
  key: Buffer,
  place: EditedPlace,
  at: Date,
  text: string,
) => sealWithKey(key, aadOf(place, at), text);

/** Null for one that does not open, as after a change of the master key. */
function openEditedText(
  key: Buffer,
  place: EditedPlace,
  at: Date,
  sealed: { nonce: Uint8Array; ciphertext: Uint8Array },
): string | null {
  try {
    return openWithKey(key, aadOf(place, at), {
      nonce: Buffer.from(sealed.nonce),
      ciphertext: Buffer.from(sealed.ciphertext),
    });
  } catch (error) {
    if (error instanceof SecretDecryptError) return null;
    throw error;
  }
}

/**
 * Gives the message's waiting inbox rows its edited text, when an edit was
 * marked before they were taken. Called after the commit of what may have
 * made it so, an edit or a row: whichever commits last finds the other.
 *
 * A row in flight is left to its pass, which asks again as it gives the row
 * back. So is one whose agent took the message already: its edits follow the
 * input. An app_mention of such a message is the second event of one the edit
 * may have taken the mention from, so it ends here, its text read by no one.
 */
export async function applyEditedText(
  db: Database,
  texts: EditedTexts,
  place: EditedPlace,
): Promise<void> {
  const [marked] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM edited_sources
      WHERE (workspace_id, team_id, channel_id, ts) = ${placeKey(place)}`),
  );
  if (marked === undefined) return;
  const key = await editedTextKey(texts.secretKey);
  await db.transaction(async (tx) => {
    await tx.execute(lockSlackSourceMark(place));
    const rows = rowsOf<{
      id: string;
      payload: Record<string, unknown>;
      bot_user_id: string | null;
      taken: boolean;
      edited_at: Date | string;
      nonce: Uint8Array | null;
      ciphertext: Uint8Array | null;
    }>(
      await tx.execute(sql`
        SELECT e.id, e.payload, m.edited_at,
          m.edited_nonce AS nonce, m.edited_ciphertext AS ciphertext,
          (SELECT i.bot_user_id FROM slack_installations i
            WHERE i.app_id = e.app_id AND i.team_id = e.team_id) AS bot_user_id,
          EXISTS (
            SELECT 1 FROM conversation_inputs c
            WHERE c.agent_id = e.agent_id AND c.slack_team_id = m.team_id
              AND c.slack_channel_id = m.channel_id AND c.slack_ts = m.ts
          ) AS taken
        FROM edited_sources m
        JOIN slack_inbound_events e ON e.workspace_id = m.workspace_id
          AND e.team_id = m.team_id
          AND e.payload->'event'->>'channel' = m.channel_id
          AND e.payload->'event'->>'ts' = m.ts
        WHERE (m.workspace_id, m.team_id, m.channel_id, m.ts) = ${placeKey(place)}
          AND e.status = 'received'
          AND e.event_type IN ('message', 'app_mention')
          AND (e.claim_token IS NULL OR e.lease_expires_at <= now())
          AND NOT e.payload->'event' ? 'text_withheld'
        FOR UPDATE OF e SKIP LOCKED`),
    );
    for (const row of rows) {
      if (row.taken) {
        await tx.execute(sql`
          UPDATE slack_inbound_events
          SET status = 'processed', payload = NULL, next_attempt_at = NULL,
            claim_token = NULL, lease_expires_at = NULL
          WHERE id = ${row.id}::uuid AND event_type = 'app_mention'
            AND attempts = 0`);
        await releaseUnawaited(tx, place);
        continue;
      }
      if (row.nonce === null || row.ciphertext === null) continue;
      const at = new Date(row.edited_at);
      const text = openEditedText(key, place, at, {
        nonce: row.nonce,
        ciphertext: row.ciphertext,
      });
      if (text === null) {
        // Else the row would wait for it each time it is taken up.
        await dropEditedText(tx, place);
        return;
      }
      const { payload, stopWord } = texts.rewrite(
        row.payload,
        { text, at },
        row.bot_user_id,
      );
      await tx.execute(sql`
        UPDATE slack_inbound_events
        SET payload = ${JSON.stringify(payload)}::jsonb,
          event_type = ${payload.event.type},
          stop_word = ${stopWord ? true : null}::boolean
        WHERE id = ${row.id}::uuid`);
    }
  });
}

async function dropEditedText(
  tx: Database,
  place: EditedPlace,
  only = sql`true`,
): Promise<void> {
  await tx.execute(sql`
    UPDATE edited_sources SET edited_nonce = NULL, edited_ciphertext = NULL
    WHERE (workspace_id, team_id, channel_id, ts) = ${placeKey(place)}
      AND edited_ciphertext IS NOT NULL AND ${only}`);
}

/**
 * Lets go of the message's edited text unless an inbox row of it still waits,
 * another agent's too: that one ends in its turn and asks again. An agent
 * whose event of the message has not come by then is not waited for. For a
 * caller that ended a row and holds the message's mark lock.
 */
export const releaseUnawaited = (tx: Database, place: EditedPlace) =>
  dropEditedText(tx, place, sql`NOT EXISTS (${waitingRowsOf(place)})`);

/**
 * `releaseUnawaited` for rows whose end has committed. Under the mark's lock:
 * an edit being marked meanwhile either sees the end or is seen here.
 */
export async function releaseEditedTexts(
  db: Database,
  places: readonly EditedPlace[],
): Promise<void> {
  for (const place of places) {
    await db.transaction(async (tx) => {
      await tx.execute(lockSlackSourceMark(place));
      await releaseUnawaited(tx, place);
    });
  }
}

/**
 * Lets go of the texts whose message did not come in time, up to `limit`; the
 * mark stays. Returns how many; a dry run counts them.
 */
export async function purgeLateEditedTexts(
  db: Database,
  options: { limit: number; dryRun: boolean },
): Promise<number> {
  const late = sql`
    SELECT workspace_id, team_id, channel_id, ts FROM edited_sources
    WHERE edited_ciphertext IS NOT NULL
      AND marked_at < now() - make_interval(secs => ${EDITED_TEXT_RETENTION_MS / 1000})
    ORDER BY marked_at
    LIMIT ${options.limit}`;
  const gone = await db.execute(
    options.dryRun
      ? late
      : sql`
        UPDATE edited_sources SET edited_nonce = NULL, edited_ciphertext = NULL
        WHERE (workspace_id, team_id, channel_id, ts) IN (${late} FOR UPDATE SKIP LOCKED)
        RETURNING ts`,
  );
  return rowsOf(gone).length;
}
