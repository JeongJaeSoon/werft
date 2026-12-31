-- migrate:no-transaction
-- Nothing here stops a read or a write: indexes are built and dropped
-- concurrently, and SET (fillfactor) and ANALYZE take a lock that both pass.
-- Outside a transaction a failed build leaves an invalid index behind, so each
-- one is dropped first and every statement can run again. An index that
-- replaces another has a name of its own and is built before that one goes.
DROP INDEX CONCURRENTLY IF EXISTS "receipts_target_turn_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "receipts_target_turn_idx" ON "receipts" USING btree (("target_ref" ->> 'session_id'),("target_ref" ->> 'turn_id'));--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "attempts_open_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "attempts_open_idx" ON "attempts" USING btree ("id") WHERE "attempts"."state" NOT IN ('exited', 'lost');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "budget_reservations_unknown_at_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "budget_reservations_unknown_at_idx" ON "budget_reservations" USING btree ("account_id") WHERE "budget_reservations"."unknown_at" IS NOT NULL;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "sessions_status_unsettled_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "sessions_status_unsettled_idx" ON "sessions" USING btree ("id") WHERE "sessions"."admission_state" = 'active' AND "sessions"."status" IN ('stopped', 'queued');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "tool_descriptions_by_name_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "tool_descriptions_by_name_idx" ON "tool_descriptions" USING btree ("name");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "approval_spends_session_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "approval_spends_session_idx" ON "approval_spends" USING btree ("session_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "permission_grants_session_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "permission_grants_session_idx" ON "permission_grants" USING btree ("session_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "conversation_judgments_conversation_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "conversation_judgments_conversation_idx" ON "conversation_judgments" USING btree ("conversation_id");--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "judgment_batches_conversation_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "judgment_batches_conversation_idx" ON "judgment_batches" USING btree ("conversation_id");--> statement-breakpoint
-- Room on each page for a heartbeat's and a settlement's new row version. A
-- page already full gets it as its rows are updated and vacuumed.
ALTER TABLE "attempts" SET (fillfactor = 80);--> statement-breakpoint
ALTER TABLE "budget_reservations" SET (fillfactor = 80);--> statement-breakpoint
-- What the planner knows of an expression comes from its index, once analyzed.
ANALYZE "receipts";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "attempts_open_lease_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "budget_reservations_unknown_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "tool_descriptions_name_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "worker_credentials_live_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "skill_git_sources_push_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "skill_git_sources_due_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "tool_call_audits_session_at_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "tool_call_audits_workspace_at_idx";
