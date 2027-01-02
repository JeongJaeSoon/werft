import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  routineCardTitle,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type RoutineAsked,
  type RoutineCard,
  type RoutineCardAsk,
  type RoutineCardChanges,
  RoutineCardMovedError,
  type RoutineCardStore,
  type RoutineCardTarget,
  type RoutineRecord,
  type RoutineWords,
  routineCardAfter,
  type SurfaceRoutineCard,
  type SurfaceRoutineWords,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { updatesHeld } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/index.ts";
import { expression, releaseOfSession } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import {
  answeredPersonLocale,
  cardLocale,
  noticeLocale,
  turnNoticeLocale,
} from "./notice-locale.ts";
import { membersOnlyLine } from "./routine-run-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { ms } from "./slack-shared.ts";

/** One card's post: changed in place, whatever is asked for next. */
export const routineCardDedupeKey = (cardId: string) =>
  `routine_card:${cardId}`;

/** As long as an edit Slack never answered may still land. */
const EDIT_WINDOW_MS = 5 * 60_000;

/** How many cards one place is read with. */
const LISTED = 200;

type CardRow = {
  id: string;
  workspace_id: string;
  agent_id: string;
  act: RoutineCard["act"];
  routine_id: string | null;
  session_id: string | null;
  turn_sequence: number | null;
  topic_id: string | null;
  turn_id: string | null;
  version: number;
  before: RoutineWords | null;
  revision: number | null;
  changes: RoutineCardChanges;
  target: RoutineCardTarget | null;
  talk_team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  closed_to_guests: boolean;
  decided_by_user_id: string | null;
  decided_at: Date | string | null;
};

const cardOf = (row: CardRow): RoutineCard => ({
  id: row.id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  act: row.act,
  routineId: row.routine_id,
  place:
    row.session_id !== null
      ? { sessionId: row.session_id, turnSequence: row.turn_sequence ?? 0 }
      : { topicId: row.topic_id ?? "", turnId: row.turn_id ?? "" },
  version: row.version,
  state: row.decided_at === null ? "open" : "done",
  before: row.before,
  revision: row.revision,
  changes: row.changes,
  target: row.target,
  channelId: row.channel_id,
  threadTs: row.thread_ts,
  talkTeamId: row.talk_team_id,
  closedToGuests: row.closed_to_guests,
  decidedByUserId: row.decided_by_user_id,
  decidedAt: row.decided_at === null ? null : new Date(row.decided_at),
});

const wordsOf = ({
  name,
  instructions,
  schedule,
  timeZone,
}: RoutineWords): RoutineWords => ({ name, instructions, schedule, timeZone });

/** The post a card has, or would have, in Slack. */
type Post = {
  slack_app_id: string;
  installation_id: string;
  channel_id: string;
  thread_ts: string;
  link_id: string | null;
  in_talk: boolean;
  fixed_locale: UserLocale | null;
  person_locale: UserLocale | null;
};

/** Where the results go once the card is pressed. */
function goesTo(
  ask: RoutineCardAsk,
  { talkTeamId }: RoutineCardChanges,
): Pick<RoutineCard, "channelId" | "threadTs" | "talkTeamId"> {
  const talk = (team: string) => ({
    channelId: null,
    threadTs: null,
    talkTeamId: team,
  });
  if (talkTeamId !== undefined) return talk(talkTeamId);
  if (ask.act !== "make") {
    const { channelId, threadTs, talk: now } = ask.routine;
    return now === null
      ? { channelId, threadTs, talkTeamId: null }
      : talk(now.teamId);
  }
  if ("talkTeamId" in ask.target) return talk(ask.target.talkTeamId);
  const { channelId, threadTs } = ask.target;
  return { channelId, threadTs, talkTeamId: null };
}

