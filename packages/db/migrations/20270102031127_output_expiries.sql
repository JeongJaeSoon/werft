-- When an output of a session may be deleted. Nothing is filled in: an output
-- collected before has no row here, and one with no row is never deleted for
-- its age. The foreign key would queue writers behind it while it waits on
-- another session's lock, so that wait ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "checkpoint_output_expiries" (
	"session_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"path_sha256" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	CONSTRAINT "checkpoint_output_expiries_session_id_object_key_path_sha256_pk" PRIMARY KEY("session_id","object_key","path_sha256"),
	CONSTRAINT "checkpoint_output_expiries_purged_check" CHECK ("checkpoint_output_expiries"."purged_at" IS NULL OR "checkpoint_output_expiries"."deleted_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "checkpoint_output_expiries" ADD CONSTRAINT "checkpoint_output_expiries_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkpoint_output_expiries_due_idx" ON "checkpoint_output_expiries" USING btree ("expires_at","session_id") WHERE "checkpoint_output_expiries"."purged_at" IS NULL;--> statement-breakpoint
RESET lock_timeout;
