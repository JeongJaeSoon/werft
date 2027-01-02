import {
  HANDOFF_END_DETAIL_VALUES,
  HANDOFF_KEPT_END_VALUES,
  HANDOFF_MESSAGE_KIND_VALUES,
  HANDOFF_STATE_VALUES,
  HANDOFF_TEXT_MAX,
  HANDOFF_TITLE_MAX,
  type HandoffEndDetail,
  type HandoffId,
  type HandoffKeptEnd,
  type HandoffMessageKind,
  type HandoffState,
  type RequesterAuth,
  type SessionId,
} from "@werft-ai/contracts";
import {
  type AskedPost,
  HANDOFF_WAKE_STATES,
  type HandoffReturnRef,
  type HandoffWakeState,
  type TextAuthor,
  type ToldChannels,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, sessions, type turns, users } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";

type TurnSources = NonNullable<(typeof turns.$inferSelect)["sources"]>;

/**
 * Work one agent gave another: one row from the giver's turn to the end. The
 * giver is a session's turn or a conversation's, and those one turn made
 * wake it together. `send_key` names the handoff within its turn, so a turn
 * run again hands nothing on twice. Conversation ids carry no foreign key:
 * those tables belong to a layer above this one, which clears these rows.
 */
export const agentHandoffs = pgTable(
  "agent_handoffs",
  {
    id: uuid().primaryKey().$type<HandoffId>(),
    workspaceId: uuid("workspace_id").notNull(),
    giverAgentId: uuid("giver_agent_id").notNull(),
    receiverAgentId: uuid("receiver_agent_id").notNull(),
    giverSessionId: uuid("giver_session_id")
      .$type<SessionId>()
      .references(() => sessions.id, { onDelete: "cascade" }),
    giverTurnSequence: integer("giver_turn_sequence"),
    giverTopicId: uuid("giver_topic_id"),
    giverTurnId: uuid("giver_turn_id"),
    // The Slack post of the person's call the topic's turn carries out.
    giverSourceTs: text("giver_source_ts"),
    // Whose main conversation the receiver's session is listed under.
    conversationId: uuid("conversation_id"),
    // Who may see work begun in the conversation; where a session was asked
    // for and its share are read when the receiver's session opens.
    shareScope: text("share_scope").$type<"private" | "private_channel">(),
    // Set when the giver's turn was told of other channels: the receiver's
    // session is closed to guests from its start.
    toldChannels: jsonb("told_channels").$type<ToldChannels>(),
    sendKey: text("send_key").notNull(),
    // The giver's own words, so emptied with the messages.
    title: text(),
    // Of a conversation's turn, the posts a person asked for it with: compared
    // with, never shown, and emptied with the messages or each with its post.
    askedPosts: jsonb("asked_posts").$type<AskedPost[]>(),
    state: text().$type<HandoffState>().notNull().default("opening"),
    // The person whose request began it all, and the credential it came in on
    // (`turns.requester_auth`): each act for them is judged as theirs, now.
    askedByUserId: uuid("asked_by_user_id")
      .notNull()
      .references(() => users.id),
    askedAuth: jsonb("asked_auth").$type<RequesterAuth>(),
    // When a person last wrote to the giver, as of the handoff or an answer
    // of a person's turn: what the two said since is counted for repeats.
    personWroteAt: timestamp("person_wrote_at", {
      withTimezone: true,
    }).notNull(),
    receiverSessionId: uuid("receiver_session_id")
      .$type<SessionId>()
      .references(() => sessions.id, { onDelete: "cascade" }),
    openTries: integer("open_tries").notNull().default(0),
    nextOpenAt: timestamp("next_open_at", { withTimezone: true }),
    // Set each time the pass takes it up, so that one it can do nothing for
    // yet lets the others by; null once it moves on, to be looked at at once.
    lookAgainAt: timestamp("look_again_at", { withTimezone: true }),
    // How often the answer the work came to could not be checked for secrets.
    answerTries: integer("answer_tries").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason").$type<HandoffKeptEnd>(),
    // Says more of `no_budget`; of any other reason, left from before it.
    endDetail: text("end_detail").$type<HandoffEndDetail>(),
    // When a turn of the giver took the end, or it was settled that none will;
    // of `giver_stopped`, when the session that did the work was ended too.
    endToldAt: timestamp("end_told_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "agent_handoffs_giver_fk",
      columns: [table.workspaceId, table.giverAgentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    foreignKey({
      name: "agent_handoffs_receiver_fk",
      columns: [table.workspaceId, table.receiverAgentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    uniqueIndex("agent_handoffs_session_send_uniq")
      .on(table.giverSessionId, table.giverTurnSequence, table.sendKey)
      .where(sql`${table.giverSessionId} IS NOT NULL`),
    uniqueIndex("agent_handoffs_turn_send_uniq")
      .on(table.giverTurnId, table.sendKey)
      .where(sql`${table.giverTurnId} IS NOT NULL`),
    unique("agent_handoffs_receiver_session_uniq").on(table.receiverSessionId),
    index("agent_handoffs_topic_idx").on(table.giverTopicId, table.createdAt),
    // The few still going on, which the pass reads every few seconds.
    index("agent_handoffs_open_idx")
      .on(table.state, table.nextOpenAt)
      .where(sql`${table.state} <> 'ended'`),
    // The ended whose giver has not heard yet, which it reads too.
    index("agent_handoffs_untold_idx")
      .on(table.endedAt)
      .where(sql`${table.state} = 'ended' AND ${table.endToldAt} IS NULL`),
    // Emptied by a release that did not know the ask, or with a post of it
    // alone deleted.
    index("agent_handoffs_ask_left_idx")
      .on(table.id)
      .where(sql`${table.askedPosts} IS NOT NULL AND ${table.title} IS NULL`),
    index("agent_handoffs_giver_idx").on(
      table.workspaceId,
      table.giverAgentId,
      table.createdAt,
    ),
    index("agent_handoffs_receiver_idx").on(
      table.workspaceId,
      table.receiverAgentId,
      table.createdAt,
    ),
    check(
      "agent_handoffs_state_check",
      sql`${table.state} IN (${sqlLiterals(HANDOFF_STATE_VALUES)})`,
    ),
    check(
      "agent_handoffs_agents_check",
      sql`${table.giverAgentId} <> ${table.receiverAgentId}`,
    ),
    check(
      "agent_handoffs_place_check",
      sql`(${table.giverSessionId} IS NULL) = (${table.giverTurnSequence} IS NULL)
        AND (${table.giverTopicId} IS NULL) = (${table.giverTurnId} IS NULL)
        AND (${table.giverTopicId} IS NULL) = (${table.giverSourceTs} IS NULL)
        AND num_nonnulls(${table.giverSessionId}, ${table.giverTopicId}) = 1
        AND (${table.giverTopicId} IS NULL OR ${table.conversationId} IS NOT NULL)`,
    ),
    check(
      "agent_handoffs_share_scope_check",
      sql`${table.shareScope} IS NULL OR (${table.shareScope} IN ('private', 'private_channel') AND ${table.giverTopicId} IS NOT NULL)`,
    ),
    check(
      "agent_handoffs_send_key_check",
      sql`char_length(${table.sendKey}) BETWEEN 1 AND 256`,
    ),
    check(
      "agent_handoffs_title_check",
      sql`${table.title} IS NULL OR char_length(${table.title}) BETWEEN 1 AND ${sql.raw(String(HANDOFF_TITLE_MAX))}`,
    ),
    check("agent_handoffs_open_tries_check", sql`${table.openTries} >= 0`),
    // Between opening and its end the work has a session; an end may come
    // before one ever opened.
    check(
      "agent_handoffs_opened_check",
      sql`(${table.receiverSessionId} IS NULL) = (${table.openedAt} IS NULL)
        AND CASE ${table.state}
          WHEN 'opening' THEN ${table.receiverSessionId} IS NULL AND ${table.nextOpenAt} IS NOT NULL
          WHEN 'ended' THEN ${table.nextOpenAt} IS NULL
          ELSE ${table.receiverSessionId} IS NOT NULL AND ${table.nextOpenAt} IS NULL
        END`,
    ),
    check(
      "agent_handoffs_ended_check",
      sql`CASE ${table.state}
        WHEN 'ended' THEN ${table.endedAt} IS NOT NULL AND ${table.endReason} IS NOT NULL
          AND ${table.endReason} IN (${sqlLiterals(HANDOFF_KEPT_END_VALUES)})
        ELSE num_nonnulls(${table.endedAt}, ${table.endReason}, ${table.endToldAt}) = 0
      END`,
    ),
    check(
      "agent_handoffs_end_detail_check",
      sql`${table.endDetail} IS NULL OR ${table.endDetail} IN (${sqlLiterals(HANDOFF_END_DETAIL_VALUES)})`,
    ),
  ],
);

/**
 * What the two agents wrote to each other, in order. `written_key` names the
 * writing within the handoff (the turn or the tool call), so a turn run
 * again writes nothing twice. A null body was emptied: what it came from is
 * deleted, or the session's content is.
 */
export const handoffMessages = pgTable(
  "handoff_messages",
  {
    id: uuid().primaryKey().defaultRandom(),
    handoffId: uuid("handoff_id")
      .notNull()
      .$type<HandoffId>()
      .references(() => agentHandoffs.id, { onDelete: "cascade" }),
    sequence: integer().notNull(),
    kind: text().$type<HandoffMessageKind>().notNull(),
    writtenKey: text("written_key").notNull(),
    body: text(),
    // The Slack messages the writing turn read, never their text.
    sources: jsonb().$type<TurnSources>(),
    // Who wrote what the writing turn read: the turn that takes this counts
    // them as its own.
    textAuthors: jsonb("text_authors")
      .$type<TextAuthor[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // When a turn of the agent it was written to took it.
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    // Of a question, when the giver was told, once, that only the person who
    // asked for the work may answer it.
    askerAwaitedAt: timestamp("asker_awaited_at", { withTimezone: true }),
    // The conversation turn that was told so, whose reply says it.
    askerAwaitedTurnId: uuid("asker_awaited_turn_id"),
  },
  (table) => [
    // Which messages a delete mark's place is in.
    index("handoff_messages_sources_idx")
      .using("gin", table.sources.op("jsonb_path_ops"))
      .where(sql`${table.sources} IS NOT NULL`),
    unique("handoff_messages_sequence_uniq").on(
      table.handoffId,
      table.sequence,
    ),
    unique("handoff_messages_written_uniq").on(
      table.handoffId,
      table.writtenKey,
    ),
    check("handoff_messages_sequence_check", sql`${table.sequence} >= 1`),
    check(
      "handoff_messages_kind_check",
      sql`${table.kind} IN (${sqlLiterals(HANDOFF_MESSAGE_KIND_VALUES)})`,
    ),
    check(
      "handoff_messages_written_key_check",
      sql`char_length(${table.writtenKey}) BETWEEN 1 AND 256`,
    ),
    check(
      "handoff_messages_body_check",
      sql`${table.body} IS NULL OR char_length(${table.body}) BETWEEN 1 AND ${sql.raw(String(HANDOFF_TEXT_MAX))}`,
    ),
  ],
);

/**
 * The one line a Slack thread has for all the work a turn there handed on,
 * edited in place. The giver carries no foreign key: a line that shows words
 * is still to lose them once the session they came from is gone.
 */
export const handoffLines = pgTable(
  "handoff_lines",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    giverSessionId: uuid("giver_session_id").$type<SessionId>(),
    giverTurnSequence: integer("giver_turn_sequence"),
    giverTurnId: uuid("giver_turn_id"),
    /** Where it stands, once a look of it is queued. */
    installationId: uuid("installation_id"),
    channelId: text("channel_id"),
    // The looks queued so far, the last of them named in its outbox row's key.
    version: integer().notNull().default(0),
    /** What the last of them was of, so that nothing new queues nothing. */
    look: text(),
    /** Until its last look is in Slack. */
    live: boolean().notNull().default(true),
    /** The sessions whose words may be in Slack. */
    shown: uuid().array().$type<SessionId[]>().notNull().default([]),
    lookAt: timestamp("look_at", { withTimezone: true }).notNull().defaultNow(),
    /** When it was last told whether all in the channel may read those; null to be judged at once. */
    judgedAt: timestamp("judged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("handoff_lines_session_uniq").on(
      table.giverSessionId,
      table.giverTurnSequence,
    ),
    unique("handoff_lines_turn_uniq").on(table.giverTurnId),
    index("handoff_lines_due_idx")
      .on(table.lookAt)
      .where(sql`${table.live} OR cardinality(${table.shown}) > 0`),
    index("handoff_lines_channel_idx")
      .on(table.installationId, table.channelId)
      .where(sql`cardinality(${table.shown}) > 0`),
    check(
      "handoff_lines_giver_check",
      sql`(${table.giverSessionId} IS NULL) = (${table.giverTurnSequence} IS NULL)
        AND num_nonnulls(${table.giverSessionId}, ${table.giverTurnId}) = 1`,
    ),
    check(
      "handoff_lines_version_check",
      sql`${table.version} >= 0 AND (${table.version} = 0) = (${table.look} IS NULL)
        AND (${table.version} = 0) = (${table.channelId} IS NULL)
        AND (${table.channelId} IS NULL) = (${table.installationId} IS NULL)`,
    ),
  ],
);

/**
 * The conversation turns that what came back woke, one row each. A turn that
 * ended with nothing decided leaves the same words to the next: `input_id`
 * names them in the thread's line, and `attempt` the try.
 */
export const handoffWakes = pgTable(
  "handoff_wakes",
  {
    // No foreign key, as of the conversation ids above.
    turnId: uuid("turn_id").primaryKey(),
    // One of those it was told of: they share their giver's turn and asker.
    handoffId: uuid("handoff_id")
      .notNull()
      .$type<HandoffId>()
      .references(() => agentHandoffs.id, { onDelete: "cascade" }),
    inputId: uuid("input_id").notNull(),
    attempt: integer().notNull(),
    // How many of the tries so far failed at the work, this one counted.
    failures: integer().notNull().default(0),
    /** What it was told of. */
    told: jsonb().$type<Omit<HandoffReturnRef, "notForAll">[]>().notNull(),
    state: text().$type<HandoffWakeState>().notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("handoff_wakes_handoff_idx").on(table.handoffId, table.createdAt),
    index("handoff_wakes_open_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'open'`),
    unique("handoff_wakes_input_uniq").on(table.inputId, table.attempt),
    check(
      "handoff_wakes_state_check",
      sql`${table.state} IN (${sqlLiterals(HANDOFF_WAKE_STATES)})`,
    ),
    check(
      "handoff_wakes_tries_check",
      sql`${table.attempt} >= 1 AND ${table.failures} BETWEEN 0 AND ${table.attempt}`,
    ),
  ],
);
