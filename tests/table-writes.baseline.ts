/**
 * Writes M6 (tests/module-map.test.ts) finds outside a table's owner folder,
 * as "<file> -> <table>" with how many there are. They are today's, written
 * down as they are, and only shrink: a PR that moves one into the owner folder
 * lowers its entry, and .github/scripts/baseline-ratchet.ts fails a PR whose
 * lists grow. A new write goes through a function the owner folder's index.ts
 * exports.
 */
export const tableWritesBaseline = {
  /**
   * These stay. The scheduler and sessions are one module (Kiel), and a claim,
   * a reservation and a launch each change the session, its execution and its
   * launch in one short transaction, the busiest one there is. Splitting it
   * over the folder boundary risks more than the boundary gives.
   */
  schedulerToSessions: {
    "packages/db/src/scheduler/launch-quarantine.ts -> executions": 1,
    "packages/db/src/scheduler/launch-quarantine.ts -> queue_messages": 1,
    "packages/db/src/scheduler/launch-quarantine.ts -> receipts": 1,
    "packages/db/src/scheduler/launch-quarantine.ts -> sessions": 2,
    "packages/db/src/scheduler/launch-quarantine.ts -> turns": 1,
    "packages/db/src/scheduler/launch-quarantine.ts -> unassigned_sessions": 2,
    "packages/db/src/scheduler/launch-quarantine.ts -> worker_launches": 1,
    "packages/db/src/scheduler/scheduler-store.ts -> attempts": 1,
    "packages/db/src/scheduler/scheduler-store.ts -> executions": 3,
    "packages/db/src/scheduler/scheduler-store.ts -> sessions": 4,
    "packages/db/src/scheduler/scheduler-store.ts -> worker_launches": 11,
  },

  /** To be moved, each into its table's owner folder. */
  elsewhere: {
    // An agent's row and what hangs on it are saved in one transaction, each
    // part written by the folder whose setting changed.
    "packages/db/src/access-control/agent-admins.ts -> agents": 1,
    "packages/db/src/access-control/agent-identities.ts -> surface_bindings": 1,
    "packages/db/src/access-control/agent-ownership.ts -> agents": 1,
    "packages/db/src/access-control/member-teams.ts -> agent_usage_targets": 1,
    "packages/db/src/agents/agents.ts -> agent_admins": 1,
    "packages/db/src/agents/agents.ts -> agent_usage": 1,
    "packages/db/src/agents/agents.ts -> api_keys": 1,
    "packages/db/src/agents/agents.ts -> extension_attachments": 1,
    "packages/db/src/agents/agents.ts -> surface_bindings": 1,
    "packages/db/src/github/agent-github.ts -> agents": 1,
    "packages/db/src/surface/agent-proactive.ts -> agents": 1,
    "packages/db/src/surface/conversation-rollout.ts -> agents": 2,
    "packages/db/src/surface/repository-docker-notices.ts -> repository_docker_notices": 2,
    "packages/db/src/surface/slack-apps.ts -> agents": 2,
    "packages/db/src/usage/agent-usage.ts -> agent_usage": 2,

    // A session's work reaching another folder's record of it, or the other
    // way round, in the transaction that settles the work.
    "packages/db/src/action/pull-requests.ts -> session_outcomes": 3,
    "packages/db/src/action/push-follow-ups.ts -> turns": 1,
    "packages/db/src/checkpoints/checkpoint-store.ts -> sessions": 1,
    "packages/db/src/sessions/context-restart.ts -> checkpoints": 1,
    "packages/db/src/sessions/control-unit-of-work.ts -> push_intents": 1,
    "packages/db/src/sessions/launch-record-writes.ts -> launch_plans": 1,
    "packages/db/src/sessions/parked-group.ts -> push_intents": 1,
    "packages/db/src/sessions/private-channel-scope.ts -> session_shares": 2,
    "packages/db/src/sessions/restore-failures.ts -> checkpoints": 1,
    "packages/db/src/sessions/session-forks.ts -> checkpoints": 1,
    "packages/db/src/sessions/worker-unit-of-work.ts -> checkpoints": 1,
    "packages/db/src/waits/wait-wakes.ts -> turns": 1,

    // The settings screens: one document or switch over several folders.
    "packages/db/src/github/github-settings.ts -> session_outcomes": 1,
    "packages/db/src/limits/budget-month.ts -> installation_config": 1,
    "packages/db/src/sessions/achievement-rules.ts -> workspaces": 1,
    "packages/db/src/sessions/installation-settings.ts -> push_requests": 1,
    "packages/db/src/sessions/settings-document.ts -> catalog_repositories": 3,
    "packages/db/src/sessions/settings-document.ts -> repository_configs": 1,
    "packages/db/src/surface/slack-apps.ts -> receipts": 1,

    // Slack and the conversation it carries: a post or a purge writes both.
    "packages/db/src/conversations/conversation-inputs.ts -> slack_outbox": 1,
    "packages/db/src/conversations/turn-sources.ts -> slack_outbox": 1,
    "packages/db/src/surface/channel-introduction-turns.ts -> conversation_topics": 1,
    "packages/db/src/surface/channel-introduction-turns.ts -> conversation_turns": 1,
    "packages/db/src/surface/look-around-posts.ts -> task_proposals": 1,
    "packages/db/src/surface/slack-thread-conversation.ts -> conversation_topics": 1,
    "packages/db/src/surface/slack-uninstall-purge.ts -> conversation_engagements": 1,
    "packages/db/src/surface/slack-uninstall-purge.ts -> conversation_turn_queue": 1,
    "packages/db/src/surface/slack-uninstall-purge.ts -> storage_usage": 1,
    "packages/db/src/surface/slack-uninstall-purge.ts -> turns": 1,

    // Files at the root of packages/db/src, which own no table.
    "packages/db/src/control-shared.ts -> receipts": 1,
    "packages/db/src/deletion-records.ts -> applied_deletion_records": 1,
    "packages/db/src/deletion-records.ts -> pending_deletion_records": 2,
  },

  /**
   * Writes whose table M6 cannot read, per file. Each was read by hand: the
   * table is built or chosen at run time, always one the folder owns except
   * in cleanup-purge.ts.
   */
  unread: {
    // runtimeTurnsOf(): conversation_turns.
    "packages/db/src/conversations/conversation-turns.ts": 1,
    // Every table PURGED_BY lists, whoever owns it: a purge clears a session
    // out of all of them in one transaction.
    "packages/db/src/sessions/cleanup-purge.ts": 1,
    // postsOf(): slack_outbox.
    "packages/db/src/surface/conversation-records.ts": 1,
    // deleted_sources or edited_sources, by the kind of mark.
    "packages/db/src/surface/slack-source-marks.ts": 2,
  },
};