/** The Slack thread the card was asked for in; null where there is none. */
async function postOf(tx: Database, card: RoutineCard): Promise<Post | null> {
  const { place } = card;
  const [post] = rowsOf<Post>(
    "sessionId" in place
      ? await tx.execute(sql`
          SELECT sa.id AS slack_app_id, i.id AS installation_id,
            l.channel_id, l.thread_id AS thread_ts, l.id AS link_id,
            false AS in_talk,
            ${noticeLocale(
              releaseOfSession(expression(sql`l.session_id`)),
              sql`NULL`,
            )} AS fixed_locale,
            (SELECT u.locale FROM turns t JOIN users u
                ON t.requester_kind = 'user' AND u.id::text = t.requester_id
              WHERE t.session_id = l.session_id
                AND t.sequence = ${place.turnSequence}) AS person_locale
          FROM session_links l
          JOIN sessions s ON s.id = l.session_id AND NOT s.preview
          JOIN slack_installations i ON i.id = l.installation_id
            AND i.status <> 'revoked'
          JOIN slack_apps sa ON sa.app_id = i.app_id
            AND sa.agent_id = l.agent_id
          WHERE l.session_id = ${place.sessionId}::uuid
            AND l.role = 'primary' AND l.closed_at IS NULL
            AND NOT ${linkDetached()}
          LIMIT 1`)
      : await tx.execute(sql`
          SELECT sa.id AS slack_app_id, i.id AS installation_id,
            tp.slack_channel_id AS channel_id,
            coalesce(tp.slack_thread_ts, '') AS thread_ts, NULL AS link_id,
            tp.floor AS in_talk,
            ${turnNoticeLocale(sql`t`, sql`NULL`)} AS fixed_locale,
            ${answeredPersonLocale(sql`t`)} AS person_locale
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          JOIN slack_installations i ON i.id = t.slack_installation_id
            AND i.status <> 'revoked'
          JOIN slack_apps sa ON sa.app_id = i.app_id
            AND sa.agent_id = t.agent_id
          WHERE t.id = ${place.turnId}::uuid
            AND tp.slack_channel_id IS NOT NULL
            AND (tp.slack_thread_ts IS NOT NULL OR tp.floor)`),
  );
  return post ?? null;
}

const surfaceWords = (words: RoutineWords): SurfaceRoutineWords => ({
  name: words.name,
  instructions: words.instructions,
  schedule: words.schedule,
  time_zone: words.timeZone,
});

