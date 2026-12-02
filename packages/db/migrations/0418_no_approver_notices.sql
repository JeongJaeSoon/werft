CREATE TABLE "no_approver_notices" (
	"session_id" uuid NOT NULL,
	"request_id" text NOT NULL,
	"noted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "no_approver_notices_session_id_request_id_pk" PRIMARY KEY("session_id","request_id")
);
--> statement-breakpoint
-- Holds a share row exclusive lock on sessions until the migration commits;
-- the new table is empty, so the check itself is instant.
ALTER TABLE "no_approver_notices" ADD CONSTRAINT "no_approver_notices_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;