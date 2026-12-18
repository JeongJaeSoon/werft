-- migrate:no-transaction
-- Worker startups summed by start kind, at most six rows the metrics role
-- reads. A new table nothing else touches; the statement may run again. A
-- gateway older than it records nothing, and the metrics role then leaves
-- the startup series out.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "worker_startup_totals" (
	"start_kind" text PRIMARY KEY NOT NULL,
	"startups" bigint NOT NULL,
	"launch_count" bigint NOT NULL,
	"launch_seconds" double precision NOT NULL,
	"launch_le" bigint[] NOT NULL,
	"workspace_seconds" double precision NOT NULL,
	"workspace_le" bigint[] NOT NULL,
	"engine_seconds" double precision NOT NULL,
	"engine_le" bigint[] NOT NULL,
	CONSTRAINT "worker_startup_totals_start_kind_check" CHECK ("worker_startup_totals"."start_kind" IN ('restore', 'clone', 'reuse', 'recreate', 'init', 'keep'))
);--> statement-breakpoint
RESET lock_timeout;
