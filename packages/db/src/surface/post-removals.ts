import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_KINDS,
  type SlackNoticeName,
  slackNoticeEmptied,
  slackNoticeShown,
  userLocaleSchema,
} from "@werft-ai/contracts";
import {
  SURFACE_POST_REMOVAL_KEPT_DAYS,
  type SurfacePostRemovalStore,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { ms } from "./slack-shared.ts";
import { runOutcomeOfRow } from "./standing-rows.ts";

const NAMES = (
  Object.keys(SLACK_NOTICE_KINDS) as (keyof typeof SLACK_NOTICE_KINDS)[]
).filter(
  (name): name is Extract<SlackNoticeName, keyof typeof SLACK_NOTICE_KINDS> =>
    SLACK_NOTICE_KINDS[name].kind !== "part",
);

/** Those the redraw takes down itself, once their thing is over. */
const TAKEN_DOWN = NAMES.filter(
  (name) => slackNoticeShown(name).later === "gone",
);
/** The first line of a routine's run. */
const RUN_LINE: SlackNoticeName = "routineLabel";

/** What a row may hold beside its words and still show those alone. */
const SHOWN_AS_WORDS = [
  "text",
  "tells",
  "locale",
  "by_dm",
  "under_stop",
  "progress_only",
  "receipt_ids",
  "thread_if_refused",
];
/** Marks of a post drawn again while its thing still holds. */
const UP =
  /^(?:open\w*|reject_only\w*|waitStopped|waitForWords|waitOff|waitOffHeld|muted|now:.*|said:.*|foot:.*)$/;

/**
 * Books the notices still up among outbox rows `o` that `these` picks, before
 * the rows go or are emptied: to be taken down, or to say only that their
 * thing is over (`slackNoticeEmptied`). Not the agent's words or a person's,
 * which name no notice, nor what one person alone was shown, which Slack takes
 * no edit of; nor a line for handed-on work, whose own reader keeps it. A post
 * is what its last row made of it.
 */
export async function bookPostRemovals(
  tx: Database,
  these: SQL,
): Promise<void> {
  const up = rowsOf<{
    id: string;
    tells: SlackNoticeName;
    locale: string | null;
    text: string | null;
    bare: boolean;
    settled: string | null;
    request: boolean;
  }>(
    await tx.execute(sql`
    SELECT o.id, o.body ->> 'tells' AS tells, o.body ->> 'locale' AS locale,
      o.body ->> 'text' AS text,
      o.settle_rendered IS NULL
        AND (o.body - ARRAY[${sqlLiterals(SHOWN_AS_WORDS)}]) = '{}'::jsonb AS bare,
      CASE WHEN o.settle_state = 'settled' THEN o.settle_rendered END AS settled,
      o.kind = 'input_notice' AS request
    FROM slack_outbox o
    JOIN slack_installations i ON i.id = o.installation_id
    WHERE ${these}
      AND i.status <> 'revoked'
      AND o.status = 'sent' AND o.slack_ts IS NOT NULL
      AND o.body ->> 'tells' IN (${sqlLiterals(NAMES)})
      AND o.kind <> 'handoff_line'
      AND (o.kind <> 'notice' OR o.body ? 'by_dm')
      AND NOT coalesce(o.settle_state = 'settled'
        AND o.settle_rendered IS NOT NULL
        AND o.body ->> 'tells' IN (${sqlLiterals(TAKEN_DOWN)}), false)
      AND NOT EXISTS (
        SELECT 1 FROM slack_outbox later
        WHERE later.channel_id = o.channel_id AND later.slack_ts = o.slack_ts
          AND later.installation_id = o.installation_id
          AND later.status = 'sent' AND later.seq > o.seq)`),
  );
  const booked: { id: string; tells: string | null; says: string | null }[] =
    [];
  for (const row of up) {
    const locale = userLocaleSchema.safeParse(row.locale);
    const next = slackNoticeEmptied({
      tells: row.tells,
      locale: locale.success ? locale.data : DEFAULT_USER_LOCALE,
      text: row.text ?? "",
      bare: row.bare,
      settled:
        row.settled === null || UP.test(row.settled) ? null : row.settled,
      request: row.request,
      run: row.tells === RUN_LINE ? await runOutcomeOfRow(tx, row.id) : null,
    });
    if (next === "as_is") continue;
    const { tells, text } =
      next === "gone" ? { tells: null, text: null } : next;
    booked.push({ id: row.id, tells, says: text });
  }
  if (booked.length === 0) return;
  await tx.execute(sql`
    INSERT INTO slack_post_removals
      (workspace_id, slack_app_id, installation_id, channel_id, ts, tells, says)
    SELECT o.workspace_id, o.slack_app_id, o.installation_id,
      CASE WHEN o.body ? 'by_dm' THEN coalesce(o.slack_user_id, o.channel_id)
        ELSE o.channel_id END,
      o.slack_ts, b.tells, b.says
    FROM jsonb_to_recordset(${JSON.stringify(booked)}::jsonb)
      AS b(id uuid, tells text, says text)
    JOIN slack_outbox o ON o.id = b.id
    ON CONFLICT DO NOTHING`);
}

/** The wait before the next try: a minute, then four times as long, up to a day. */
const WAIT = sql`least(interval '1 minute' * power(4, least(r.tries, 8)), interval '1 day')`;

export function createPostgresPostRemovalStore(
  db: Database,
): SurfacePostRemovalStore {
  return {
    async next() {
      await db.execute(sql`
        DELETE FROM slack_post_removals r
        WHERE r.next_at <= now()
          AND (r.created_at <= now()
              - make_interval(days => ${SURFACE_POST_REMOVAL_KEPT_DAYS}::int)
            OR EXISTS (SELECT 1 FROM slack_installations i
              WHERE i.id = r.installation_id AND i.status = 'revoked'))`);
      const [row] = rowsOf<{
        id: string;
        workspace_id: string;
        slack_app_id: string;
        channel_id: string;
        ts: string;
        tells: SlackNoticeName | null;
        says: string | null;
      }>(
        await db.execute(sql`
          UPDATE slack_post_removals r
          SET tries = r.tries + 1, next_at = now() + ${WAIT}
          WHERE r.id = (
            SELECT p.id FROM slack_post_removals p WHERE p.next_at <= now()
            ORDER BY p.next_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING r.id, r.workspace_id, r.slack_app_id, r.channel_id, r.ts,
            r.tells, r.says`),
      );
      return row === undefined
        ? null
        : {
            id: row.id,
            workspaceId: row.workspace_id,
            appId: row.slack_app_id,
            channelId: row.channel_id,
            messageTs: row.ts,
            says:
              row.tells === null || row.says === null
                ? null
                : { tells: row.tells, text: row.says },
          };
    },
    async done(id) {
      await db.execute(
        sql`DELETE FROM slack_post_removals WHERE id = ${id}::uuid`,
      );
    },
    async waits(id, waitMs) {
      await db.execute(sql`
        UPDATE slack_post_removals SET next_at = greatest(next_at, now() + ${ms(waitMs)})
        WHERE id = ${id}::uuid`);
    },
  };
}
