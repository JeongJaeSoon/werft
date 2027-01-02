import type { CheckpointManifest } from "@werft-ai/runtime-core";
import type { sessions, turns } from "../schema.ts";
import type { SESSION_TABLES_ON_PURGE } from "./cleanup-tables.ts";

/**
 * What a session has, and what becomes of each when it goes on some other way
 * than its next message. docs/architecture/session-state.md has the same table
 * in words, held to this one by a test.
 *
 * - `restart`: the same session, its agent told to forget. `same` stays,
 *   `fresh` is emptied.
 * - `carry`: a new session of whoever carries on what they could read.
 * - `fork`: a new session from the files and the context of a finished turn.
 * - `handoff`: another agent's session, begun by what it was asked.
 *
 * For a new session `copy` is what the source had then, held apart from it;
 * `fresh` is what a session begun by that way starts with; and `follow` is
 * read from the place it was handed over in, each time.
 */
type SessionItem = {
  kind: "session";
  restart: "same" | "fresh";
  fork: "copy" | "fresh";
  handoff: "copy" | "fresh" | "follow";
} & (
  | // Whoever carries a session on may be another person than its starter, so
  // only what everyone who reads the session is shown goes with them.
  { carry: "copy"; seen: "read" }
  | { carry: "fresh"; seen: "read" | "narrower" }
);

/**
 * `borrowed` is its agent's, its workspace's or a person's: a session stamps
 * a copy and stamps it anew at a turn boundary, and a new session its own.
 * `run` goes with the worker, in the same session too. `record` stays where it
 * happened. `row` is what running one session takes.
 */
type Item = SessionItem | { kind: "borrowed" | "run" | "record" | "row" };

const FRESH_IN_ANOTHER = {
  carry: "fresh",
  fork: "fresh",
  handoff: "fresh",
} as const;