/** The Slack account of whoever pressed, in the post's own team. */
async function presserOf(
  tx: Database,
  card: RoutineCard,
  installationId: string,
): Promise<string | null> {
  if (card.decidedByUserId === null) return null;
  const [linked] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT la.external_user_id AS id FROM linked_accounts la
      JOIN slack_installations i ON i.id = ${installationId}::uuid
        AND i.team_id = la.external_tenant
      WHERE la.workspace_id = ${card.workspaceId}::uuid
        AND la.user_id = ${card.decidedByUserId}::uuid
        AND la.provider = 'slack' AND la.status = 'active'
      LIMIT 1`),
  );
  return linked?.id ?? null;
}

/**
 * Writes the card's post as the card now is: a new one, or the one it has,
 * which is then due to be drawn again. One being drawn as this is written may
 * have read the card before it, so its edit counts as one that may still land.
 */
async function post(tx: Database, card: RoutineCard): Promise<void> {
  const to = await postOf(tx, card);
  if (to === null) return;
  const after = routineCardAfter(card);
  const locale =
    cardLocale(
      to.fixed_locale,
      `${after.name}\n${after.instructions}`,
      to.person_locale,
    ) ?? DEFAULT_USER_LOCALE;
  const shown: SurfaceRoutineCard = {
    id: card.id,
    act: card.act,
    version: card.version,
    before: card.before && surfaceWords(card.before),
    after: surfaceWords(after),
    channel_id: card.channelId === to.channel_id ? null : card.channelId,
    in_thread: card.threadTs !== null,
    ...(card.talkTeamId !== null && { in_team_talk: true as const }),
    ...(card.state === "done" && {
      done: { by: await presserOf(tx, card, to.installation_id) },
    }),
  };
  const body = asWerftNotice({
    tells: "routine.card" as const,
    text: routineCardTitle(locale, card.act, after.name),
    locale,
    routine_card: shown,
    ...(to.in_talk && { in_talk: true as const }),
    ...membersOnlyLine({
      closedToGuests: card.closedToGuests,
      channelId: to.channel_id,
    }),
  });
  const drawing = sql`settle_claim_token IS NOT NULL`;
  const written = rowsOf(
    await tx.execute(sql`
      UPDATE slack_outbox SET body = ${JSON.stringify(body)}::jsonb,
        settle_state = CASE WHEN settle_state = 'abandoned'
          THEN settle_state ELSE 'due' END,
        settle_uncertain_rev = settle_uncertain_rev
          + CASE WHEN ${drawing} THEN 1 ELSE 0 END,
        settle_uncertain_latest_at = CASE WHEN ${drawing}
          THEN greatest(settle_uncertain_latest_at, now())
          ELSE settle_uncertain_latest_at END,
        settle_next_at = CASE WHEN ${drawing}
          THEN greatest(settle_next_at, now() + ${ms(EDIT_WINDOW_MS)})
          ELSE settle_next_at END
      WHERE dedupe_key = ${routineCardDedupeKey(card.id)}
      RETURNING id`),
  );
  if (written.length > 0) {
    await wakeSlack(tx, "outbox");
    return;
  }
  // Nothing was up, so whoever pressed did it on the web.
  if (card.state === "done") return;
  await createPostgresSlackOutboxStore(tx).enqueue({
    workspaceId: card.workspaceId,
    agentId: card.agentId,
    appId: to.slack_app_id,
    installationId: to.installation_id,
    kind: "routine_notice",
    channelId: to.channel_id,
    threadTs: to.thread_ts,
    surfaceUserId: null,
    sessionLinkId: to.link_id,
    sessionId: "sessionId" in card.place ? card.place.sessionId : null,
    body,
    dedupeKey: routineCardDedupeKey(card.id),
  });
}

const subjectOf = (ask: RoutineCardAsk) =>
  ask.act === "make" ? `make:${ask.words.name}` : ask.routine.id;

const askedIn = (asked: RoutineAsked) => ({
  asked: {
    how: asked.how,
    agent_id: asked.agentId,
    ...("sessionId" in asked.place
      ? { session_id: asked.place.sessionId }
      : { conversation_turn_id: asked.place.turnId }),
    ...(asked.cardId === undefined ? {} : { card_id: asked.cardId }),
  },
});

export function createPostgresRoutineCardStore(db: Database): RoutineCardStore {
  const one = async (tx: Database, where: SQL, held = false) => {
    const [row] = rowsOf<CardRow>(
      await tx.execute(sql`
        SELECT * FROM routine_cards WHERE ${where}
        ${held ? sql`FOR UPDATE` : sql``}`),
    );
    return row === undefined ? null : cardOf(row);
  };

  const settle = async (
    tx: Database,
    card: RoutineCard,
    userId: string,
    routineId: string,
  ) => {
    const done = await tx.execute(sql`
      UPDATE routine_cards SET decided_by_user_id = ${userId}::uuid,
        decided_at = now(), routine_id = ${routineId}::uuid
      WHERE id = ${card.id}::uuid
      RETURNING *`);
    const [row] = rowsOf<CardRow>(done);
    if (row === undefined) throw new Error("routine card: held row lost");
    await post(tx, cardOf(row));
  };

  /** Holds the card a press was made on, as it was shown. */
  const holdPressed = async (tx: Database, card: RoutineCard) => {
    const now = await one(tx, sql`id = ${card.id}::uuid`, true);
    if (now === null || now.state !== "open") {
      throw new RoutineCardMovedError("over");
    }
    if (now.version !== card.version) {
      throw new RoutineCardMovedError("changed");
    }
    // A stop holds whatever the routine says by now.
    if (card.routineId === null || card.act === "stop") return;
    const [routine] = rowsOf<{ revision: number }>(
      await tx.execute(sql`
        SELECT revision FROM routines
        WHERE id = ${card.routineId}::uuid FOR UPDATE`),
    );
    if (routine?.revision !== card.revision) {
      throw new RoutineCardMovedError("changed");
    }
  };

  return {
    holdsUpdate: async (place) =>
      (
        await updatesHeld(
          db,
          "sessionId" in place
            ? { sessions: [place.sessionId] }
            : { sessions: [], turns: [place.turnId] },
        )
      ).length > 0,

    put: (ask) =>
      db.transaction(async (tx) => {
        const { place } = ask;
        const inSession = "sessionId" in place;
        const subject = subjectOf(ask);
        const routine = ask.act === "make" ? null : ask.routine;
        // Two asks at once wait on each other here, so one card is written.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
          ${`routine_card:${inSession ? place.sessionId : place.topicId}:${subject}`}, 0))`);
        const open = await one(
          tx,
          sql`coalesce(session_id, topic_id) = ${
            inSession ? place.sessionId : place.topicId
          }::uuid AND subject = ${subject} AND decided_at IS NULL`,
          true,
        );
        const changes: RoutineCardChanges =
          ask.act === "make"
            ? wordsOf(ask.words)
            : ask.act === "change"
              ? {
                  ...(open?.act === "change" ? open.changes : {}),
                  ...ask.changes,
                }
              : {};
        const target = ask.act === "make" ? ask.target : null;
        const kept = {
          before: routine === null ? null : JSON.stringify(wordsOf(routine)),
          changes: JSON.stringify(changes),
          target: target === null ? null : JSON.stringify(target),
          ...goesTo(ask, changes),
        };
        const [row] = rowsOf<CardRow>(
          open === null
            ? await tx.execute(sql`
                INSERT INTO routine_cards (id, workspace_id, agent_id, act,
                  subject, routine_id, session_id, turn_sequence, topic_id,
                  turn_id, before, revision, changes, target, channel_id,
                  thread_ts, talk_team_id, closed_to_guests)
                VALUES (${randomUUID()}::uuid, ${ask.workspaceId}::uuid,
                  ${ask.agentId}::uuid, ${ask.act}, ${subject},
                  ${routine?.id ?? null}::uuid,
                  ${inSession ? place.sessionId : null}::uuid,
                  ${inSession ? place.turnSequence : null}::int,
                  ${inSession ? null : place.topicId}::uuid,
                  ${inSession ? null : place.turnId}::uuid,
                  ${kept.before}::jsonb, ${routine?.revision ?? null}::int,
                  ${kept.changes}::jsonb, ${kept.target}::jsonb,
                  ${kept.channelId}, ${kept.threadTs},
                  ${kept.talkTeamId}::uuid,
                  ${routine?.closedToGuests ?? false})
                RETURNING *`)
            : await tx.execute(sql`
                UPDATE routine_cards SET act = ${ask.act},
                  before = ${kept.before}::jsonb,
                  revision = ${routine?.revision ?? null}::int,
                  changes = ${kept.changes}::jsonb,
                  target = ${kept.target}::jsonb,
                  channel_id = ${kept.channelId}, thread_ts = ${kept.threadTs},
                  talk_team_id = ${kept.talkTeamId}::uuid,
                  turn_sequence = ${inSession ? place.turnSequence : null}::int,
                  turn_id = ${inSession ? null : place.turnId}::uuid,
                  version = version + 1
                WHERE id = ${open.id}::uuid
                RETURNING *`),
        );
        if (row === undefined) throw new Error("routine card: not written");
        const card = cardOf(row);
        await post(tx, card);
        return { card, edited: open !== null };
      }),

    find: (workspaceId, cardId) =>
      one(
        db,
        sql`id = ${cardId}::uuid AND workspace_id = ${workspaceId}::uuid`,
      ),

    async listOf(workspaceId, of) {
      const rows = rowsOf<CardRow>(
        await db.execute(sql`
          SELECT * FROM routine_cards
          WHERE workspace_id = ${workspaceId}::uuid AND ${
            "sessionId" in of
              ? sql`session_id = ${of.sessionId}::uuid`
              : sql`topic_id = ${of.topicId}::uuid`
          }
          ORDER BY created_at DESC, id DESC LIMIT ${LISTED}`),
      );
      return rows.map(cardOf).reverse();
    },

    refresh: (card, routine) =>
      db.transaction(async (tx) => {
        const [row] = rowsOf<CardRow>(
          await tx.execute(sql`
            UPDATE routine_cards SET
              before = ${JSON.stringify(wordsOf(routine))}::jsonb,
              revision = ${routine.revision}, version = version + 1
            WHERE id = ${card.id}::uuid AND version = ${card.version}
              AND decided_at IS NULL
            RETURNING *`),
        );
        if (row === undefined) {
          const now = await one(tx, sql`id = ${card.id}::uuid`);
          return now ?? card;
        }
        const now = cardOf(row);
        await post(tx, now);
        return now;
      }),

    routinesAsked(asked, press) {
      const store = createPostgresRoutineStore(db);
      const how = askedIn(asked);
      /**
       * Does it as the card has it, and settles the card with it; what does
       * nothing leaves the card up.
       */
      const settling = async <Result>(
        does: (tx: Database) => Promise<Result>,
        madeTo: (result: Result) => string | null,
      ): Promise<Result> =>
        press === undefined
          ? does(db)
          : db.transaction(async (tx) => {
              await holdPressed(tx, press.card);
              const result = await does(tx);
              const routineId = madeTo(result);
              if (routineId !== null) {
                await settle(tx, press.card, press.userId, routineId);
              }
              return result;
            });
      const changed = (result: unknown) =>
        typeof result === "object" && result !== null && "routine" in result
          ? (result as { routine: RoutineRecord }).routine.id
          : null;
      return {
        ...store,
        createAudited: (input, teamChangedAt, audit) =>
          settling(
            (tx) =>
              createPostgresRoutineStore(tx).createAudited(
                input,
                teamChangedAt,
                { ...audit, ...how },
              ),
            changed,
          ),
        moveAudited: (workspaceId, routineId, move, audit) =>
          settling(
            (tx) =>
              createPostgresRoutineStore(tx).moveAudited(
                workspaceId,
                routineId,
                move,
                { ...audit, ...how },
              ),
            changed,
          ),
        saveAudited: (workspaceId, routineId, save, audit) =>
          settling(
            (tx) =>
              createPostgresRoutineStore(tx).saveAudited(
                workspaceId,
                routineId,
                save,
                { ...audit, ...how },
              ),
            changed,
          ),
        runNowAudited: (workspaceId, routineId, way, audit) =>
          settling(
            (tx) =>
              createPostgresRoutineStore(tx).runNowAudited(
                workspaceId,
                routineId,
                way,
                { ...audit, ...how },
              ),
            (result) =>
              typeof result === "object" && result !== null && "runId" in result
                ? routineId
                : null,
          ),
      };
    },
  };
}
