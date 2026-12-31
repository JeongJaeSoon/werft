import { randomUUID } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationInputSlackMirror,
  type ConversationKind,
  type ConversationTopicId,
  SLACK_FEATURES,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  ConversationInputStore,
  ResendMirrorRequest,
  TakeWebInputRequest,
  TakeWebInputResult,
  UnmirroredWebInput,
  WebInputReceipt,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { dmTopicLinkedSince } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { storedReason } from "../schema-shared.ts";
import {
  attachMessageFiles,
  filesOfInputs,
  lockMessageFiles,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  agentAppInstallJoin,
  agentInstalledIn,
  closeHeldOfFailedMirror,
  noticeLocale,
  requeueInputMirror,
  slackAppCanSql,
  slackDmTurnedOff,
} from "../surface/index.ts";
import { insertWebInputTurn, webInputBodyHash } from "./conversation-turns.ts";
import { floorTopicOf } from "./floor-topics.ts";
import { topicHidden, topicHiddenNow } from "./hidden-conversations.ts";
import { inputTexts } from "./input-texts.ts";
import { noteProposalReply } from "./task-proposals.ts";

/**
 * The inputs taken into a Slack thread's topic, for a query that names the
 * thread: `join` adds them, `receivedAt` is when each came in. A reply
 * held for M1's judgment is one before it is a turn (bound-replies.ts).
 */
export function threadTopicInputs(thread: {
  agentId: SQL;
  teamId: SQL;
  channelId: SQL;
  threadTs: SQL;
}): { join: SQL; receivedAt: SQL } {
  return {
    join: sql`JOIN conversation_topics tp ON tp.agent_id = ${thread.agentId}
            AND tp.slack_team_id = ${thread.teamId}
            AND tp.slack_channel_id = ${thread.channelId}
            AND tp.slack_thread_ts = ${thread.threadTs}
          JOIN conversation_inputs i ON i.topic_id = tp.id`,
    receivedAt: sql.raw("i.received_at"),
  };
}

// `topic` read beside the input `i` and its conversation `c`.
const linkedSince = (topic: SQL) =>
  dmTopicLinkedSince({
    topic,
    workspaceId: sql`i.workspace_id`,
    personUserId: sql`c.person_user_id`,
  });

/**
 * Web inputs owed a Slack mirror with no `input_mirror` row yet, oldest
 * first, and where each goes (the outbox store's `unmirroredInputs`).
 */
