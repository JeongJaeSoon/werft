-- migrate:no-transaction
-- The `propose_task` decision of an agent's own turn, what became of it
-- (`task_effect`), and the `task_proposal` outbox kind its post goes out as.
-- Four CHECKs only widen, so no row a release wrote fails them: a turn may end
-- on `propose_task`, keep its draft and one of the proposal's effects, and an
-- outbox row of the new kind names its turn and goes in a thread, as a
-- conversation's answer does. Each is dropped and added again NOT VALID in one
-- statement, so no write lands between, then validated in a statement of its
-- own, so no scan holds a write lock. The tables' writers would queue behind
-- each ALTER while it waits on another session's lock, so the wait ends, and
-- the migration is run again: every statement may run again. An older image
-- writes neither the decision nor the kind, and its sender does not know the
-- kind: go back to one only with no `task_proposal` row left unsent.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_decision_check", ADD CONSTRAINT "conversation_turns_decision_check" CHECK ("conversation_turns"."decision" IN ('reply','route_to_task','spawn_task','no_reply','propose_task')) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_decision_check";--> statement-breakpoint
ALTER TABLE "conversation_turns" DROP CONSTRAINT IF EXISTS "conversation_turns_task_check", ADD CONSTRAINT "conversation_turns_task_check" CHECK (("conversation_turns"."task_draft" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task') AND ("conversation_turns"."routed_session_id" IS NULL OR "conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task') AND ("conversation_turns"."task_effect" IS NULL OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'spawn_task' AND "conversation_turns"."task_effect" IN ('opened','refused','failed','voided')) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'route_to_task' AND "conversation_turns"."task_effect" IN ('routed','refused','failed','voided') AND ("conversation_turns"."task_effect" <> 'routed' OR "conversation_turns"."routed_session_id" IS NOT NULL)) OR ("conversation_turns"."decision" IS NOT DISTINCT FROM 'propose_task' AND "conversation_turns"."task_effect" IN ('proposed','open_proposal','open_work','expired_without_new_signal','rollout_not_on','no_thread')))) NOT VALID;--> statement-breakpoint
ALTER TABLE "conversation_turns" VALIDATE CONSTRAINT "conversation_turns_task_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_kind_check", ADD CONSTRAINT "slack_outbox_kind_check" CHECK ("slack_outbox"."kind" IN ('instruction', 'reply', 'notice', 'failure_notice', 'input_notice', 'welcome', 'action_notice', 'model_notice', 'input_mirror', 'channel_notice', 'progress', 'reaction', 'conversation_reply', 'emergency_stop_notice', 'approval_dm', 'task_proposal')) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "slack_outbox" DROP CONSTRAINT IF EXISTS "slack_outbox_conversation_reply_check", ADD CONSTRAINT "slack_outbox_conversation_reply_check" CHECK (("slack_outbox"."kind" IN ('conversation_reply', 'task_proposal')) = ("slack_outbox"."conversation_turn_id" IS NOT NULL) AND ("slack_outbox"."kind" NOT IN ('conversation_reply', 'task_proposal') OR ("slack_outbox"."session_id" IS NULL AND "slack_outbox"."session_link_id" IS NULL AND "slack_outbox"."thread_ts" <> ''))) NOT VALID;--> statement-breakpoint
ALTER TABLE "slack_outbox" VALIDATE CONSTRAINT "slack_outbox_conversation_reply_check";--> statement-breakpoint
RESET lock_timeout;
