// Test fixtures only: work of a `HidingWorld` moved to a Slack code channel,
// through the store that moves it.
import { randomUUID } from "node:crypto";
import { type CodeChannelId, formatSurfaceRef } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { createPostgresCodeChannelStore } from "../surface/code-channels.ts";
import {
  HIDING_CHANNEL,
  type HidingTopic,
  type HidingWorld,
  hidingThread,
} from "./hiding.ts";
import { idOf } from "./people.ts";

/** Lets the world's agent ask Slack for code channels, from where it is bound. */
export async function allowCodeChannels(
  db: Database,
  world: HidingWorld,
): Promise<void> {
  await db.execute(sql`
    UPDATE slack_apps SET bot_scopes = ARRAY['code_channels:manage']
    WHERE agent_id = ${world.agentId}::uuid`);
  await db.execute(sql`
    UPDATE surface_bindings SET external_shared = false,
      external_shared_at = now()
    WHERE id = ${world.bindingId}::uuid`);
}

/** The agent's link in the thread, with the session, or none yet. */
export async function linkIn(
  db: Database,
  world: HidingWorld,
  at: { channelId: string; threadTs: string; sessionId: string | null },
): Promise<string> {
  const link = randomUUID();
  await db.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id, thread_id,
      opened_by_ts, agent_id, release_id, report_mode, created_at)
    VALUES (${link}::uuid, ${world.workspaceId}::uuid, ${world.workspaceId},
      ${at.sessionId}::uuid, ${world.installationId}::uuid,
      ${world.bindingId}::uuid, ${formatSurfaceRef(at.channelId, at.threadTs)},
      ${at.channelId}, ${at.threadTs}, ${at.threadTs}, ${world.agentId}::uuid,
      ${world.releaseId}, 'progress', now() - interval '1 hour')`);
  return link;
}

export type Work = HidingTopic & { threadTs: string; link: string };

/** Work a person began in a thread of the channel, linked to it. */
export async function begunWork(
  db: Database,
  world: HidingWorld,
  threadTs: string,
  channelId = HIDING_CHANNEL,
): Promise<Work> {
  const topic = await hidingThread(
    db,
    world,
    threadTs,
    world.member,
    channelId,
  );
  const link = await linkIn(db, world, {
    channelId,
    threadTs,
    sessionId: topic.sessionId,
  });
  return { ...topic, threadTs, link };
}

/** What the store answers the member who asks that the work be moved. */
export const askToMove = (
  db: Database,
  world: HidingWorld,
  work: Pick<Work, "sessionId">,
) =>
  createPostgresCodeChannelStore(db).ask({
    sessionId: work.sessionId,
    requestedBy: idOf(world.member),
    slackUserId: "U1",
    locale: "en",
  });

/** The work moved to `channel`, and people told so. */
export async function moveWork(
  db: Database,
  world: HidingWorld,
  work: Pick<Work, "sessionId">,
  channel: string,
  isPrivate = false,
): Promise<CodeChannelId> {
  const asked = await askToMove(db, world, work);
  if (asked.outcome !== "asked") throw new Error(JSON.stringify(asked));
  const store = createPostgresCodeChannelStore(db);
  await store.opened(asked.id, channel);
  const went = await store.move(asked.id, {
    originPrivate: isPrivate,
    isPrivate,
  });
  if (went !== "moved") throw new Error(went);
  await store.told(asked.id);
  return asked.id;
}
