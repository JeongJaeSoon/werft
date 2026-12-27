import {
  derivedSecretKey,
  openWithKey,
  type SealedSecret,
  SecretDecryptError,
  type SecretKey,
  sealWithKey,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { lockSlackSourceMark } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// The text of a Slack message edited before the message itself was taken: kept
// sealed on its edit mark, put into the message's waiting inbox row, and let
// go once the message is taken, deleted or late.

/** How long an edited text waits for its message, from the edit. */
export const EDITED_TEXT_RETENTION_MS = 15 * 60_000;

/** What the master key is derived under for an edited text. */
const EDITED_TEXT_KEY_USE = "slack-edited-text";

/** What keeps and reads edited texts. */
export type EditedTexts = {
  secretKey: SecretKey;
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

const placeKey = (place: EditedPlace) =>
  sql`(${place.workspaceId}::uuid, ${place.teamId}, ${place.channelId}, ${place.ts})`;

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
  key: SecretKey,
  place: EditedPlace,
  at: Date,
  text: string,
): SealedSecret =>
  sealWithKey(
    derivedSecretKey(key, EDITED_TEXT_KEY_USE),
    aadOf(place, at),
    text,
  );

/** Null for one that does not open, as after a change of the master key. */
function openEditedText(
  key: SecretKey,
  place: EditedPlace,
  at: Date,
  sealed: { nonce: Uint8Array; ciphertext: Uint8Array },
): string | null {
  try {
    return openWithKey(
      derivedSecretKey(key, EDITED_TEXT_KEY_USE),
      aadOf(place, at),
      {
        nonce: Buffer.from(sealed.nonce),
        ciphertext: Buffer.from(sealed.ciphertext),
      },
    );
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
        continue;
      }
      if (row.nonce === null || row.ciphertext === null) continue;
      const at = new Date(row.edited_at);
      const text = openEditedText(texts.secretKey, place, at, {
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

/** Lets go of the message's edited text: the message was taken. */
export async function dropEditedText(
  db: Database,
  place: EditedPlace,
): Promise<void> {
  await db.execute(sql`
    UPDATE edited_sources SET edited_nonce = NULL, edited_ciphertext = NULL
    WHERE (workspace_id, team_id, channel_id, ts) = ${placeKey(place)}
      AND edited_ciphertext IS NOT NULL`);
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
