import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  handoffLineTitle,
  isChannelThread,
  type SessionId,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  CODE_CHANNEL_AUDIENCE_CODE,
  type HandoffLine,
  type HandoffLineReader,
  type HandoffLineStore,
  handoffLineHead,
  handoffLineKept,
  type SessionViewer,
  SURFACE_PROGRESS_STOPPED_CODE,
  type SurfaceOutboxStatus,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  agentUsable,
  liveMember,
  werftBotUserIds,
} from "../access-control/index.ts";
import {
  channelConversationIds,
  codeChannelHidingOf,
  threadHidingOf,
} from "../conversations/index.ts";
import { DB_NOW, dbNow, fromDbNow } from "../db-clock.ts";
import {
  type HandoffLineRow,
  type LineContent,
  lineContent,
  lineShown,
  linesDue,
  lockLine,
  readLine,
  sessionsSeenByAll,
  setLine,
} from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  conversations,
  linkedAccounts,
  slackChannelMemberCache,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { alsoIn, codeChannelAudienceOf } from "./code-channel-audience.ts";
import { originThreadAskedIn } from "./code-channel-links.ts";
import { stopCovers } from "./emergency-stop-hold.ts";
import { readByMembersOnly } from "./session-slack-place.ts";
import { topicNoticeThread } from "./wait-notices.ts";

// The Slack side of the line a thread has for handed-on work: where it is,
// when its next look is queued, and whether everyone who reads there may read
// what was said. The words themselves are never kept in a row of the outbox:
// they are read, and judged, as the row is sent.

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

const between = (least: number, value: number, most: number) =>
  Math.min(most, Math.max(least, value));

/** The longer nothing changed, the less often it is looked for. */
const nextLookMs = (quietMs: number) =>
  between(2 * SECOND_MS, quietMs / 30, 30 * SECOND_MS);
/**
 * How often words in Slack are judged again though nothing said that who may
 * read them changed: what does say so has them judged at once.
 */
const nextJudgeMs = (quietMs: number) =>
  between(5 * MINUTE_MS, quietMs / 12, 24 * HOUR_MS);

/** How long a code channel waits to be archived for a line's last edit. */
const LAST_LOOK_MS = 5 * MINUTE_MS;

const lineKey = (id: string, version: number) =>
  `handoff_line:${id}:${version}`;

const lineOfKey = (dedupeKey: string): string =>
  dedupeKey.split(":")[1] as string;

type LinePlace = {
  workspaceId: string;
  agentId: string;
  slackAppId: string;
  installationId: string;
  channelId: string;
  threadTs: string;
};

type LastLook = LinePlace & {
  id: string;
  /** Whether a code channel's rule says if the line may stand there. */
  ruled: boolean;
  status: SurfaceOutboxStatus;
  errorCode: string | null;
  locale: UserLocale;
  createdAt: Date;
  /** The post it edited; null for one that was itself the post. */
  progressTs: string | null;
};

const progressKeyOf = (id: string) => `handoff:${id}`;

/** Whether Slack said where the line's post stands, so it can be edited. */
async function postStands(tx: Database, id: string): Promise<boolean> {
  const t = slackOutbox;
  const [post] = await tx
    .select({ id: t.id })
    .from(t)
    .where(and(eq(t.progressKey, progressKeyOf(id)), isNotNull(t.slackTs)))
    .limit(1);
  return post !== undefined;
}

async function lastLook(
  tx: Database,
  line: HandoffLineRow,
): Promise<LastLook | null> {
  const t = slackOutbox;
  const [row] = await tx
    .select({
      id: t.id,
      ruled: sql<boolean>`${codeChannelAudienceOf(sql.raw("slack_outbox"))} IS NOT NULL`,
      workspaceId: t.workspaceId,
      agentId: t.agentId,
      slackAppId: t.slackAppId,
      installationId: t.installationId,
      channelId: t.channelId,
      threadTs: t.threadTs,
      status: t.status,
      errorCode: t.errorCode,
      body: t.body,
      createdAt: t.createdAt,
      progressTs: t.progressTs,
    })
    .from(t)
    .where(eq(t.dedupeKey, lineKey(line.id, line.version)));
  if (!row) return null;
  const { body, ...rest } = row;
  return { ...rest, locale: body.locale ?? DEFAULT_USER_LOCALE };
}

/**
 * The thread the work was handed on in; undefined where none is to be told.
 * For a turn asked in the thread its work moved from, that one.
 */