export async function unmirroredWebInputs(
  db: Database,
  limit: number,
): Promise<UnmirroredWebInput[]> {
  // Where each goes: its topic's thread; else the top of its channel;
  // else, in a DM, the person's D channel a placed topic of the same
  // conversation (that person's and agent's alone) names; else the DM the
  // app would open with the person, in a team they are linked in where the
  // agent's app is installed (no channel yet).
  const rows = rowsOf<{
    input_id: ConversationInputId;
    workspace_id: string;
    agent_id: string;
    slack_app_id: string;
    installation_id: string;
    channel_id: string | null;
    thread_ts: string;
    sender_name: string | null;
    sender_slack_user_id: string | null;
    locale: UserLocale | null;
    dm_off: boolean;
    dm_open_granted: boolean;
  }>(
    await db.execute(sql`
        SELECT i.id AS input_id, i.workspace_id, i.agent_id,
          a.id AS slack_app_id, inst.id AS installation_id,
          p.channel_id, p.thread_ts,
          u.display_name AS sender_name, la.external_user_id AS sender_slack_user_id,
          ${noticeLocale(
            sql`(SELECT ar.active_release_id FROM agents ar WHERE ar.id = i.agent_id)`,
            sql`u.locale`,
          )} AS locale,
          c.kind = 'dm' AND ${slackDmTurnedOff(sql`i.agent_id`)} AS dm_off,
          ${slackAppCanSql(sql`a.bot_scopes`, SLACK_FEATURES.direct_messages)} AS dm_open_granted
        FROM conversation_inputs i
        JOIN conversation_topics tp ON tp.id = i.topic_id
        JOIN conversations c ON c.id = tp.conversation_id
        CROSS JOIN LATERAL (
          SELECT x.team_id, x.channel_id, x.thread_ts FROM (
            SELECT 1 AS rank, tp.slack_team_id AS team_id,
              tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts
            WHERE tp.slack_thread_ts IS NOT NULL
              -- A DM topic is the person's own thread only under the link
              -- it was placed for, as rank 3 holds; else the ranks below.
              AND (c.kind <> 'dm' OR ${linkedSince(sql`tp`)})
            UNION ALL
            SELECT 2, c.team_id, c.channel_id, ''
            WHERE c.kind = 'channel'
            UNION ALL
            (SELECT 3, o.slack_team_id, o.slack_channel_id, ''
             FROM conversation_topics o
             WHERE o.conversation_id = c.id AND o.agent_id = i.agent_id
               AND c.kind = 'dm' AND c.person_user_id::text = i.requester_id
               AND o.slack_channel_id IS NOT NULL
               AND ${linkedSince(sql`o`)}
             ORDER BY o.created_at DESC, o.id
             LIMIT 1)
            UNION ALL
            (SELECT 4, ol.external_tenant, NULL, ''
             FROM linked_accounts ol
             WHERE c.kind = 'dm' AND c.person_user_id::text = i.requester_id
               AND ol.workspace_id = i.workspace_id
               AND ol.user_id = c.person_user_id AND ol.provider = 'slack'
               AND ol.status = 'active'
               AND ${agentInstalledIn({
                 workspaceId: sql`i.workspace_id`,
                 agentId: sql`i.agent_id`,
                 teams: sql`ol.external_tenant`,
               })}
             ORDER BY ol.created_at, ol.id
             LIMIT 1)
          ) x ORDER BY x.rank LIMIT 1
        ) p
        ${agentAppInstallJoin({
          workspaceId: sql`i.workspace_id`,
          agentId: sql`i.agent_id`,
          teamId: sql`p.team_id`,
        })}
        JOIN users u ON u.id::text = i.requester_id
        LEFT JOIN linked_accounts la ON la.workspace_id = i.workspace_id
          AND la.user_id = u.id AND la.provider = 'slack'
          AND la.external_tenant = p.team_id AND la.status = 'active'
        WHERE i.slack_mirror = 'pending' AND i.slack_ts IS NULL
          AND i.requester_kind = 'user'
          AND NOT ${topicHidden("tp")}
          AND NOT EXISTS (
            SELECT 1 FROM slack_outbox so
            WHERE so.dedupe_key = 'input_mirror:' || i.id::text)
          -- An unplaced topic waits on its first mirror, whose post places
          -- it. A DM's own talk is in no thread: each goes at the top.
          AND (tp.slack_thread_ts IS NOT NULL OR tp.floor OR NOT EXISTS (
            SELECT 1 FROM conversation_inputs e
            WHERE e.topic_id = i.topic_id AND e.seq < i.seq
              AND e.slack_mirror IN ('pending', 'unconfirmed')
              AND e.slack_ts IS NULL))
        ORDER BY i.received_at, i.id
        LIMIT ${limit}`),
  );
  const texts = await inputTexts(
    db,
    rows.map((row) => row.input_id),
  );
  return rows.flatMap((row): UnmirroredWebInput[] => {
    const body = texts.get(row.input_id);
    if (body === undefined) return [];
    const input = {
      inputId: row.input_id,
      workspaceId: row.workspace_id,
      agentId: row.agent_id,
      slackAppId: row.slack_app_id,
      installationId: row.installation_id,
      body,
      senderName: row.sender_name,
      senderSlackUserId: row.sender_slack_user_id,
      locale: row.locale,
    };
    if (row.dm_off) return [{ ...input, place: "web_only", reason: "dm_off" }];
    if (row.channel_id !== null) {
      return [
        {
          ...input,
          place: "known",
          channelId: row.channel_id,
          threadTs: row.thread_ts,
        },
      ];
    }
    // The DM is opened only for the person's own message, on a grant an
    // owner approved: a scope the manifest asks for is not one the install holds.
    if (!row.dm_open_granted) {
      return [{ ...input, place: "web_only", reason: "no_dm_scope" }];
    }
    return row.sender_slack_user_id === null
      ? []
      : [{ ...input, place: "open_dm", dmUserId: row.sender_slack_user_id }];
  });
}

