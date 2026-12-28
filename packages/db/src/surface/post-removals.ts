import {
  SLACK_NOTICE_KINDS,
  type SlackNoticeName,
  slackNoticeShown,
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

const NAMES = (
  Object.keys(SLACK_NOTICE_KINDS) as (keyof typeof SLACK_NOTICE_KINDS)[]
).filter(
  (name): name is Extract<SlackNoticeName, keyof typeof SLACK_NOTICE_KINDS> =>
    SLACK_NOTICE_KINDS[name].kind !== "part",
);

/**
 * The notices that go with what they are of: every one that is no record. A
 * line on what was under way that stays, saying how it ended, is one too: the
 * answers under it are read from it.
 */
const GOES = NAMES.filter((name) => {
  const { kind, later } = slackNoticeShown(name);
  return kind !== "log" && !(kind === "going" && later === "result");
});
/** Those the redraw takes down itself, once their thing is over. */
const TAKEN_DOWN = GOES.filter(
  (name) => slackNoticeShown(name).later === "gone",
);

/**
 * Books the notices still up among outbox rows `o` that `these` picks to be
 * taken down, before the rows go or are emptied. Not the agent's words or a
 * person's, which name no notice, nor what one person alone was shown, which
 * Slack takes no delete of; nor a request's card that says how it was settled,
 * which is a record by then; nor a line for handed-on work, whose own reader
 * keeps it. A post is what its last row made of it.
 */
export async function bookPostRemovals(
  tx: Database,
  these: SQL,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO slack_post_removals
      (workspace_id, slack_app_id, installation_id, channel_id, ts)
    SELECT o.workspace_id, o.slack_app_id, o.installation_id,
      CASE WHEN o.body ? 'by_dm' THEN coalesce(o.slack_user_id, o.channel_id)
        ELSE o.channel_id END,
      o.slack_ts
    FROM slack_outbox o
    JOIN slack_installations i ON i.id = o.installation_id
    WHERE ${these}
      AND i.status <> 'revoked'
      AND o.status = 'sent' AND o.slack_ts IS NOT NULL
      AND o.body ->> 'tells' IN (${sqlLiterals(GOES)})
      AND o.kind <> 'handoff_line'
      AND (o.kind <> 'notice' OR o.body ? 'by_dm')
      AND NOT coalesce(o.settle_state = 'settled'
        AND o.settle_rendered IS NOT NULL
        AND (o.kind = 'input_notice'
          OR o.body ->> 'tells' IN (${sqlLiterals(TAKEN_DOWN)})), false)
      AND NOT EXISTS (
        SELECT 1 FROM slack_outbox later
        WHERE later.channel_id = o.channel_id AND later.slack_ts = o.slack_ts
          AND later.installation_id = o.installation_id
          AND later.status = 'sent' AND later.seq > o.seq)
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
      }>(
        await db.execute(sql`
          UPDATE slack_post_removals r
          SET tries = r.tries + 1, next_at = now() + ${WAIT}
          WHERE r.id = (
            SELECT p.id FROM slack_post_removals p WHERE p.next_at <= now()
            ORDER BY p.next_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING r.id, r.workspace_id, r.slack_app_id, r.channel_id, r.ts`),
      );
      return row === undefined
        ? null
        : {
            id: row.id,
            workspaceId: row.workspace_id,
            appId: row.slack_app_id,
            channelId: row.channel_id,
            messageTs: row.ts,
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
