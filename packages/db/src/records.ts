/**
 * The tables that keep a record of what happened, each with the rules it is
 * held to. A new record goes here first; docs/architecture/records.md says
 * how. The purge's list takes its answer from here, and tests compare the
 * audit lists (app-role.ts, sessions/audit-exports.ts), the columns and the
 * document with it. Sums, reservations and what a worker needs to go on are
 * no records: they are not here.
 */
export type RecordRule = {
  /**
   * `work` is what was asked and answered, `call` how a model call went,
   * `money` what it cost, `tool` which tool ran, and `audit` who allowed what
   * and what was reached.
   */
  kind: "work" | "call" | "money" | "tool" | "audit";
  /** The question a reader brings to it. */
  answers: string;
  /** The column that names one row. */
  id: string;
  /**
   * What the columns that name a turn hold: its number in the session
   * (`sequence`), the id of its row in turns (`row`), or a conversation turn's
   * id (`conversation`). Empty when it names none.
   */
  turn: readonly ("sequence" | "row" | "conversation")[];
  /**
   * What it holds of people's and agents' text: nothing, names of things, the
   * reason a person gave, or all of it.
   */
  words: "none" | "names" | "reason" | "full";
  /** Who may read it, by the rule that decides it. */
  seenBy: string;
  /** What the purge of a long unused session does; `no session` names none. */
  onSessionPurge: "keep" | "purge" | "no session";
  /** False when the app's role may delete no row. */
  deletable: boolean;
  /** Written to the audit export's bucket. */
  exported: boolean;
};

