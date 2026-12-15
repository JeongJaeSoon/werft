-- migrate:no-transaction
-- The scheduler's passes summed in one row the metrics role reads. A new
-- table nothing else touches; the statement may run again. An older
-- scheduler writes no row, and the metrics role then leaves the scheduler
-- series out.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scheduler_pass_totals" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"completed" bigint NOT NULL,
	"more" bigint NOT NULL,
	"duration_seconds" double precision NOT NULL,
	"duration_le" bigint[] NOT NULL,
	"launches" bigint NOT NULL,
	"reconciled" bigint NOT NULL,
	"idle_stops" bigint NOT NULL,
	"workspaces_scanned" bigint NOT NULL,
	"reconcile_seconds" double precision NOT NULL,
	"make_room_seconds" double precision NOT NULL,
	"fill_seconds" double precision NOT NULL,
	"workspaces_seconds" double precision NOT NULL,
	"last_pass_end_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scheduler_pass_totals_single_row_check" CHECK ("scheduler_pass_totals"."id")
);--> statement-breakpoint
RESET lock_timeout;
