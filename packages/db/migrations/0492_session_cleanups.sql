-- Two new tables. The foreign key to "sessions" takes a short lock on it;
-- its writers would queue behind the
-- ALTER while it waits on another session's lock, so the wait ends, and the
-- migration is run again.
CREATE TABLE "session_cleanup_sweep" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"last_run_at" timestamp with time zone NOT NULL,
	"after_created_at" timestamp with time zone,
	"after_id" uuid,
	CONSTRAINT "session_cleanup_sweep_single_row_check" CHECK ("session_cleanup_sweep"."id")
);
--> statement-breakpoint
CREATE TABLE "session_cleanups" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"state" text NOT NULL,
	"notice_id" uuid NOT NULL,
	"period_days" integer NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone NOT NULL,
	"slack_notice" text NOT NULL,
	"notice_settled_at" timestamp with time zone,
	"delete_after" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"purge_after" timestamp with time zone,
	"purge_claimed_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"restored_at" timestamp with time zone,
	"restored_by_user_id" uuid,
	CONSTRAINT "session_cleanups_value_check" CHECK ("session_cleanups"."state" IN ('notified','deleted','purging','purged','restored')
        AND "session_cleanups"."slack_notice" IN ('pending','sent','no_thread','failed')
        AND "session_cleanups"."period_days" BETWEEN 30 AND 3650),
	CONSTRAINT "session_cleanups_state_check" CHECK (("session_cleanups"."state" NOT IN ('deleted', 'purging', 'purged')
          OR ("session_cleanups"."deleted_at" IS NOT NULL AND "session_cleanups"."purge_after" IS NOT NULL))
        AND ("session_cleanups"."state" <> 'purging' OR "session_cleanups"."purge_claimed_at" IS NOT NULL)
        AND ("session_cleanups"."state" <> 'purged' OR "session_cleanups"."purged_at" IS NOT NULL)
        AND ("session_cleanups"."state" <> 'restored' OR "session_cleanups"."restored_at" IS NOT NULL))
);
--> statement-breakpoint
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "session_cleanups" ADD CONSTRAINT "session_cleanups_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
CREATE INDEX "session_cleanups_delete_after_idx" ON "session_cleanups" USING btree ("delete_after") WHERE "session_cleanups"."state" = 'notified';--> statement-breakpoint
CREATE INDEX "session_cleanups_purge_after_idx" ON "session_cleanups" USING btree ("purge_after") WHERE "session_cleanups"."state" IN ('deleted', 'purging');--> statement-breakpoint
CREATE INDEX "session_cleanups_workspace_state_idx" ON "session_cleanups" USING btree ("workspace_id","state");