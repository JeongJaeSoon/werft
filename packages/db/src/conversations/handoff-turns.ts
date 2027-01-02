import type {
  ConversationKind,
  ConversationTurnId,
  RequesterAuth,
  SurfaceChannelKind,
} from "@werft-ai/contracts";
import {
  type AskedPost,
  askedPostsOf,
  askedWordsOf,
  type ConversationHandingStore,
  type ConversationHandingTurn,
  type ConversationTurnSurfaceSubject,
  type HandoffAsker,
  type SecretBox,
  type StoredSourceSet,
  shareScopeOf,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import { type HandoffStoreParts, toldToTurn } from "../handoffs/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { textAuthorsFor } from "../surface/index.ts";
import { shareAgentRow } from "./conversation-call-store.ts";
import { keptTurnRequest } from "./conversation-turn-queue.ts";
import { personPostedAt } from "./follow-up-chain.ts";
import { followUpSources, turnWoken } from "./follow-up-wake.ts";
import { slackPlaceOf } from "./turn-asks.ts";

// A conversation's turn as it hands work to another agent: who it is for,
// from where, and what it has read.

type HandingRow = {
  requester_kind: string;
  requester_id: string;
  sources: StoredSourceSet | null;
  slack_subject: ConversationTurnSurfaceSubject | null;
  installation_id: string | null;
  assistant: boolean;
  kind: ConversationKind;
  team_id: string | null;
  channel_id: string | null;
  channel_kind: SurfaceChannelKind | null;
  mention_ts: string | null;
  woken: boolean;
  handed: {
    asked_by_user_id: string;
    asked_auth: RequesterAuth | null;
    giver_source_ts: string;
    asked_posts: AskedPost[] | null;
  } | null;
  person_at: Date | string;
  earlier: string[];
};

/** The person on the Slack account their post was judged by; null for none. */
function linkedAsker(row: HandingRow): HandoffAsker | null {
  const subject = row.slack_subject?.subject;
  const account = subject?.linked_account;
  if (
    row.requester_kind !== "user" ||
    subject === undefined ||
    account === undefined ||
    row.installation_id === null
  ) {
    return null;
  }
  const kind = subject.surface.slack_user_kind;
  return {
    userId: row.requester_id,
    auth: {
      method: "slack_link",
      installation_id: row.installation_id,
      linked_account_id: account.id,
      linked_account_revision: account.revision,
      ...(kind === undefined ? {} : { slack_user_kind: kind }),
    },
  };
}

/** Whose request the turn carries out, and what woke it. */
function askOf(
  row: HandingRow,
): Pick<
  ConversationHandingTurn,
  "begunByPerson" | "personLinked" | "wokenBy" | "asker" | "sourceTs"
> {
  const { handed } = row;
  if (handed !== null) {
    return {
      begunByPerson: true,
      personLinked: true,
      wokenBy: "handoff",
      asker: { userId: handed.asked_by_user_id, auth: handed.asked_auth },
      sourceTs: handed.giver_source_ts,
    };
  }
  if (row.woken) {
    return {
      begunByPerson: true,
      personLinked: true,
      wokenBy: "other",
      asker: null,
      sourceTs: null,
    };
  }
  const web = row.kind !== "channel" && row.installation_id === null;
  const asker = linkedAsker(row);
  return {
    // Unasked talk is the agent's own turn, and answers no one's call.
    begunByPerson:
      (row.requester_kind === "user" || row.requester_kind === "slack_user") &&
      (web || row.mention_ts !== null),
    personLinked: asker !== null,
    wokenBy: "person",
    asker,
    sourceTs: row.mention_ts,
  };
}

export function createPostgresConversationHandingStore(
  db: Database,
  secretBox: SecretBox,
): ConversationHandingStore {
  /** The ask itself: a turn woken by what came back goes on with the first. */
  async function askedPosts(
    row: HandingRow,
    turnId: ConversationTurnId,
  ): Promise<AskedPost[] | null> {
    if (row.handed !== null) return row.handed.asked_posts;
    const text = await keptTurnRequest(db, secretBox, turnId);
    if (text === null) return null;
    const { asks, parts } = row.slack_subject ?? {};
    const posts =
      asks === undefined
        ? [{ ts: row.mention_ts, text: askedWordsOf(text, parts).text }]
        : askedPostsOf(text, asks);
    const place = { team_id: row.team_id, channel_id: row.channel_id };
    return posts.map((post) => ({ ...place, ...post }));
  }

  return {
    async handingTurn(turnId) {
      const [row] = rowsOf<HandingRow>(
        await db.execute(sql`
          SELECT t.requester_kind, t.requester_id, t.sources, t.slack_subject,
            t.slack_installation_id AS installation_id,
            EXISTS (SELECT 1 FROM agents a
              WHERE a.id = t.agent_id AND a.kind = 'assistant') AS assistant,
            p.kind, p.team_id, p.channel_id,
            ${channelKindOf(sql`c`)} AS channel_kind,
            (SELECT e.ts FROM conversation_engagements e
              WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'
              LIMIT 1) AS mention_ts,
            ${turnWoken(sql`t.id`)} AS woken,
            CASE WHEN h.id IS NOT NULL THEN jsonb_build_object(
              'asked_by_user_id', h.asked_by_user_id,
              'asked_auth', h.asked_auth,
              'giver_source_ts', h.giver_source_ts,
              'asked_posts', h.asked_posts) END AS handed,
            -- A post the inbox no longer keeps is the turn's own at the latest.
            coalesce(greatest(h.person_wrote_at,
              ${personPostedAt(sql`t.agent_id`, sql`t.topic_id`)}),
              t.created_at) AS person_at,
            ARRAY(SELECT before.turn_id::text
              FROM conversation_turn_queue mine
              JOIN conversation_turn_queue before
                ON before.input_id = mine.input_id
                AND before.attempt < mine.attempt
              WHERE mine.turn_id = t.id) AS earlier
          FROM conversation_turns t
          JOIN conversations c ON c.id = t.conversation_id
          JOIN ${slackPlaceOf(sql`t.topic_id`)} p ON true
          LEFT JOIN handoff_wakes k ON k.turn_id = t.id
          LEFT JOIN agent_handoffs h ON h.id = k.handoff_id
          WHERE t.id = ${turnId}::uuid`),
      );
      if (row === undefined) return null;
      const ask = askOf(row);
      const told = await toldToTurn(db, turnId);
      const posts = await askedPosts(row, turnId);
      // The work goes with each post that asked, so it rests on every one.
      const asked = new Set(
        [ask.sourceTs, ...(posts ?? []).map(({ ts }) => ts)].filter(
          (ts) => ts !== null,
        ),
      );
      return {
        ...ask,
        askedPosts: posts,
        assistantTalk: row.assistant,
        place:
          row.kind !== "channel" && row.installation_id === null
            ? "web_conversation"
            : "other",
        personWroteAt: new Date(row.person_at),
        earlierTurnIds: row.earlier,
        shareScope:
          shareScopeOf({
            dm: row.kind === "dm",
            channelKind: row.channel_kind,
          }) ?? null,
        sources: [...asked].reduce<StoredSourceSet | null>(
          (read, ts) =>
            followUpSources(read, {
              teamId: row.team_id,
              channelId: row.channel_id,
              ts,
            }),
          row.sources,
        ),
        toldAuthors: told.flatMap(({ word }) => word?.textAuthors ?? []),
      };
    },

    textAuthors: (input) => textAuthorsFor(db, input),
  };
}

/** `HandoffStoreParts.conversationTurnRuns`, by the rows a stop takes. */
export const conversationTurnRuns: HandoffStoreParts["conversationTurnRuns"] =
  async (tx, { agentId, turnId }) => {
    const { stopped } = await shareAgentRow(tx, agentId);
    const running = rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_turns
        WHERE id = ${turnId}::uuid AND state = 'running'
        FOR UPDATE`),
    );
    return !stopped && running.length > 0;
  };