export const RECORDS = {
  turns: {
    kind: "work",
    answers: "what a session was asked, and how each turn ended",
    id: "id",
    turn: ["row", "sequence"],
    words: "full",
    seenBy: "session.read",
    // Emptied to a skeleton (sessions/cleanup-skeleton.ts): usage and the
    // metrics count turns as they are read.
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  events: {
    kind: "work",
    answers: "what the agent said and did in a turn, step by step",
    id: "id",
    turn: ["row"],
    words: "full",
    seenBy: "session.read",
    onSessionPurge: "purge",
    deletable: true,
    exported: false,
  },
  conversation_turns: {
    kind: "work",
    answers: "what a conversation asked, and what it was answered",
    id: "id",
    turn: ["conversation"],
    words: "full",
    seenBy: "conversation_turn.read, and conversation.view of each turn",
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  agent_handoffs: {
    kind: "work",
    answers: "what work one agent handed another, and how it ended",
    id: "id",
    turn: ["sequence", "conversation"],
    words: "full",
    seenBy: "session.read of both sessions, or conversation.view of the giver",
    // Its title and its messages are emptied as either session is purged.
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  handoff_messages: {
    kind: "work",
    answers: "what the two agents wrote to each other of handed work",
    id: "id",
    turn: ["conversation"],
    words: "full",
    seenBy: "as the handoff",
    onSessionPurge: "no session",
    deletable: true,
    exported: false,
  },
  model_calls: {
    kind: "call",
    answers: "how one model call ended, and how long it took",
    id: "exchange_id",
    turn: ["sequence"],
    words: "none",
    seenBy: "usage, and the session or conversation it was asked in",
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  provider_usage: {
    kind: "money",
    answers: "what a session's model call cost",
    id: "exchange_id",
    turn: [],
    words: "none",
    seenBy: "usage; a session's own cost, session.read too",
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  conversation_calls: {
    kind: "money",
    answers: "what a conversation's model call cost",
    id: "id",
    turn: ["conversation"],
    words: "none",
    seenBy: "usage",
    onSessionPurge: "no session",
    deletable: true,
    exported: false,
  },
  achievement_judgment_usage: {
    kind: "money",
    answers: "what judging a session's achievement cost",
    id: "exchange_id",
    turn: [],
    words: "none",
    seenBy: "usage",
    onSessionPurge: "no session",
    deletable: true,
    exported: false,
  },
  tool_calls: {
    kind: "tool",
    answers: "which tool was called, and whether it worked",
    id: "use_event_id",
    turn: [],
    words: "names",
    seenBy: "usage, or session.read",
    // Its delete trigger counts the calls left: a delete would lower the count.
    onSessionPurge: "keep",
    deletable: true,
    exported: false,
  },
  package_versions: {
    kind: "tool",
    answers: "which version of a public package was ever installed, and when",
    id: "version",
    turn: [],
    words: "names",
    seenBy: "no screen: its alerts, workspace.manage",
    onSessionPurge: "no session",
    deletable: true,
    exported: false,
  },
  session_package_versions: {
    kind: "tool",
    answers: "which version of a public package a session installed",
    id: "version",
    turn: [],
    words: "names",
    seenBy: "workspace.manage, and session.read of each session",
    onSessionPurge: "purge",
    deletable: true,
    exported: false,
  },
  authz_decisions: {
    kind: "audit",
    answers: "who asked to do what, and whether it was allowed",
    id: "id",
    turn: ["sequence"],
    words: "reason",
    seenBy: "audit_log.read",
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  authz_decision_repeats: {
    kind: "audit",
    answers: "how often one allowed read came again within an hour",
    id: "decision_id",
    turn: [],
    words: "none",
    seenBy: "audit_log.read",
    onSessionPurge: "no session",
    deletable: false,
    exported: false,
  },
  receipts: {
    kind: "audit",
    answers: "what became of a command",
    id: "id",
    // In `target_ref`, by the turn's number.
    turn: [],
    words: "reason",
    seenBy: "audit_log.read; one's own receipt, its owner",
    onSessionPurge: "no session",
    deletable: false,
    exported: true,
  },
  tool_call_audits: {
    kind: "audit",
    answers: "who allowed a tool call, and why it ran or did not",
    id: "id",
    turn: ["sequence"],
    words: "none",
    seenBy: "no screen: the export and the metrics",
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  egress_accesses: {
    kind: "audit",
    answers: "which outside hosts a session reached",
    id: "id",
    turn: ["row"],
    words: "none",
    seenBy: "egress_access.read",
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  egress_denials: {
    kind: "audit",
    answers: "which outside hosts a session was refused",
    id: "id",
    turn: ["row"],
    words: "none",
    seenBy: "egress_denial.read",
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  egress_requests: {
    kind: "audit",
    answers:
      "which requests went out with a registered connection's key, or to GitHub's API",
    id: "id",
    turn: ["row"],
    words: "none",
    seenBy: "egress_access.read, and session.read of each session",
    onSessionPurge: "keep",
    deletable: false,
    exported: false,
  },
  launch_plans: {
    kind: "audit",
    answers: "how a session's worker was decided to run",
    id: "id",
    turn: [],
    words: "none",
    seenBy: "launch_record.read",
    // The launch it names by id alone goes with the purge; the plan stays.
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  inbound_events: {
    kind: "audit",
    answers: "what from outside set an agent moving",
    id: "id",
    turn: ["sequence", "conversation"],
    words: "names",
    seenBy: "no screen: the export",
    onSessionPurge: "keep",
    deletable: false,
    exported: true,
  },
  slack_uninstall_purges: {
    kind: "audit",
    answers: "what was deleted when a Slack app was removed",
    id: "id",
    turn: [],
    words: "none",
    seenBy: "no screen",
    onSessionPurge: "no session",
    deletable: false,
    exported: false,
  },
} as const satisfies Record<string, RecordRule>;

type Records = typeof RECORDS;
type NamesASession = {
  [Table in keyof Records]: Records[Table]["onSessionPurge"] extends "no session"
    ? never
    : Table;
}[keyof Records];

/** What the purge of a session does with each record that names one. */
export const RECORDS_ON_PURGE = Object.fromEntries(
  Object.entries(RECORDS)
    .filter(([, { onSessionPurge }]) => onSessionPurge !== "no session")
    .map(([table, { onSessionPurge }]) => [table, onSessionPurge]),
) as { [Table in NamesASession]: Records[Table]["onSessionPurge"] };
