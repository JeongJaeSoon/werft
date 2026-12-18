-- When GitHub refused one of a turn's repository reads for its rate limit,
-- so the turn asks GitHub nothing more. Rows made before it stay null and
-- read as not refused, as an older image's writes do. No default, so no row
-- is rewritten; writers of "conversation_turn_permits" would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again: every statement may run again.
-- The read tallies count the new tool too: their tool check is replaced in
-- one statement, over a table of at most a row per tool and outcome. An older
-- image writes only the tools it knew, which the wider check still takes.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_permits" ADD COLUMN IF NOT EXISTS "repository_reads_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_repository_read_tallies" DROP CONSTRAINT IF EXISTS "conversation_repository_read_tallies_tool_check", ADD CONSTRAINT "conversation_repository_read_tallies_tool_check" CHECK ("conversation_repository_read_tallies"."tool" IN ('list_repositories','read_repository_tree','read_repository_file','read_pull_request','read_pull_request_files','read_ci_status','read_ci_log'));--> statement-breakpoint
RESET lock_timeout;
