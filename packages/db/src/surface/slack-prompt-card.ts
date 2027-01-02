import {
  DEFAULT_USER_LOCALE,
  type TaskProposalState,
  type UserLocale,
  type WorkspaceId,
} from "@werft-ai/contracts";
import type {
  SurfaceCardIntroductionItem,
  SurfaceCardProposal,
  SurfaceCardSettleStore,
  SurfacePromptCard,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import { stopsHandedOn } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { linkedAccounts, users } from "../schema.ts";
import {
  answerSurfaceOf,
  createPostgresPendingRequests,
  sessionIsPrivate,
  timeWaitsForWord,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  canTurnOn,
  getWait,
  heldByStop,
  pullRequestOf,
  repliesOff,
  waitHeldByStop,
} from "../waits/index.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { nameableIn } from "./post-foot.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

/**
 * A posted card's request as stored, for its redraw: in the card's own
 * language, with where and by whom it was decided. Null for a key that
 * names no card, or a request outside the owner's sessions.
 */
export async function promptCardOf(
  db: Database,
  row: {
    ownerId: string;
    workspaceId: string;
    teamId: string;
    dedupeKey: string;
    body: unknown;
    sessionId: string;
    /** The post drawn, to say a name where it may. */
    post?: Parameters<typeof nameableIn>[1];
  },
): Promise<SurfacePromptCard | null> {
  const [prefix, , ...rest] = row.dedupeKey.split(":");
  const requestId = rest.join(":");
  let display: SurfacePromptCard["display"] | null = null;
  let decidedVia: SurfacePromptCard["decidedVia"] = null;
  if (prefix === "prompt") {
    display = await createPostgresPendingRequests(db, {
      ...conversationSessionSourceParticipation,
      notices: slackSessionThreadNotices,
      ...stopsHandedOn,
      // A card is only drawn here.
      remindersStopped: async () => {},
      withheldTurns: judgedTurnsOf,
    }).displayOf(row.ownerId, row.sessionId, requestId);
    if (display === null) return null;
    const surface = await answerSurfaceOf(db, requestId, row.sessionId);
    decidedVia =
      surface === null ? null : surface === "slack" ? "slack" : "web";
  }
  if (display === null) return null;
  let deciderSlackUserId: string | null = null;
  if (display.decidedByUserId !== null) {
    const [linked] = await db
      .select({ slackUserId: linkedAccounts.externalUserId })
      .from(linkedAccounts)
      .where(
        and(
          eq(linkedAccounts.workspaceId, row.workspaceId),
          eq(linkedAccounts.userId, display.decidedByUserId),
          eq(linkedAccounts.provider, "slack"),
          eq(linkedAccounts.externalTenant, row.teamId),
          eq(linkedAccounts.status, "active"),
        ),
      )
      .limit(1);
    deciderSlackUserId = linked?.slackUserId ?? null;
  }
  const { decidedByUserId } = display;
  const [decider] =
    decidedByUserId !== null &&
    row.post !== undefined &&
    (await nameableIn(db, row.post))
      ? await db
          .select({ name: users.displayName })
          .from(users)
          .where(eq(users.id, decidedByUserId))
      : [];
  const body = row.body as {
    locale?: UserLocale;
    link_url?: string;
    mention_user_ids?: string[];
  };
  return {
    locale: body.locale ?? DEFAULT_USER_LOCALE,
    linkUrl: body.link_url ?? null,
    decidedVia,
    deciderSlackUserId,
    deciderName: decider?.name ?? null,
    mentionUserIds: body.mention_user_ids ?? [],
    display,
  };
}

/** `promptCardOf` for a press: with who the card was posted among and who sees its session. */
export async function pressedCardOf(
  db: Database,
  {
    conversationScope,
    ...row
  }: Parameters<typeof promptCardOf>[1] &
    Required<Pick<SurfacePromptCard, "conversationScope">>,
): Promise<SurfacePromptCard | null> {
  const drawn = await promptCardOf(db, row);
  return drawn === null
    ? null
    : {
        ...drawn,
        conversationScope,
        sessionShared: !(await sessionIsPrivate(db, row.sessionId)),
      };
}

/**
 * A task proposal's post, a look-around proposal's card or a routine draft's,
 * as its redraw reads it; null for any other row, or a proposal that is gone.
 * Its starter is named only by their Slack account linked in the post's own
 * team. A routine has no session.
 */
export async function proposalCardOf(
  db: Database,
  outboxId: string,
): Promise<SurfaceCardProposal | null> {
  const [item] = await proposalsOfCard(
    db,
    outboxId,
    sql`o.kind IN ('task_proposal', 'routine_proposal', 'look_around_proposal')`,
  );
  return item === undefined
    ? null
    : {
        state: item.state,
        sessionId: item.sessionId,
        starterSlackUserId: item.starterSlackUserId,
        startPostTs: item.startPostTs,
        ...(item.agentDeleted ? { agentDeleted: true } : {}),
      };
}

/**
 * The tasks a channel introduction's post offers as its redraw reads them,
 * in the order they were offered; none for any other row.
 */
const introductionCardOf = (db: Database, outboxId: string) =>
  proposalsOfCard(db, outboxId, sql`o.kind = 'channel_introduction'`);

/**
 * Whether the wait the line in outbox row `row` tells of is still open, and
 * true of any other row: the line keeps its [Turn off] until then, and one
 * not posted by then is not posted at all. A `sent` one stays while the
 * replies it told of are off and may be turned on, now or later.
 */
export const noWaitEnded = (row: SQL, sent: boolean): SQL => sql`(
  ${row}.body ->> 'wait_id' IS NULL OR EXISTS (
    SELECT 1 FROM agent_waits w
    WHERE w.id = (${row}.body ->> 'wait_id')::uuid
      AND (w.state <> 'ended' OR (${sql.raw(String(sent))} AND ${repliesOff}))))`;

/** Whether wait `w`, for a time, goes with a person's next words, come or not. */
const heldForWords = (db: Database) => sql<boolean>`(
  w.state IN ('waiting', 'waking') AND ${timeWaitsForWord(db, sql`w.id`)})`;

/**
 * Whether the line in outbox row `o` says that a stop holds its wait when none
 * does, or the other way round, or says it of the other kind of stop. One
 * turned off that may be turned on again is such a stop too.
 */
export const stopUntold = (db: Database) => sql`(
  o.body ->> 'wait_id' IS NOT NULL AND coalesce((
      SELECT CASE WHEN ${waitHeldByStop} THEN 'waitStopped'
        WHEN ${heldForWords(db)} THEN 'waitForWords'
        WHEN ${canTurnOn} THEN 'waitOff'
        WHEN ${repliesOff} THEN 'waitOffHeld' END
      FROM agent_waits w WHERE w.id = (o.body ->> 'wait_id')::uuid), 'open')
    <> CASE WHEN o.settle_rendered IN ('waitStopped', 'waitForWords', 'waitOff', 'waitOffHeld')
      THEN o.settle_rendered ELSE 'open' END)`;

/** What the redraw of a card that no prompt asks for reads. */
export const cardReadsOf = (
  db: Database,
): Pick<SurfaceCardSettleStore, "proposal" | "introduction" | "wait"> => ({
  proposal: (claim) => proposalCardOf(db, claim.id),
  introduction: (claim) => introductionCardOf(db, claim.id),
  async wait({ body, workspaceId }) {
    const wait =
      body.wait_id === undefined
        ? null
        : await getWait(db, workspaceId as WorkspaceId, body.wait_id);
    if (wait === null) return null;
    const { target, endReason, expiresAt } = wait;
    const [now] = rowsOf<{ held: boolean; can_turn_on: boolean; off: boolean }>(
      await db.execute(sql`
        SELECT ${heldForWords(db)} AS held, ${canTurnOn} AS can_turn_on,
          ${repliesOff} AS off
        FROM agent_waits w
        WHERE w.id = ${wait.id}::uuid`),
    );
    return {
      kind: target.kind,
      pullRequestNumber: pullRequestOf(target)?.pullRequestNumber ?? null,
      ...(target.kind === "time" && { dueAt: target.dueAt }),
      expiresAt,
      endReason,
      canTurnOn: now?.can_turn_on === true,
      repliesOff: now?.off === true,
      stopped: heldByStop(wait),
      heldForWords: now?.held === true,
    };
  },
});

async function proposalsOfCard(
  db: Database,
  outboxId: string,
  ofKind: SQL,
): Promise<SurfaceCardIntroductionItem[]> {
  const rows = rowsOf<{
    id: string;
    state: TaskProposalState;
    session_id: string | null;
    starter_slack_user_id: string | null;
    start_post_ts: string | null;
    agent_deleted: boolean;
  }>(
    await db.execute(sql`
      SELECT p.id, p.state, p.started_session_id::text AS session_id,
        p.start_post_ts,
        (SELECT la.external_user_id FROM linked_accounts la
          JOIN slack_installations si ON si.id = o.installation_id
          WHERE la.workspace_id = o.workspace_id
            AND la.user_id = p.started_by_user_id
            AND la.provider = 'slack' AND la.status = 'active'
            AND la.external_tenant = si.team_id
          LIMIT 1) AS starter_slack_user_id,
        EXISTS (SELECT 1 FROM routine_proposals rp
          JOIN routines r ON r.id = rp.routine_id AND r.state = 'ended'
          JOIN agents a ON a.id = r.agent_id AND a.deleted_at IS NOT NULL
          WHERE rp.id = p.id) AS agent_deleted
      FROM slack_outbox o
      JOIN LATERAL (
        SELECT tp.id, tp.state, tp.started_session_id, tp.started_by_user_id,
          tp.start_post_ts, tp.seq
        FROM task_proposals tp
        WHERE tp.turn_id = o.conversation_turn_id
        UNION ALL
        SELECT lp.id, lp.state, lp.started_session_id, lp.started_by_user_id,
          lp.start_post_ts, lp.seq
        FROM task_proposals lp
        WHERE o.kind = 'look_around_proposal' AND lp.agent_id = o.agent_id
          AND lp.id = (o.body ->> 'proposal_id')::uuid
        UNION ALL
        SELECT rp.id, rp.state, NULL::uuid, rp.started_by_user_id,
          NULL::text, 0
        FROM routine_proposals rp
        WHERE rp.turn_id = o.conversation_turn_id
      ) p ON true
      WHERE o.id = ${outboxId} AND ${ofKind}
      ORDER BY p.seq`),
  );
  return rows.map((row) => ({
    proposalId: row.id,
    state: row.state,
    sessionId: row.session_id ?? null,
    starterSlackUserId: row.starter_slack_user_id ?? null,
    startPostTs: row.start_post_ts ?? undefined,
    ...(row.agent_deleted ? { agentDeleted: true } : {}),
  }));
}
