-- migrate:no-transaction
-- Which session a pull request is the work of, and the events a GitHub App
-- subscribes to. The CHECK allows more than before, so rows there pass and an
-- older image's writes do too: it is added NOT VALID, dropped first in the
-- same statement so no write lands between, then validated in a statement of
-- its own. The ALTERs would queue writers behind them while they wait on
-- another session's lock, so that wait ends. Every statement may run again
-- after a failure part way.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "github_work" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"github_repository_id" bigint NOT NULL,
	"repository_id" text NOT NULL,
	"pull_request_number" integer NOT NULL,
	"role" text DEFAULT 'holder' NOT NULL,
	"started_by" text NOT NULL,
	"turn_sequence" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"arm_at" timestamp with time zone,
	"replies_off_at" timestamp with time zone,
	"reading_since" timestamp with time zone,
	"read_at" timestamp with time zone,
	"signalled_at" timestamp with time zone,
	"fixes_failed" integer DEFAULT 0 NOT NULL,
	"failed_checks" bigint,
	"failed_at" timestamp with time zone,
	"ci_stopped_at" timestamp with time zone,
	"ci_tell_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "github_work_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "github_work_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "github_work_role_check" CHECK ("github_work"."role" IN ('holder', 'guest')),
	CONSTRAINT "github_work_started_by_check" CHECK ("github_work"."started_by" IN ('opened', 'mention', 'taken_over')),
	CONSTRAINT "github_work_end_check" CHECK (("github_work"."ended_at" IS NULL) = ("github_work"."end_reason" IS NULL)
        AND ("github_work"."end_reason" IS NULL OR "github_work"."end_reason" IN ('merged', 'closed', 'session_ended', 'taken_over'))),
	CONSTRAINT "github_work_numbers_check" CHECK ("github_work"."github_repository_id" > 0 AND "github_work"."pull_request_number" > 0 AND "github_work"."fixes_failed" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "github_work_holder_uniq" ON "github_work" USING btree ("github_repository_id","pull_request_number") WHERE "github_work"."ended_at" IS NULL AND "github_work"."role" = 'holder';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "github_work_agent_uniq" ON "github_work" USING btree ("github_repository_id","pull_request_number","agent_id") WHERE "github_work"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_work_session_idx" ON "github_work" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_work_arm_idx" ON "github_work" USING btree ("arm_at") WHERE "github_work"."arm_at" IS NOT NULL AND "github_work"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "github_work_tell_idx" ON "github_work" USING btree ("ci_tell_at") WHERE "github_work"."ci_tell_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "github_apps" ADD COLUMN IF NOT EXISTS "events" jsonb;--> statement-breakpoint
ALTER TABLE "inbound_events" DROP CONSTRAINT IF EXISTS "inbound_events_reason_check", ADD CONSTRAINT "inbound_events_reason_check" CHECK (CASE "inbound_events"."state"
        WHEN 'dropped' THEN "inbound_events"."reason" IS NOT NULL AND "inbound_events"."reason" IN ('not_repository_writer','not_a_person','already_a_turn','target_ended','expired','superseded','asker_gone','needs_person','nothing_to_do','not_own_commit','fix_limit')
        WHEN 'failed' THEN "inbound_events"."reason" IS NOT NULL AND char_length("inbound_events"."reason") BETWEEN 1 AND 64
        ELSE "inbound_events"."reason" IS NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "inbound_events" VALIDATE CONSTRAINT "inbound_events_reason_check";--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
-- The pull requests sessions follow the reviews of already, and those a person
-- turned that off for, which stays off. Where the catalog has no number of
-- GitHub's for the repository, the next read of the pull request fills it in.
INSERT INTO "github_work" ("id", "workspace_id", "agent_id", "session_id", "github_repository_id", "repository_id", "pull_request_number", "started_by", "turn_sequence", "replies_off_at")
SELECT DISTINCT ON (r."github_repository_id", w."pull_request_number")
	gen_random_uuid(), w."workspace_id", w."agent_id", w."session_id", r."github_repository_id", w."repository_id", w."pull_request_number", 'opened', w."armed_turn_sequence", w."ended_at"
FROM "agent_waits" w
JOIN "catalog_repositories" r ON r."id" = w."repository_id"
JOIN "sessions" s ON s."id" = w."session_id"
WHERE w."follows_reviews" AND w."pull_request_number" > 0 AND r."github_repository_id" > 0
	AND (w."state" <> 'ended' OR w."end_reason" = 'cancelled_by_person')
	AND s."admission_state" NOT IN ('closing', 'closed')
ORDER BY r."github_repository_id", w."pull_request_number", (w."state" = 'ended'), w."created_at" DESC
ON CONFLICT DO NOTHING;
