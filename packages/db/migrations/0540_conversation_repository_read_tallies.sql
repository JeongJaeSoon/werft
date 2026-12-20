-- migrate:no-transaction
-- Agents' own turns' repository reads counted by tool and outcome, which the
-- metrics role reads. A new table nothing else touches; the statement may run
-- again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "conversation_repository_read_tallies" (
	"tool" text NOT NULL,
	"outcome" text NOT NULL,
	"count" bigint NOT NULL,
	CONSTRAINT "conversation_repository_read_tallies_pk" PRIMARY KEY("tool","outcome"),
	CONSTRAINT "conversation_repository_read_tallies_tool_check" CHECK ("conversation_repository_read_tallies"."tool" IN ('list_repositories','read_repository_tree','read_repository_file','read_pull_request','read_ci_status','read_ci_log')),
	CONSTRAINT "conversation_repository_read_tallies_outcome_check" CHECK ("conversation_repository_read_tallies"."outcome" IN ('read','tool_not_allowed','channel_not_bound','external_shared_channel','audience_unconfirmed','private_repository','blocked_path','repository_not_allowed','github_disabled','ci_read_disabled','not_found','unavailable')),
	CONSTRAINT "conversation_repository_read_tallies_count_check" CHECK ("conversation_repository_read_tallies"."count" > 0)
);--> statement-breakpoint
RESET lock_timeout;
