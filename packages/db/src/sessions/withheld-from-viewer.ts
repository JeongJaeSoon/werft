import type { SseEvent } from "@werft-ai/contracts";
import type { ReadBy, SessionViewer, TurnRecord } from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  channelKindOf,
  conversationVisibleTo,
  placeWithheldFrom,
  uuidIn,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { routineTitlesWithheld } from "./routine-titles.ts";
import { withheldEventPayload } from "./withheld-events.ts";

/**
 * What `viewer` is not told of each of the sessions `ids`, blank as it is
 * answered: its title, which conversation it came of, and where that was.
 */
export async function withheldFromViewer(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
) {
  const parent = sql`${sessions}.parent_conversation_id`;
  const read = await db
    .select({
      id: sessions.id,
      seen: sql<boolean>`${conversationVisibleTo(viewer, parent)}`,
      withheld: sql<boolean>`${placeWithheldFrom(viewer)}`,
    })
    .from(sessions)
    .where(inArray(sessions.id, [...ids]));
  const parents = new Set(ids);
  const places = new Set<string>();
  for (const { id, seen, withheld } of read) {
    if (seen) parents.delete(id);
    if (withheld) places.add(id);
  }
  const titles = await routineTitlesWithheld(db, viewer, ids);
  return (id: string) => ({
    ...(titles.has(id) && { title: null }),
    ...(parents.has(id) && { parent_conversation_id: null }),
    ...(places.has(id) && { slack_permalink: null, slackPlace: null }),
  });
}

/** Whether `viewer` is not told which Slack channel the session came from. */
export async function placeWithheld(
  db: Database,
  viewer: SessionViewer,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), placeWithheldFrom(viewer)));
  return row !== undefined;
}

/** A channel as `get_status` lists it in a call's result, escaped or not. */
const LISTED_CHANNEL =
  /\bid\W{1,10}([CG][A-Z0-9]{2,})\W{1,10}name\b(?:[^{}]*?\bprivate\W{1,10}(true|false))?/g;

/**
 * The session's events, with no result of a call that names a private channel
 * the reader is not in now: what the agent was told of its channels was told
 * for whoever asked it then.
 */
export async function withoutUnseenChannels(
  db: Database,
  sessionId: string,
  items: SseEvent[],
  readBy: ReadBy | undefined,
): Promise<SseEvent[]> {
  if (readBy === undefined) return items;
  const listed = new Map(
    items.flatMap((item) => {
      if (item.event !== "tool_result") return [];
      const text = JSON.stringify(item.data.data) ?? "";
      const channels = Array.from(
        text.matchAll(LISTED_CHANNEL),
        ([, id = "", told]) => ({ id, toldPublic: told === "false" }),
      );
      return channels.length === 0 ? [] : [[item, channels] as const];
    }),
  );
  if (listed.size === 0) return items;
  const { apiKeyId, privateChannels = [] } = await readBy();
  const ids = [...new Set([...listed.values()].flat().map(({ id }) => id))];
  const open = new Map(
    rowsOf<{ id: string; open: boolean }>(
      await db.execute(sql`
        SELECT c.channel_id AS id, bool_or(
            ${channelKindOf(sql`c`)} IS NOT DISTINCT FROM 'public_channel'
            OR ${uuidIn(sql`c.id`, apiKeyId === null ? privateChannels : [])}
          ) AS open
        FROM conversations c
        JOIN sessions s ON s.workspace_id = c.workspace_id
        WHERE s.id = ${sessionId}::uuid AND c.kind = 'channel'
          AND c.channel_id IN (${sql.join(
            ids.map((id) => sql`${id}`),
            sql`, `,
          )})
        GROUP BY c.channel_id`),
    ).map((row) => [row.id, row.open]),
  );
  // One no conversation is of now is as the result called it then.
  const unseen = (item: SseEvent) =>
    listed
      .get(item)
      ?.some(({ id, toldPublic }) => !(open.get(id) ?? toldPublic)) === true;
  return items.map((item) => {
    if (!unseen(item)) return item;
    const { data } = withheldEventPayload({
      event: item.event,
      data: item.data.data,
    } as Parameters<typeof withheldEventPayload>[0]);
    return { ...item, data: { ...item.data, data } } as SseEvent;
  });
}

/** The session's turns, without their Slack messages' place where it is withheld. */
export async function withoutWithheldPlace<T extends TurnRecord>(
  db: Database,
  sessionId: string,
  turns: T[],
  readBy: ReadBy | undefined,
): Promise<T[]> {
  if (readBy === undefined) return turns;
  if (!turns.some((turn) => turn.slack_permalink || turn.slackPlace)) {
    return turns;
  }
  if (!(await placeWithheld(db, await readBy(), sessionId))) return turns;
  return turns.map((turn) => ({
    ...turn,
    slack_permalink: null,
    slackPlace: null,
  }));
}