export const SESSION_STATE = {
  conversation: {
    kind: "session",
    restart: "same",
    carry: "copy",
    fork: "fresh",
    handoff: "fresh",
    seen: "read",
  },
  context: {
    kind: "session",
    restart: "fresh",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "narrower",
  },
  sources: {
    kind: "session",
    restart: "same",
    carry: "copy",
    fork: "copy",
    handoff: "copy",
    seen: "read",
  },
  workspace: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "narrower",
  },
  outputs: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "read",
  },
  repositories: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "read",
  },
  chosen_model: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "read",
  },
  // Goes with `context`, which holds what the folders said.
  folders_read: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "fresh",
    seen: "narrower",
  },
  requester: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "fresh",
    handoff: "copy",
    seen: "read",
  },
  share: {
    kind: "session",
    restart: "same",
    carry: "fresh",
    fork: "copy",
    handoff: "follow",
    seen: "read",
  },
  title: {
    kind: "session",
    restart: "same",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  places: {
    kind: "session",
    restart: "same",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  task: {
    kind: "session",
    restart: "same",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  waiting_input: {
    kind: "session",
    restart: "fresh",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  asks: {
    kind: "session",
    restart: "fresh",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  waits: {
    kind: "session",
    restart: "fresh",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  handed_work: {
    kind: "session",
    restart: "fresh",
    ...FRESH_IN_ANOTHER,
    seen: "read",
  },
  // The agent's settings, instructions, MCP servers, skills and GitHub policy,
  // with what the installation adds to them.
  agent_settings: { kind: "borrowed" },
  agent_memory: { kind: "borrowed" },
  caller_limit: { kind: "borrowed" },
  worker: { kind: "run" },
  usage: { kind: "record" },
  audit: { kind: "record" },
  // What it achieved, and the calls and exchanges it was made of.
  history: { kind: "record" },
  lifecycle: { kind: "row" },
  // Which session or agent began it, and how.
  origin: { kind: "row" },
} as const satisfies Record<string, Item>;

type ItemName = keyof typeof SESSION_STATE;
/** Of several, no way takes a value as it is unless they all answer alike. */
type Items = ItemName | readonly [ItemName, ...ItemName[]];

type SessionColumn = keyof typeof sessions.$inferSelect;
type ManifestPart = keyof CheckpointManifest;

export const SESSION_COLUMN_ITEM = {
  id: "lifecycle",
  claudeSessionId: "lifecycle",
  ownerId: "lifecycle",
  title: "title",
  titleSource: "title",
  titleRenamedAt: "title",
  repositoryMode: "repositories",
  repoUrl: "repositories",
  branch: "repositories",
  status: "lifecycle",
  admissionState: "lifecycle",
  revision: "lifecycle",
  leaseEpoch: "lifecycle",
  executionGeneration: "lifecycle",
  authRevision: "lifecycle",
  executionId: "worker",
  model: ["chosen_model", "agent_settings"],
  unmetered: "agent_settings",
  repositoryId: "repositories",
  attachedRepositoryIds: "repositories",
  // The number is the session's own: a fork's first checkpoint is a copy.
  checkpointRevision: ["context", "workspace", "outputs", "lifecycle"],
  checkpointCommittedAt: ["context", "workspace", "outputs", "lifecycle"],
  firstWorkerImage: "lifecycle",
  runtimeEngine: ["context", "agent_settings"],
  runtimeSdkVersion: ["context", "agent_settings"],
  runtimeCliVersion: ["context", "agent_settings"],
  runtimeProfileSha256: ["context", "agent_settings"],
  checkpointPendingReason: "lifecycle",
  checkpointPendingCause: "lifecycle",
  checkpointPendingAttemptId: "lifecycle",
  checkpointFallbackRevision: "lifecycle",
  checkpointRestoreAttemptId: "lifecycle",
  contextResetTurnSequence: "lifecycle",
  contextResetCheckpointRevision: "lifecycle",
  unsavedTurnSequence: "lifecycle",
  unsavedToldAt: "lifecycle",
  contextRestartRequestedAt: "lifecycle",
  workspaceRestoreRevision: "lifecycle",
  lastTranscriptPersistedAt: "lifecycle",
  workspaceReclaimId: "lifecycle",
  workspaceReclaimWorkspaceId: "lifecycle",
  workspaceReclaimClaimedAt: "lifecycle",
  workspaceReclaimedAt: "lifecycle",
  workspaceStamp: "lifecycle",
  workspaceAwayAttemptId: "lifecycle",
  workspaceRetainedUntil: "lifecycle",
  dormantSince: "lifecycle",
  checkpointCollectionSettledAt: "lifecycle",
  forkedFromSessionId: "origin",
  forkedFromRevision: "origin",
  handedByAgentId: "origin",
  handedFromSessionId: "origin",
  handedShareScope: ["share", "origin"],
  podId: "worker",
  pinned: "lifecycle",
  lastTurnAt: "lifecycle",
  createdAt: "lifecycle",
  updatedAt: "lifecycle",
  workspaceId: "lifecycle",
  createdByUserId: "requester",
  createdByApiKeyId: "requester",
  channel: "places",
  parentConversationId: ["places", "share"],
  takeoverRequiredAt: "lifecycle",
  agentReleaseId: "agent_settings",
  preview: "lifecycle",
  closedToGuests: "sources",
  toldChannelIds: "sources",
  foundBySearch: "sources",
  staysPrivate: "sources",
  runtimeSpec: "agent_settings",
  specSource: "agent_settings",
  specSourceDigest: "agent_settings",
  specDigest: "agent_settings",
  platformPrompt: "agent_settings",
  costUsd: "usage",
  providerTokens: "usage",
  tokenPauseBase: "lifecycle",
  inputAnnounced: "lifecycle",
  executionRevokedAt: "lifecycle",
  executionRevokedReason: "lifecycle",
  executionRevokedBy: "lifecycle",
  adminStop: "lifecycle",
  sourceDeletedAt: "lifecycle",
  restoreAttemptId: "lifecycle",
  restoreFailureCount: "lifecycle",
  restoreRetryAt: "lifecycle",
  restoreFailureReason: "lifecycle",
  restoreSuccessCount: "lifecycle",
  workerWaitSince: "lifecycle",
  partition: "agent_settings",
  pauseReason: "lifecycle",
  pausedAt: "lifecycle",
  restedAt: "lifecycle",
  permissionWaitOverride: "agent_settings",
  githubPolicySource: "agent_settings",
  usageBasis: "requester",
  usageTeamId: "requester",
  requesterKind: "requester",
  requesterId: "requester",
  callerLimit: "caller_limit",
  callerLimitDigest: "caller_limit",
  githubPolicyStart: "agent_settings",
  mcpStart: "agent_settings",
  workspaceMcpStart: "agent_settings",
  engineSettingsStart: "agent_settings",
  extensions: "agent_settings",
  // The configs its checkpoints were made under: a fork keeps the source's,
  // written anew (`earlierConfigs`), to restore the copied one with.
  legacyRuntimeConfigs: ["context", "agent_settings"],
  releaseUnappliedId: "lifecycle",
  releaseUnappliedReason: "lifecycle",
  personalSubjects: "folders_read",
  taskRequest: "task",
  taskInterpretation: "task",
  taskClosing: "task",
  taskClosedReason: "task",
  taskClosedAt: "task",
  closedUnfinished: "task",
} as const satisfies Record<SessionColumn, Items>;

/** No way copies a turn: a new session's are its own. */
export const TURN_COLUMN_ITEM = {
  id: "lifecycle",
  sessionId: "lifecycle",
  sequence: "lifecycle",
  message: ["conversation", "waiting_input"],
  status: ["waiting_input", "history"],
  startedAt: "history",
  ownMessageLength: "history",
  endedAt: "history",
  resultJson: ["usage", "history"],
  attemptId: "worker",
  deliveryStartedAt: "history",
  terminalReason: "history",
  errorCode: "history",
  outcomeUnknown: "history",
  createdAt: "history",
  actorId: "requester",
  channel: "places",
  slackMessage: "sources",
  traceContext: "history",
  usageBasis: "requester",
  usageTeamId: "requester",
  requesterKind: "requester",
  requesterId: "requester",
  requesterAuth: "requester",
  callerUnknown: "requester",
  callerChannel: "caller_limit",
  callerLimitDigest: "caller_limit",
  sources: "sources",
  textAuthors: "sources",
  memoryAccess: "folders_read",
  memoryFolderIds: "folders_read",
  memoryWriteFolderId: "folders_read",
  agentsMdDigest: "agent_settings",
  talkBefore: "conversation",
  editedMessage: "conversation",
  prependedTurn: "context",
  prependSkipReason: "context",
  quotedAfter: "context",
  quotedThrough: "context",
  askedSequence: "conversation",
  takenAlongBy: "waiting_input",
  firstReplyAt: "history",
  queueOwner: "lifecycle",
  queueSource: "lifecycle",
  queueSince: "lifecycle",
  boundaryStopRequestedAt: "lifecycle",
  boundaryStopReason: "lifecycle",
  boundaryStopDeclinedAt: "lifecycle",
  sentByPerson: "requester",
  fromPersonMessage: "requester",
  forwardAllowedAt: "audit",
  signInAgain: "asks",
  documentAsks: "asks",
  timeZone: "requester",
} as const satisfies Record<keyof typeof turns.$inferSelect, Items>;

export const CHECKPOINT_PART_ITEM = {
  attribution: "workspace",
  captureKind: "lifecycle",
  createdAt: "lifecycle",
  cwd: "workspace",
  engine: "context",
  outputs: "outputs",
  resume: "context",
  revision: "lifecycle",
  runtime: "context",
  sessionId: "lifecycle",
  transcripts: "context",
  version: "lifecycle",
  // The requests a parked turn waits on.
  workerState: "asks",
  workspace: ["workspace", "repositories"],
} as const satisfies Record<ManifestPart, Items>;

/**
 * The tables that name a session. Two name one in a text among other things,
 * so the purge's list has them not.
 */
export const SESSION_TABLE_ITEM = {
  achievement_judgments: "history",
  agent_handoffs: "handed_work",
  agent_waits: "waits",
  agent_work_reads: "sources",
  approval_checkpoint_voids: "asks",
  approval_checkpoints: "asks",
  approval_spends: "asks",
  attempts: ["worker", "folders_read"],
  authz_decisions: "audit",
  checkpoint_bundle_verdicts: "workspace",
  checkpoint_file_changes: "workspace",
  checkpoint_output_expiries: "outputs",
  checkpoint_output_objects: "outputs",
  checkpoint_outputs: "outputs",
  checkpoint_restore_check: "lifecycle",
  checkpoints: ["context", "workspace", "outputs"],
  code_channels: "places",
  control_intents: "lifecycle",
  conversation_engagements: "places",
  conversation_follow_ups: "waits",
  conversation_hide_requests: "audit",
  conversation_inputs: ["conversation", "sources"],
  conversation_judgments: "history",
  conversation_topics: "places",
  conversation_turn_sessions: "places",
  conversation_turns: "history",
  egress_accesses: "audit",
  egress_denials: "audit",
  egress_requests: "audit",
  events: ["conversation", "context"],
  executions: "worker",
  github_mentions: "places",
  github_work: ["places", "waits"],
  github_workflow_dispatches: "places",
  handoff_lines: "handed_work",
  hidden_conversations: "lifecycle",
  hidden_sessions: "lifecycle",
  idempotency_keys: "lifecycle",
  inbound_events: "audit",
  launch_plans: "audit",
  lost_checkpoint_notices: "lifecycle",
  mcp_account_asks: "asks",
  mcp_connection_waits: "waits",
  memory_documents: "agent_memory",
  memory_dropped_paths: "agent_memory",
  memory_harvest_answers: "agent_memory",
  memory_harvest_refusals: "agent_memory",
  memory_mounts: "folders_read",
  memory_revisions: "agent_memory",
  memory_unsaved_files: "agent_memory",
  // Shown with their message, and put in the workspace for its turn.
  message_files: ["conversation", "workspace"],
  model_call_day_places: "usage",
  model_calls: "usage",
  no_approver_notices: "asks",
  package_update_sessions: "origin",
  pending_requests: ["asks", "history"],
  permission_grants: "asks",
  person_routine_runs: "history",
  provider_exchanges: "usage",
  provider_usage: "usage",
  pull_requests: "places",
  push_follow_ups: "places",
  push_intents: "places",
  push_requests: "places",
  queue_messages: "waiting_input",
  receipts: "audit",
  repository_environments: "origin",
  retired_catalog_mcp_notices: "lifecycle",
  routine_cards: "asks",
  routine_runs: "history",
  session_achievements: "history",
  session_carried_turns: ["conversation", "sources", "origin"],
  session_cleanups: "lifecycle",
  session_commit_attributions: "places",
  session_continuations: "origin",
  session_ending_notices: "lifecycle",
  session_endings: "lifecycle",
  session_event_archives: ["conversation", "context"],
  session_file_origins: "outputs",
  session_forks: "origin",
  session_links: "places",
  session_model_usage: "usage",
  session_opened_files: "conversation",
  session_outcomes: "places",
  session_own_work: "places",
  session_package_notices: "history",
  session_package_versions: "history",
  session_posts: "conversation",
  session_pre_metering_cost: "usage",
  session_progress_notes: "conversation",
  session_pushes: "places",
  session_repository_attachments: "repositories",
  session_repository_commands: "repositories",
  session_repository_pins: "repositories",
  session_sent_files: "outputs",
  session_share_targets: "share",
  session_shares: "share",
  session_signal_windows: "lifecycle",
  session_stops: "lifecycle",
  session_title_requests: "title",
  session_unread_files: "conversation",
  slack_outbox: "places",
  task_proposals: "task",
  task_thread_mirrors: "places",
  thread_personal_sessions: "places",
  told_errors: "history",
  tool_call_audits: "audit",
  tool_calls: "history",
  tool_descriptions: "history",
  turn_continuations: "asks",
  turns: ["conversation", "waiting_input", "history"],
  unassigned_sessions: "lifecycle",
  web_addresses: "conversation",
  web_read_grants: "lifecycle",
  worker_credentials: "worker",
  worker_image_refusals: "audit",
  worker_launches: "worker",
} as const satisfies Record<
  keyof typeof SESSION_TABLES_ON_PURGE | "idempotency_keys" | "receipts",
  Items
>;

type Route = "restart" | "carry" | "fork" | "handoff";

/** What `route` does with what `items` name; null where they differ. */
export function answerOf(items: Items, route: Route): string | null {
  const answers = [items].flat().map((name) => {
    const item: Item = SESSION_STATE[name as ItemName];
    return item.kind === "session" ? item[route] : item.kind;
  });
  return new Set(answers).size === 1 ? (answers[0] as string) : null;
}

/** The names of `map` whose value a new session takes as the source has it. */
const taken = <Name extends string>(
  map: Record<Name, Items>,
  route: Exclude<Route, "restart">,
  answer: "copy" | "fresh",
) =>
  (Object.keys(map) as Name[]).filter(
    (name) => answerOf(map[name], route) === answer,
  );

/** The sessions columns a fork copies as they are. */
export const FORKED_COLUMNS = taken(SESSION_COLUMN_ITEM, "fork", "copy");

/** The sessions columns one that carries another on copies as they are. */
export const CARRIED_COLUMNS = taken(SESSION_COLUMN_ITEM, "carry", "copy");

/** The parts of a checkpoint a fork's copy of it leaves out. */
export const PARTS_NOT_FORKED = taken(CHECKPOINT_PART_ITEM, "fork", "fresh");

type AnsweredBy<Of extends Items> = Of extends readonly ItemName[]
  ? Of[number]
  : Of;
type KeptByRestart = {
  [Name in ItemName]: (typeof SESSION_STATE)[Name] extends { restart: "same" }
    ? Name
    : never;
}[ItemName];

/**
 * The sessions columns a restart may write: any but one that holds only what
 * stays.
 */
export type RestartColumn = {
  [Column in SessionColumn]: [
    AnsweredBy<(typeof SESSION_COLUMN_ITEM)[Column]>,
  ] extends [KeptByRestart]
    ? never
    : Column;
}[SessionColumn];