/**
 * Leaves a web input on the web: `not_target` while nothing of its mirror
 * is on its way, closing the rows held for its thread unsent.
 */
export function dropInputMirror(
  db: Database,
  inputId: ConversationInputId,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Locked first, as every settle of its mirror takes it.
    await tx.execute(sql`
      SELECT 1 FROM conversation_inputs WHERE id = ${inputId}::uuid FOR UPDATE`);
    const dropped = rowsOf(
      await tx.execute(sql`
        UPDATE conversation_inputs SET slack_mirror = 'not_target'
        WHERE id = ${inputId}::uuid AND slack_mirror = 'pending'
          AND slack_ts IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM slack_outbox so WHERE so.input_id = ${inputId}::uuid)
        RETURNING id`),
    );
    if (dropped.length === 0) return false;
    await closeHeldOfFailedMirror(tx, inputId);
    return true;
  });
}

/** Slack may or may not hold the input's post: a person may send it again. */
export async function markMirrorUnconfirmed(
  tx: Database,
  inputIds: readonly ConversationInputId[],
) {
  if (inputIds.length === 0) return;
  const ids = `{${[...new Set(inputIds)].join(",")}}`;
  // In id order, as every path that takes several inputs does.
  await tx.execute(sql`
    SELECT 1 FROM conversation_inputs
    WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`);
  await tx.execute(sql`
    UPDATE conversation_inputs SET slack_mirror = 'unconfirmed'
    WHERE id = ANY(${ids}::uuid[])
      AND slack_mirror = 'pending' AND slack_ts IS NULL`);
}

export async function clearUnconfirmedMirror(
  tx: Database,
  inputId: ConversationInputId,
) {
  await tx.execute(sql`
    UPDATE conversation_inputs SET slack_mirror = 'pending'
    WHERE id = ${inputId}::uuid AND slack_mirror = 'unconfirmed'`);
}

/**
 * Web inputs still owed a mirror none was enqueued for, received longer than
 * `holdMs` ago, become `unconfirmed`: their DM could not be opened in time,
 * or nothing carries them to Slack any more. Slack is asked nothing more for
 * them; the input and its turn stay as they are.
 */
