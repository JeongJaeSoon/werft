import { DEFAULT_USER_LOCALE, routineNoticeSaid } from "@werft-ai/contracts";
import type { RoutinePerson } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { releaseOfAssistant } from "../agents/index.ts";
import {
  conversationTurnHoldsPlace,
  sessionHoldsSource,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  deleteDraftsOf,
  deleteDraftsOfTopics,
  placeDraftsOf,
} from "../routines/index.ts";
import {
  type DeletedSource,
  dropDeletedWebAddresses,
  dropWebReadsOfSession,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { madeOfDeleted, requestsBehind } from "./file-origins.ts";
import { assistantsDm } from "./person-routine-lines.ts";

// What the assistant keeps of a message that is deleted, and goes with it.

/**
 * The drafts of routines made from the message, but for those their person
 * changed or started. Each person is told once, of none by name: a draft's
 * name may be the message's words.
 */
export async function dropRoutineDraftsOf(
  tx: Database,
  { workspaceId, teamId, channelId, ts }: DeletedSource,
): Promise<void> {
  const place = `${teamId}/${channelId}/${ts}`;
  await tellDraftsDeleted(
    tx,
    await deleteDraftsOf(tx, workspaceId, place),
    place,
  );
}

/** As `dropRoutineDraftsOf`, for a conversation an owner deletes for good. */
export const dropRoutineDraftsOfHidden = async (
  tx: Database,
  workspaceId: string,
  hiddenId: string,
  topics: SQL,
  sessionIds: readonly string[],
): Promise<void> =>
  tellDraftsDeleted(
    tx,
    await deleteDraftsOfTopics(tx, workspaceId, topics, sessionIds),
    hiddenId,
  );

/**
 * In the transaction that writes down where Slack has the message: what was
 * made of it before goes with it from now on, and at once where Slack told of
 * its deletion first.
 */
export async function placeAssistantsWork(
  tx: Database,
  inputId: string,
): Promise<void> {
  await placeDraftsOf(tx, inputId, (sessionId, turn) =>
    requestsBehind(tx, sessionId, turn),
  );
  const [gone] = rowsOf<{
    team_id: string;
    channel_id: string;
    ts: string;
    workspace_id: string;
  }>(
    await tx.execute(sql`
      SELECT d.workspace_id::text, d.team_id, d.channel_id, d.ts
      FROM conversation_inputs i
      JOIN agents a ON a.id = i.agent_id AND a.kind = 'assistant'
      JOIN deleted_sources d ON d.workspace_id = i.workspace_id
        AND d.team_id = i.slack_team_id AND d.channel_id = i.slack_channel_id
        AND d.ts = i.slack_ts
      WHERE i.id = ${inputId}::uuid`),
  );
  if (gone === undefined) return;
  const source = {
    workspaceId: gone.workspace_id,
    teamId: gone.team_id,
    channelId: gone.channel_id,
    ts: gone.ts,
  };
  await dropTopicAddressesOfDeleted(tx, source);
  await dropRoutineDraftsOf(tx, source);
  await dropSessionAddressesOfDeleted(tx, source);
}

async function tellDraftsDeleted(
  tx: Database,
  people: readonly RoutinePerson[],
  of: string,
): Promise<void> {
  if (people.length === 0) return;
  // Imported here: the store writes down a mirror's place by this file.
  const { createPostgresSlackOutboxStore } = await import("./slack-outbox.ts");
  for (const person of people) {
    const { workspaceId, agentId, userId } = person;
    const dm = await assistantsDm(tx, person, {
      conversationId: sql`(SELECT c.id FROM conversations c
        WHERE c.agent_id = ${agentId}::uuid AND c.kind = 'dm'
          AND c.person_user_id = ${userId}::uuid)`,
      releaseId: sql`(SELECT g.active_release_id FROM agents g
        WHERE g.id = ${agentId}::uuid)`,
    });
    if (dm === null || dm.channel_id === null) continue;
    const locale = dm.locale ?? DEFAULT_USER_LOCALE;
    await createPostgresSlackOutboxStore(tx).enqueue({
      workspaceId,
      agentId,
      appId: dm.slack_app_id,
      installationId: dm.installation_id,
      kind: "routine_notice",
      channelId: dm.channel_id,
      threadTs: "",
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: {
        ...routineNoticeSaid(locale, { kind: "drafts_deleted" }),
        in_talk: true,
        locale,
      },
      dedupeKey: `person-routine-drafts-deleted:${userId}:${of}`,
    });
  }
}

/** The web addresses that came up in a talk by the message. */
export async function dropTopicAddressesOfDeleted(
  tx: Database,
  { workspaceId, teamId, channelId, ts }: DeletedSource,
): Promise<void> {
  const topics = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT ct.topic_id AS id FROM conversation_turns ct
      WHERE ct.workspace_id = ${workspaceId}::uuid AND ct.topic_id IS NOT NULL
        AND ${conversationTurnHoldsPlace({ teamId, channelId, ts })}
      UNION SELECT i.topic_id FROM conversation_inputs i
      WHERE i.workspace_id = ${workspaceId}::uuid
        AND i.slack_team_id = ${teamId}
        AND i.slack_channel_id = ${channelId}
        AND i.slack_ts = ${ts}`),
  );
  if (topics.length === 0) return;
  await dropDeletedWebAddresses(
    tx,
    topics.map(({ id }) => id),
  );
}

/**
 * The web addresses of each session that worked on the message: it does no
 * more, and what another came upon is that one's own.
 */
export async function dropSessionAddressesOfDeleted(
  db: Database,
  source: DeletedSource,
): Promise<void> {
  const held = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT s.id::text AS id FROM sessions s
      WHERE s.workspace_id = ${source.workspaceId}::uuid
        AND ${releaseOfAssistant(sql`s.agent_release_id`)}
        AND ${sessionHoldsSource("s.id", source)}
      ORDER BY s.id`),
  );
  for (const { id } of held) {
    if (await madeOfDeleted(db, id)) await dropWebReadsOfSession(db, id);
  }
}
