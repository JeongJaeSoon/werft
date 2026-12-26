-- migrate:no-transaction
-- What a session pushed to GitHub, on record before it is sent; the commit a
-- wait for checks is for; and whether a pushed name was a tag.
--
-- The new columns are nullable, so no row is rewritten. The target CHECK only
-- widens: it is dropped and added again NOT VALID in one statement, so no
-- write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. Every statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "session_pushes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_sequence" integer,
	"request_id" text NOT NULL,
	"actor" jsonb NOT NULL,
	"repository_id" text NOT NULL,
	"ref" text NOT NULL,
	"previous_commit" text,
	"commit" text,
	"state" text DEFAULT 'sent' NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "session_pushes_state_check" CHECK ("session_pushes"."state" IN ('sent','pushed','refused') AND ("session_pushes"."state" = 'sent') = ("session_pushes"."ended_at" IS NULL))
);--> statement-breakpoint
ALTER TABLE "session_pushes" DROP CONSTRAINT IF EXISTS "session_pushes_session_id_sessions_id_fk", ADD CONSTRAINT "session_pushes_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_pushes_session_idx" ON "session_pushes" USING btree ("session_id","sent_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "session_pushes_ref_idx" ON "session_pushes" USING btree ("session_id","repository_id","ref");--> statement-breakpoint
ALTER TABLE "agent_pushed_branches" ADD COLUMN IF NOT EXISTS "tagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "commit_sha" text;--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_commit_check", ADD CONSTRAINT "agent_waits_commit_check" CHECK ("agent_waits"."commit_sha" IS NULL OR ("agent_waits"."target_kind" = 'pr_checks' AND "agent_waits"."commit_sha" ~ '^[0-9a-f]{40}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_commit_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_target_check", ADD CONSTRAINT "agent_waits_target_check" CHECK (CASE
        WHEN "agent_waits"."target_kind" IN ('pr_checks', 'pr_review', 'pr_merged')
          THEN "agent_waits"."repository_id" IS NOT NULL AND char_length("agent_waits"."repository_id") BETWEEN 1 AND 256
            AND coalesce("agent_waits"."pull_request_number" > 0 OR ("agent_waits"."pull_request_number" = 0 AND "agent_waits"."commit_sha" IS NOT NULL), "agent_waits"."push_intent_id" IS NOT NULL)
            AND "agent_waits"."slack_thread_key" IS NULL
        WHEN "agent_waits"."target_kind" = 'slack_reply'
          THEN "agent_waits"."slack_thread_key" IS NOT NULL AND char_length("agent_waits"."slack_thread_key") BETWEEN 1 AND 256
            AND "agent_waits"."repository_id" IS NULL AND "agent_waits"."pull_request_number" IS NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_target_check";--> statement-breakpoint
RESET lock_timeout;