async function firstPlace(tx: Database, line: HandoffLineRow, of: LineContent) {
  const [work] = of.works;
  if (line.giverSessionId !== null) {
    const link = await sessionNoticeThread(tx, line.giverSessionId);
    if (link === undefined || !isChannelThread(link.threadTs)) return link;
    const askedIn = await originThreadAskedIn(tx, link.id, {
      sessionId: line.giverSessionId,
      sequence: line.giverTurnSequence as number,
    });
    return { ...link, ...askedIn };
  }
  if (work === undefined || work.handoff.giverTopicId === null) return;
  return topicNoticeThread(
    tx,
    work.handoff.giverTopicId,
    work.handoff.askedByUserId,
    false,
  );
}

async function stoppedAt(tx: Database, place: LinePlace): Promise<boolean> {
  const [row] = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM (SELECT ${place.channelId}::text AS channel_id,
            ${place.agentId}::uuid AS agent_id,
            ${place.installationId}::uuid AS installation_id) o,
          surface_bindings b
          JOIN slack_installations bi ON bi.id = b.installation_id
        WHERE ${stopCovers(sql.raw("o"))} AND b.emergency_stopped_at IS NOT NULL
      ) AS stopped`),
  );
  return row?.stopped === true;
}

/** Of the agents of the work, those each of the people may use. */
async function agentsUsed(
  db: Database,
  workspaceId: string,
  agentIds: readonly string[],
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const used = new Map<string, string[]>(userIds.map((id) => [id, []]));
  const rows = await db
    .select({ userId: users.id, agentId: agents.id })
    .from(users)
    .innerJoin(
      agents,
      agentUsable(
        db,
        workspaceId,
        { userId: users.id, keyAgentId: null },
        agents.id,
      ),
    )
    .where(
      and(
        sql`${users.id} IN (SELECT jsonb_array_elements_text(${JSON.stringify(userIds)}::jsonb)::uuid)`,
        inArray(agents.id, [...agentIds]),
        eq(agents.workspaceId, workspaceId),
      ),
    );
  for (const { userId, agentId } of rows) used.get(userId)?.push(agentId);
  return used;
}

const agentsOf = (content: LineContent): string[] => [
  ...new Set(
    content.works.flatMap(({ handoff }) => [
      handoff.giverAgentId,
      handoff.receiverAgentId,
    ]),
  ),
];

/** The one person a DM is with, by what is kept of the conversation or session. */
async function personOfDm(
  db: Database,
  line: HandoffLineRow,
  content: LineContent,
): Promise<string | null> {
  if (line.giverSessionId !== null) return content.giverStartedBy;
  const conversationId = content.works[0]?.handoff.conversationId ?? null;
  if (conversationId === null) return null;
  const [conversation] = await db
    .select({ userId: conversations.personUserId })
    .from(conversations)
    .where(eq(conversations.id, conversationId));
  return conversation?.userId ?? null;
}

/**
 * The people of the workspace the stored list has in the channel; null when
 * someone in it is not known to be one, so nobody can say what they may see.
 */
async function peopleIn(
  db: Database,
  place: LinePlace,
  teamId: string,
): Promise<string[] | null> {
  const [list] = await db
    .select({ memberIds: slackChannelMemberCache.memberIds })
    .from(slackChannelMemberCache)
    .where(
      and(
        eq(slackChannelMemberCache.installationId, place.installationId),
        eq(slackChannelMemberCache.channelId, place.channelId),
      ),
    );
  const bots = new Set(await werftBotUserIds(db, teamId));
  const people = (list?.memberIds ?? []).filter((id) => !bots.has(id));
  if (people.length === 0) return null;
  const linked = await db
    .selectDistinct({
      slackUserId: linkedAccounts.externalUserId,
      userId: linkedAccounts.userId,
    })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, place.workspaceId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(linkedAccounts.externalTenant, teamId),
        // As one value: a channel may hold more people than a statement binds.
        sql`${linkedAccounts.externalUserId} IN (SELECT jsonb_array_elements_text(${JSON.stringify(people)}::jsonb))`,
        liveMember(db, place.workspaceId, linkedAccounts.userId),
      ),
    );
  const known = new Set(linked.map(({ slackUserId }) => slackUserId));
  return people.every((id) => known.has(id))
    ? [...new Set(linked.map(({ userId }) => userId))]
    : null;
}

/**
 * The sessions of the work that everyone who reads the line's place may see,
 * as of now. In a channel members alone read, first those anyone of the
 * workspace sees who may use only what is open to all, which holds for one
 * with no linked account too; then those that each person there sees.
 */
async function seenByAll(
  db: Database,
  line: HandoffLineRow,
  place: LinePlace,
  content: LineContent,
  readers: "members" | "unknown",
): Promise<Set<SessionId>> {
  const works = content.works.map(({ handoff }) => handoff);
  const agentIds = agentsOf(content);
  const idsOf = (of: typeof works) =>
    of.flatMap(({ receiverSessionId: id }) => (id === null ? [] : [id]));
  const none = new Set<SessionId>();
  if (idsOf(works).length === 0) return none;

  if (place.channelId.startsWith("D")) {
    const userId = await personOfDm(db, line, content);
    if (userId === null) return none;
    const used = await agentsUsed(db, place.workspaceId, agentIds, [userId]);
    const viewer = { userId, apiKeyId: null, agentIds: used.get(userId) ?? [] };
    return sessionsSeenByAll(db, idsOf(works), [viewer], {
      toldNothing: false,
    });
  }

  if (readers !== "members" || !(await readByMembersOnly(db, place))) {
    return none;
  }
  const ids = idsOf(works.filter(({ toldChannels }) => toldChannels === null));
  if (ids.length === 0) return none;
  const [install] = await db
    .select({ teamId: slackInstallations.teamId })
    .from(slackInstallations)
    .where(eq(slackInstallations.id, place.installationId));
  if (!install) return none;
  // The people there are in each of these.
  const channelIds = [place.channelId];
  if (line.giverSessionId !== null) {
    const { installationId, channelId } = place;
    const others = rowsOf<{ channelId: string }>(
      await db.execute(
        alsoIn({
          sessionId: line.giverSessionId,
          installationId,
          channelId,
          bots: await werftBotUserIds(db, install.teamId),
        }),
      ),
    );
    channelIds.push(...others.map((other) => other.channelId));
  }
  const here: string[] = [];
  for (const channelId of channelIds) {
    const ids = rowsOf<{ id: string }>(
      await db.execute(
        channelConversationIds(
          { ...place, channelId },
          sql`${install.teamId}::text`,
        ),
      ),
    );
    here.push(...ids.map(({ id }) => id));
  }
  const open = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        inArray(agents.id, agentIds),
        agentUsable(
          db,
          place.workspaceId,
          { userId: null, keyAgentId: null },
          agents.id,
        ),
      ),
    );
  const viewerWith = (userId: string, uses: string[]): SessionViewer => ({
    userId,
    apiKeyId: null,
    agentIds: uses,
    privateChannels: here,
  });
  const seen = await sessionsSeenByAll(
    db,
    ids,
    // Nobody's id: one of the workspace that nothing names.
    [
      viewerWith(
        randomUUID(),
        open.map(({ id }) => id),
      ),
    ],
    { toldNothing: true },
  );
  const rest = ids.filter((id) => !seen.has(id));
  if (rest.length === 0) return seen;
  const people = await peopleIn(db, place, install.teamId);
  if (people === null) return seen;
  const used = await agentsUsed(db, place.workspaceId, agentIds, people);
  const byEach = await sessionsSeenByAll(
    db,
    rest,
    people.map((id) => viewerWith(id, used.get(id) ?? [])),
    { toldNothing: true },
  );
  return new Set([...seen, ...byEach]);
}

/**
 * What is kept as shown of a line in its place now: the sessions whose words
 * stand there, and under a code channel's rule the giver's own, whose line may
 * be taken from there though no words are in it.
 */
const standing = (
  line: HandoffLineRow,
  last: LastLook,
  words: Iterable<SessionId>,
): Set<SessionId> =>
  new Set([
    ...words,
    ...(last.ruled && line.giverSessionId !== null
      ? [line.giverSessionId]
      : []),
  ]);

/** Whether a post may go to the place: no emergency stop, no admin's hiding. */
async function takesPosts(
  tx: Database,
  place: LinePlace,
): Promise<"yes" | "stopped" | "hidden"> {
  if (await stoppedAt(tx, place)) return "stopped";
  const hiding =
    (await threadHidingOf(tx, place)) ?? (await codeChannelHidingOf(tx, place));
  return hiding === null ? "yes" : "hidden";
}

async function queueLook(
  tx: Database,
  line: HandoffLineRow,
  content: LineContent,
  place: LinePlace & { locale: UserLocale | null },
): Promise<void> {
  const version = line.version + 1;
  const locale = place.locale ?? DEFAULT_USER_LOCALE;
  const at: LinePlace = {
    workspaceId: place.workspaceId,
    agentId: place.agentId,
    slackAppId: place.slackAppId,
    installationId: place.installationId,
    channelId: place.channelId,
    threadTs: place.threadTs,
  };
  await tx.insert(slackOutbox).values({
    id: randomUUID(),
    ...at,
    kind: "handoff_line",
    slackUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: {
      text: handoffLineTitle(
        locale,
        handoffLineHead(handoffLineKept(lineShown(content, new Set()))),
      ),
      locale,
    },
    dedupeKey: lineKey(line.id, version),
    progressKey: progressKeyOf(line.id),
  });
  await setLine(tx, line.id, {
    installationId: at.installationId,
    channelId: at.channelId,
    version,
    look: content.look,
    live: true,
    lookAt: fromDbNow(nextLookMs(0)),
  });
  await wakeSlack(tx, "outbox");
}

export function createPostgresHandoffLineStore(db: Database): HandoffLineStore {
  return {
    due: (limit) => linesDue(db, limit),

    look: (id, readers) =>
      db.transaction(async (tx) => {
        const line = await lockLine(tx, id, "skip");
        if (line === null) return { outcome: "same" };
        const content = await lineContent(tx, line);
        const last = line.version === 0 ? null : await lastLook(tx, line);
        const same = async (set: Parameters<typeof setLine>[2]) => {
          await setLine(tx, id, set);
          return { outcome: "same" as const };
        };
        // Gone from Slack for good: nothing is left there to keep right.
        if (last?.errorCode === SURFACE_PROGRESS_STOPPED_CODE) {
          return same({ live: false, shown: [] });
        }
        const quietMs = last
          ? (await dbNow(tx)).getTime() - last.createdAt.getTime()
          : 0;
        const queue = async () => {
          const place = last ?? (await firstPlace(tx, line, content));
          if (!place) {
            return same({
              live: !content.settled,
              lookAt: fromDbNow(MINUTE_MS),
            });
          }
          const takes = await takesPosts(tx, place);
          if (takes !== "yes") {
            // One made visible again has its line put right by then.
            return same({
              lookAt: fromDbNow(takes === "stopped" ? MINUTE_MS : HOUR_MS),
            });
          }
          await queueLook(tx, line, content, place);
          return { outcome: "queued" as const };
        };
        if (last === null && content.opening) {
          return same({ lookAt: fromDbNow(nextLookMs(0)) });
        }
        if (last === null || content.look !== line.look) return queue();
        const soon = { lookAt: fromDbNow(nextLookMs(quietMs)) };
        switch (last.status) {
          case "pending":
          case "sending":
            return same(soon);
          case "uncertain":
            return queue();
          case "failed":
          case "voided_by_delete":
            // Never up: what is held does not go because it may later on.
            if (last.errorCode === CODE_CHANNEL_AUDIENCE_CODE) {
              return same({
                live: !content.settled,
                shown: [],
                lookAt: fromDbNow(HOUR_MS),
              });
            }
            return last.errorCode === TURN_EMERGENCY_STOPPED_REASON ||
              last.errorCode === TURN_CONVERSATION_HIDDEN_REASON ||
              quietMs > HOUR_MS
              ? queue()
              : same({ lookAt: fromDbNow(HOUR_MS) });
          case "sent":
            // The post itself went up without the words: they go in with an
            // edit of it, whether or not anything changed since.
            if (last.progressTs === null) return queue();
            break;
        }

        const judged = line.judgedAt;
        const judgeDue =
          line.shown.length > 0 &&
          (judged === null ||
            (await dbNow(tx)).getTime() - judged.getTime() >=
              nextJudgeMs(quietMs));
        if (judgeDue) {
          const known =
            last.channelId.startsWith("D") ||
            readers !== undefined ||
            (!last.ruled && (await readByMembersOnly(tx, last)));
          if (!known) {
            const { workspaceId, agentId, installationId, channelId } = last;
            return {
              outcome: "ask_readers",
              channel: { workspaceId, agentId, installationId, channelId },
              ruled: last.ruled ? last.id : null,
            };
          }
          const by = readers ?? "members";
          const seen =
            by === "held"
              ? new Set<SessionId>()
              : standing(
                  line,
                  last,
                  await seenByAll(tx, line, last, content, by),
                );
          // Words are taken out at once. Those that may be read again go in
          // with the next edit, if one comes: until then the button has them.
          if (!line.shown.every((shown) => seen.has(shown))) return queue();
          return same({
            judgedAt: DB_NOW,
            live: !content.settled,
            lookAt: fromDbNow(
              content.settled ? nextJudgeMs(quietMs) : nextLookMs(quietMs),
            ),
          });
        }
        return content.settled
          ? same({ live: false, lookAt: fromDbNow(nextJudgeMs(quietMs)) })
          : same(soon);
      }),

    toSend: (row, readers) =>
      db.transaction(async (tx) => {
        const id = lineOfKey(row.dedupeKey);
        const line = await lockLine(tx, id, "wait");
        if (line === null) return null;
        const last = await lastLook(tx, line);
        if (last === null) return null;
        const content = await lineContent(tx, line);
        // Words go only where they can be taken out again.
        if (!(await postStands(tx, id))) {
          return handoffLineKept(lineShown(content, new Set()));
        }
        const seen = await seenByAll(tx, line, last, content, readers);
        const told = last.channelId.startsWith("D") || readers === "members";
        await setLine(tx, id, {
          // What stands in Slack until this one does is still looked after.
          shown: [...standing(line, last, [...line.shown, ...seen])],
          judgedAt: told ? DB_NOW : null,
        });
        return handoffLineKept(lineShown(content, seen));
      }),

    async toHold(row) {
      const id = lineOfKey(row.dedupeKey);
      const line = await readLine(db, id);
      if (line === null || line.giverSessionId === null) return null;
      return (await postStands(db, id))
        ? { sessionId: line.giverSessionId }
        : null;
    },

    sent: (row, shows: HandoffLine | null) =>
      db.transaction(async (tx) => {
        const id = lineOfKey(row.dedupeKey);
        const line = await lockLine(tx, id, "wait");
        const last = line === null ? null : await lastLook(tx, line);
        if (line === null || last === null) return;
        const words = (shows?.works ?? []).flatMap(({ sessionId }) =>
          sessionId === null ? [] : [sessionId],
        );
        await setLine(tx, id, {
          shown: shows === null ? [] : [...standing(line, last, words)],
        });
      }),

    finish: (codeChannelId) =>
      db.transaction(async (tx) => {
        const ids = rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT hl.id FROM code_channels cc
            JOIN handoff_lines hl ON hl.giver_session_id = cc.session_id
              AND hl.installation_id = cc.installation_id
              AND hl.channel_id = cc.channel_id
            WHERE cc.id = ${codeChannelId}::uuid ORDER BY hl.id`),
        );
        let waiting = false;
        for (const { id } of ids) {
          const line = await lockLine(tx, id, "wait");
          const last = line === null ? null : await lastLook(tx, line);
          if (line === null || last === null || !(await postStands(tx, id))) {
            continue;
          }
          if (last.errorCode === SURFACE_PROGRESS_STOPPED_CODE) continue;
          const content = await lineContent(tx, line);
          const [is] = rowsOf<{ old: boolean; slow: boolean }>(
            await tx.execute(sql`
              SELECT o.created_at < cc.ended_at AS old,
                o.created_at < ${fromDbNow(-LAST_LOOK_MS)} AS slow
              FROM slack_outbox o, code_channels cc
              WHERE o.id = ${last.id}::uuid
                AND cc.id = ${codeChannelId}::uuid`),
          );
          if (is?.old || content.look !== line.look) {
            if ((await takesPosts(tx, last)) !== "yes") continue;
            await queueLook(tx, line, content, last);
            waiting = true;
          } else if (last.status === "pending" || last.status === "sending") {
            waiting ||= !is?.slow;
          }
        }
        return waiting ? "waiting" : "done";
      }),
  };
}

/** `viewer`'s own reading of a line, whoever else reads its channel. */
export const createPostgresHandoffLineReader = (
  db: Database,
): HandoffLineReader => ({
  async read(at, viewer) {
    const line = await readLine(db, at.id);
    if (line === null) return null;
    const last = await lastLook(db, line);
    if (
      last === null ||
      last.workspaceId !== at.workspaceId ||
      last.agentId !== at.agentId ||
      last.channelId !== at.channelId
    ) {
      return null;
    }
    if (last.ruled) {
      const giver = line.giverSessionId as SessionId;
      const mine = await sessionsSeenByAll(db, [giver], [viewer], {
        toldNothing: false,
      });
      if (!mine.has(giver)) return null;
    }
    const content = await lineContent(db, line);
    const seen = await sessionsSeenByAll(
      db,
      content.works.flatMap(({ handoff: { receiverSessionId: id } }) =>
        id === null ? [] : [id],
      ),
      [viewer],
      { toldNothing: false },
    );
    return lineShown(content, seen);
  },
});
