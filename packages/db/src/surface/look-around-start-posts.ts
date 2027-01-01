import { slackNoticeSaid, type UserLocale } from "@werft-ai/contracts";
import type { SurfaceOutboxStatus } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** How long a press waits for its post to be in Slack. */
const WAIT_MS = 20_000;
const LOOK_EVERY_MS = 100;

/** Why a post nobody waits for any longer never went up. */
export const START_POST_LATE_CODE = "start_post_late";

type Row = { status: SurfaceOutboxStatus; slack_ts: string | null };

/**
 * Puts up, through the outbox, the post a look-around proposal's task works
 * under, and answers its ts once Slack has it: null when it did not go up in
 * time, and then it never does. One whose send was under way then is found by
 * the next press, which puts up no other.
 */
export function createPostgresLookAroundStartPosts(
  db: Database,
  { waitMs = WAIT_MS }: { waitMs?: number } = {},
) {
  const rowOf = async (from: Database, key: string) =>
    rowsOf<Row>(
      await from.execute(sql`
        SELECT status, slack_ts FROM slack_outbox WHERE dedupe_key = ${key}`),
    )[0];
  /** The row of this start that may be in Slack or still go, else a new one. */
  const queued = (input: StartPost) =>
    db.transaction(async (tx) => {
      const [start] = rowsOf<{ at: string }>(
        await tx.execute(sql`
          SELECT (extract(epoch FROM started_at) * 1000)::bigint::text AS at
          FROM task_proposals
          WHERE id = ${input.proposalId}::uuid AND state = 'started'
          FOR UPDATE`),
      );
      if (start === undefined) return null;
      for (let tries = 0; ; tries += 1) {
        const key = `look_around_start:${input.proposalId}:${start.at}:${tries}`;
        const row = await rowOf(tx, key);
        if (row !== undefined) {
          if (["pending", "sending", "sent"].includes(row.status)) return key;
          continue;
        }
        await createPostgresSlackOutboxStore(tx).enqueue({
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          appId: input.appId,
          installationId: input.installationId,
          kind: "routine_notice",
          channelId: input.channelId,
          threadTs: "",
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            ...slackNoticeSaid(input.locale, {
              message: "lookAroundStartPost",
            }),
            locale: input.locale,
          },
          dedupeKey: key,
        });
        await wakeSlack(tx, "outbox");
        return key;
      }
    });
  return async (input: StartPost): Promise<string | null> => {
    const key = await queued(input);
    if (key === null) return null;
    const until = Date.now() + waitMs;
    for (;;) {
      const row = await rowOf(db, key);
      if (row?.status === "sent") return row.slack_ts;
      if (row?.status !== "pending" && row?.status !== "sending") return null;
      if (Date.now() >= until) break;
      await Bun.sleep(LOOK_EVERY_MS);
    }
    // One a pass has taken may be on its way: it is left to that pass.
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'failed',
        error_code = ${START_POST_LATE_CODE}
      WHERE dedupe_key = ${key} AND status = 'pending' AND claim_token IS NULL`);
    const last = await rowOf(db, key);
    return last?.status === "sent" ? last.slack_ts : null;
  };
}

type StartPost = {
  proposalId: string;
  workspaceId: string;
  agentId: string;
  /** The agent's Slack app, by its row. */
  appId: string;
  installationId: string;
  channelId: string;
  locale: UserLocale;
};
