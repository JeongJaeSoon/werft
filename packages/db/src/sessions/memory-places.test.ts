import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_KIND_VALUES,
  type ConversationKind,
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
  SURFACE_CHANNEL_KIND_VALUES,
} from "@werft-ai/contracts";
import {
  type MemoryAudience,
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxKind,
} from "@werft-ai/platform";

// Every place an agent's words may be read in, and who the folders of its
// memory are judged by there. A place added to the product and not here does
// not compile, and fails below: say who reads it, see that `sessionAudiences`
// or `conversationAudiences` says the same, and add its row to the table of
// docs/architecture/permissions.md.

type Readers = MemoryAudience["kind"];

/** A session's share: who sees it on the web. */
const SHARES: Record<SessionShareScope, readonly Readers[]> = {
  private: ["person", "assistant"],
  people: ["members"],
  team: ["members"],
  // Whoever sees the agent's sessions: everyone, its managing team, or that
  // team and the member in none of it who made the session.
  workspace: ["workspace", "managing_team", "members"],
  private_channel: ["channel", "shared_channel"],
};

/** The conversation a turn answers in, or a session was opened under. */
const CONVERSATIONS: Record<ConversationKind, readonly Readers[]> = {
  dm: ["person", "assistant"],
  channel: ["workspace", "channel", "shared_channel"],
  // Its team while it manages the agent; some members alone once it does not.
  team: ["managing_team", "members"],
};

/** A Slack channel the agent is in, by what Slack says it is. */
const CHANNELS: Record<
  (typeof SURFACE_CHANNEL_KIND_VALUES)[number],
  readonly Readers[]
> = {
  dm: ["person", "assistant"],
  public_channel: ["workspace", "shared_channel"],
  private_channel: ["channel", "shared_channel"],
};

/**
 * What goes out to Slack, by whose readers it was judged. `session`: a channel
 * the session answers in, its routine's and that of the thread a personal
 * session is attached to included. `conversation`: the conversation
 * of the turn. `none`: Werft's own line, with no word of a turn's answer.
 */
const OUTBOX: Record<SurfaceOutboxKind, "session" | "conversation" | "none"> = {
  instruction: "session",
  reply: "session",
  input_notice: "session",
  progress: "session",
  thread_post: "session",
  file_post: "session",
  conversation_reply: "conversation",
  task_proposal: "conversation",
  routine_proposal: "conversation",
  channel_introduction: "conversation",
  look_around_post: "conversation",
  look_around_proposal: "conversation",
  notice: "none",
  failure_notice: "none",
  welcome: "none",
  action_notice: "none",
  model_notice: "none",
  input_mirror: "none",
  channel_notice: "none",
  reaction: "none",
  emergency_stop_notice: "none",
  approval_dm: "none",
  routine_notice: "none",
  publish_notice: "none",
  channel_scope_notice: "none",
  agent_admin_dm: "none",
  listen_change: "none",
  publish_dm: "none",
  budget_notice: "none",
  finish_dm: "none",
  handoff_line: "none",
};

describe("the places an answer is read in", () => {
  test.each([
    ["session shares", SESSION_SHARE_SCOPE_VALUES, SHARES],
    ["conversations", CONVERSATION_KIND_VALUES, CONVERSATIONS],
    ["Slack channels", SURFACE_CHANNEL_KIND_VALUES, CHANNELS],
    ["Slack posts", SURFACE_OUTBOX_KIND_VALUES, OUTBOX],
  ] as const)(
    "the %s are all in the table of who reads them",
    (_what, values, table) => {
      expect(Object.keys(table).sort()).toEqual([...values].sort());
    },
  );
});