export function expireUnmirroredInputs(
  db: Database,
  holdMs: number,
): Promise<void> {
  return db.transaction(async (tx) => {
    const owed = sql`slack_mirror = 'pending' AND slack_ts IS NULL
      AND received_at <= now() - make_interval(secs => ${holdMs / 1000})
      AND NOT EXISTS (
        SELECT 1 FROM slack_outbox so WHERE so.input_id = conversation_inputs.id)`;
    // In id order, as every path that takes several inputs does; asked
    // again once locked, as an enqueue holding one may have added its row.
    const ids = rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT id FROM conversation_inputs WHERE ${owed}
        ORDER BY id FOR UPDATE`),
    ).map((row) => row.id);
    if (ids.length === 0) return;
    await tx.execute(sql`
      UPDATE conversation_inputs SET slack_mirror = 'unconfirmed'
      WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[]) AND ${owed}`);
  });
}

/**
 * Whether the web turn `turn` (an alias) holds an answer its topic's mirror
 * has yet to give a Slack thread: the topic has none, and a web input of it
 * is still owed its post, no send of it settled. A DM's own talk has no thread
 * to wait for: its answer waits for the turn's own input, to stand under it.
 * False once the topic has its thread, or each such mirror is in Slack,
 * unconfirmed, failed or left on the web: the answer then goes where the reply
 * store puts it, or nowhere.
 */
export const replyAwaitsMirror = (turn: SQL) => sql`(
  ${turn}.slack_installation_id IS NULL
  AND ${turn}.state = 'decided' AND ${turn}.decision = 'reply'
  AND EXISTS (
    SELECT 1 FROM conversation_topics mt
    JOIN conversation_inputs mi ON mi.topic_id = mt.id
    WHERE mt.id = ${turn}.topic_id AND mt.slack_thread_ts IS NULL
      AND mi.requester_kind = 'user'
      AND mi.slack_mirror = 'pending' AND mi.slack_ts IS NULL
      AND (NOT mt.floor OR EXISTS (SELECT 1 FROM conversation_turn_queue mq
        WHERE mq.turn_id = ${turn}.id AND mq.input_id = mi.id))
      AND (NOT EXISTS (SELECT 1 FROM slack_outbox mo WHERE mo.input_id = mi.id)
        OR EXISTS (SELECT 1 FROM slack_outbox mo WHERE mo.input_id = mi.id
          AND mo.status IN ('pending', 'sending')))))`;

type InputRow = {
  id: string;
  topic_id: string;
  seq: number;
  requester_id: string;
  slack_mirror: ConversationInputSlackMirror;
};

function receiptOf(row: InputRow): WebInputReceipt {
  return {
    inputId: row.id as ConversationInputId,
    topicId: row.topic_id as ConversationTopicId,
    seq: row.seq,
    requester: { kind: "user", id: row.requester_id },
    slackMirror: row.slack_mirror,
  };
}

export function createPostgresConversationInputStore(
  db: Database,
): ConversationInputStore {
  // A suspended account keeps its memberships, so the user row is read too.
  const enabledMember = (workspaceId: string, userId: string) => sql`
    SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ${workspaceId}::uuid AND m.user_id = ${userId}::uuid
      AND m.disabled_at IS NULL AND u.disabled_at IS NULL`;

  async function isMember(workspaceId: string, userId: string) {
    return (
      rowsOf(await db.execute(enabledMember(workspaceId, userId))).length > 0
    );
  }

  function takeWebInput(
    request: TakeWebInputRequest,
  ): Promise<TakeWebInputResult> {
    const agentId = request.agentId.toLowerCase();
    const userId = request.requesterUserId.toLowerCase();
    const fileIds = request.fileIds ?? [];
    return db.transaction(async (tx) => {
      // Retries of one key wait here for each other, so a new topic is
      // opened once; the unique index backs this up.
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(hashtextextended(
          ${`web_input:${agentId}:${userId}:${request.clientMessageId}`}, 0))`);
      // FOR SHARE: a suspension or offboarding waits for this receipt. In
      // the order they take: the user, then the membership, each locked on
      // its own, since a joined row re-read after a lock wait is still the
      // old snapshot's.
      const [user] = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM users
          WHERE id = ${userId}::uuid AND disabled_at IS NULL
          FOR SHARE`),
      );
      if (user === undefined) return { outcome: "not_member" };
      const [membership] = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM memberships
          WHERE workspace_id = ${request.workspaceId}::uuid
            AND user_id = ${userId}::uuid AND disabled_at IS NULL
          FOR SHARE`),
      );
      if (membership === undefined) return { outcome: "not_member" };
      // Compared on the text's hash as written, no trimming or normalizing,
      // so the text itself is not read again; one taken before 0345 without
      // a hash is hashed here.
      const bodyHash = webInputBodyHash(request.body);
      // An input that opened its topic was inserted in the topic's own
      // transaction, whose now() both rows' defaults took.
      const [earlier] = rowsOf<
        InputRow & {
          same_body: boolean;
          same_conversation: boolean;
          opened_topic: boolean;
          floor: boolean;
        }
      >(
        await tx.execute(sql`
          SELECT i.id, i.topic_id, i.seq, i.requester_id, i.slack_mirror,
            COALESCE(i.body_sha256, sha256(convert_to(i.body, 'UTF8'))) = ${bodyHash} AS same_body,
            t.conversation_id = ${request.conversationId}::uuid AS same_conversation,
            t.created_at = i.received_at AS opened_topic, t.floor
          FROM conversation_inputs i
          JOIN conversation_topics t ON t.id = i.topic_id
          WHERE i.agent_id = ${agentId}::uuid AND i.requester_kind = 'user'
            AND i.requester_id = ${userId}
            AND i.client_message_id = ${request.clientMessageId}`),
      );
      if (earlier !== undefined) {
        const sent = (await filesOfInputs(tx, [earlier.id])).get(earlier.id);
        if (
          !earlier.same_body ||
          (sent ?? []).map(({ id }) => id).join() !== fileIds.join()
        ) {
          return { outcome: "body_mismatch" };
        }
        const sameTopic =
          earlier.same_conversation &&
          (request.topicId === null
            ? earlier.opened_topic || earlier.floor
            : (!earlier.opened_topic || earlier.floor) &&
              earlier.topic_id === request.topicId.toLowerCase());
        return sameTopic
          ? { outcome: "replayed", receipt: receiptOf(earlier) }
          : { outcome: "topic_mismatch" };
      }
      const [conversation] = rowsOf<{
        kind: ConversationKind;
        team_id: string | null;
      }>(
        await tx.execute(sql`
          SELECT kind, team_id FROM conversations
          WHERE id = ${request.conversationId}::uuid
            AND workspace_id = ${request.workspaceId}::uuid
            AND agent_id = ${agentId}::uuid`),
      );
      if (conversation === undefined) {
        throw new Error(
          `conversation ${request.conversationId} is no conversation of agent ${agentId}`,
        );
      }
      // Read here, not before the transaction, so an unlink racing this
      // receipt either commits first and is seen, or waits for it.
      const links = rowsOf<{ external_tenant: string }>(
        await tx.execute(sql`
          SELECT external_tenant FROM linked_accounts
          WHERE workspace_id = ${request.workspaceId}::uuid
            AND user_id = ${userId}::uuid
            AND provider = 'slack' AND status = 'active'
          FOR SHARE`),
      );
      if (
        conversation.kind === "channel" &&
        !links.some((link) => link.external_tenant === conversation.team_id)
      ) {
        return { outcome: "unlinked" };
      }
      // Slack can mirror it only through the agent's app, installed in a
      // team the person is linked in (a channel's own team for a channel).
      // A team's talk is in no Slack.
      const teams =
        conversation.kind === "team"
          ? []
          : conversation.kind === "channel" && conversation.team_id !== null
            ? [conversation.team_id]
            : links.map((link) => link.external_tenant);
      const installed =
        teams.length > 0 &&
        rowsOf<{ installed: boolean }>(
          await tx.execute(sql`
            SELECT ${agentInstalledIn({
              workspaceId: sql`${request.workspaceId}::uuid`,
              agentId: sql`${agentId}::uuid`,
              teams: sql.join(
                teams.map((team) => sql`${team}`),
                sql`, `,
              ),
            })} AS installed`),
        )[0]?.installed === true;
      const slackMirror: ConversationInputSlackMirror = installed
        ? "pending"
        : "not_target";
      // Before the first write, as a refusal commits.
      const owner = { workspaceId: request.workspaceId, userId };
      if ((await lockMessageFiles(tx, owner, fileIds)) === null) {
        return { outcome: "file_unavailable" };
      }
      let topicId: string;
      const named =
        request.topicId ??
        (conversation.kind === "channel"
          ? null
          : await floorTopicOf(tx, request.conversationId));
      if (named === null) {
        topicId = randomUUID();
        await tx.execute(sql`
          INSERT INTO conversation_topics (
            id, workspace_id, agent_id, conversation_id, conversation_kind
          ) VALUES (
            ${topicId}::uuid, ${request.workspaceId}::uuid, ${agentId}::uuid,
            ${request.conversationId}::uuid, ${conversation.kind}
          )`);
      } else {
        // One taker per topic at a time, as for a Slack input, so the
        // topic's highest number plus one is free.
        const [topic] = rowsOf<{ id: string }>(
          await tx.execute(sql`
            SELECT id FROM conversation_topics
            WHERE id = ${named}::uuid
              AND conversation_id = ${request.conversationId}::uuid
              AND agent_id = ${agentId}::uuid
            FOR NO KEY UPDATE`),
        );
        if (topic === undefined || (await topicHiddenNow(tx, topic.id))) {
          return { outcome: "topic_not_found" };
        }
        topicId = topic.id;
      }
      // The text goes to the input's turn row, which the input row points at;
      // the input row keeps a copy for an image before 0345.
      const turnId = await insertWebInputTurn(tx, {
        workspaceId: request.workspaceId,
        agentId,
        conversationId: request.conversationId,
        topicId: topicId as ConversationTopicId,
        requesterUserId: userId,
        body: request.body,
      });
      const [row] = rowsOf<InputRow>(
        await tx.execute(sql`
          INSERT INTO conversation_inputs (
            id, workspace_id, agent_id, topic_id, seq,
            requester_kind, requester_id,
            client_message_id, body, body_sha256, conversation_turn_id,
            slack_mirror, time_zone, web_session_id
          )
          SELECT ${randomUUID()}::uuid, ${request.workspaceId}::uuid,
            ${agentId}::uuid, ${topicId}::uuid,
            COALESCE(MAX(i.seq), 0) + 1,
            'user', ${userId},
            ${request.clientMessageId}, ${request.body}, ${bodyHash},
            ${turnId}::uuid,
            ${slackMirror}, ${request.timeZone ?? null},
            ${request.webSessionId ?? null}::uuid
          FROM conversation_inputs i WHERE i.topic_id = ${topicId}::uuid
          RETURNING id, topic_id, seq, requester_id, slack_mirror`),
      );
      if (row === undefined)
        throw new Error("input row is missing after its insert");
      await attachMessageFiles(tx, fileIds, { inputId: row.id });
      await noteProposalReply(tx, { topicId, ts: null });
      // The Slack role mirrors it into the topic's thread.
      if (row.slack_mirror === "pending") await wakeSlack(tx, "outbox");
      return { outcome: "taken", receipt: receiptOf(row) };
    });
  }

  function resendMirror(
    request: ResendMirrorRequest,
  ): ReturnType<ConversationInputStore["resendMirror"]> {
    const userId = request.requesterUserId.toLowerCase();
    return db.transaction(async (tx) => {
      // FOR SHARE, as takeWebInput takes them: a suspension or offboarding
      // waits, and one committed first leaves nothing to send.
      const [user] = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM users
          WHERE id = ${userId}::uuid AND disabled_at IS NULL
          FOR SHARE`),
      );
      if (user === undefined) return "not_found";
      const [membership] = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM memberships
          WHERE workspace_id = ${request.workspaceId}::uuid
            AND user_id = ${userId}::uuid AND disabled_at IS NULL
          FOR SHARE`),
      );
      if (membership === undefined) return "not_found";
      // FOR UPDATE: two presses at once send one mirror.
      const [input] = rowsOf<{
        slack_mirror: ConversationInputSlackMirror;
        slack_ts: string | null;
      }>(
        await tx.execute(sql`
          SELECT i.slack_mirror, i.slack_ts
          FROM conversation_inputs i
          JOIN conversation_topics tp ON tp.id = i.topic_id
          WHERE i.id = ${request.inputId}::uuid
            AND i.workspace_id = ${request.workspaceId}::uuid
            AND i.agent_id = ${request.agentId.toLowerCase()}::uuid
            AND i.requester_kind = 'user'
            AND i.requester_id = ${userId}
            AND tp.conversation_id = ${request.conversationId}::uuid
          FOR UPDATE OF i`),
      );
      if (input === undefined) return "not_found";
      if (input.slack_mirror !== "unconfirmed" || input.slack_ts !== null) {
        return "not_unconfirmed";
      }
      if (!(await requeueInputMirror(tx, request.inputId))) {
        return "not_unconfirmed";
      }
      await tx.execute(sql`
        UPDATE conversation_inputs SET slack_mirror = 'pending'
        WHERE id = ${request.inputId}::uuid`);
      await wakeSlack(tx, "outbox");
      return "enqueued";
    });
  }

  async function keepNotStarted(
    request: Parameters<ConversationInputStore["keepNotStarted"]>[0],
  ): Promise<void> {
    await db.execute(sql`
      UPDATE conversation_inputs SET not_started_reason = ${storedReason(request.reason)}
      WHERE id = ${request.inputId}::uuid
        AND workspace_id = ${request.workspaceId}::uuid
        AND client_message_id IS NOT NULL`);
  }

  return { isMember, takeWebInput, resendMirror, keepNotStarted };
}
