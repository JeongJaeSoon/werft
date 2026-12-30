import { DEFAULT_USER_LOCALE, routineNoticeSaid } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { releaseOfAssistant } from "../agents/index.ts";
import {
  conversationTurnHoldsPlace,
  sessionHoldsSource,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { deleteDraftsOf } from "../routines/index.ts";
import {
  type DeletedSource,
  dropDeletedWebAddresses,
  dropWebReadsOfSession,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { madeOfDeleted } from "./file-origins.ts";
import { assistantsDm } from "./person-routine-lines.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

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
  for (const person of await deleteDraftsOf(tx, workspaceId, place)) {
    const { agentId, userId } = person;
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
      dedupeKey: `person-routine-drafts-deleted:${userId}:${place}`,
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
