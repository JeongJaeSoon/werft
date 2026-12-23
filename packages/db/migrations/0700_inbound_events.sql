-- migrate:no-transaction
-- What came in from outside for an agent, and what became of it. A new table
-- that references no other, so adding it locks nothing in use.
-- `agent_waits` gains the turn that armed a session's wait, when the person
-- who asked last opened its stop, the session's push it waits on while its
-- pull request has no number yet, and two more ways to end. The columns are
-- nullable with no default, so no row is rewritten.
-- Each CHECK is added NOT VALID, dropped first in the same statement so no
-- write lands between, then validated in a statement of its own, so no scan
-- holds a write lock. The wait on another session's lock ends, and the
-- migration is run again: every statement may run again. An older image
-- writes no row of either table.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inbound_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid,
	"origin_ref" text,
	"facts" jsonb NOT NULL,
	"payload" jsonb,
	"state" text DEFAULT 'received' NOT NULL,
	"reason" text,
	"turn_session_id" uuid,
	"turn_sequence" integer,
	"conversation_turn_id" uuid,
	"resend_of" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "inbound_events_source_check" CHECK ("inbound_events"."source" IN ('github_read','slack','werft_push')),
	CONSTRAINT "inbound_events_kind_check" CHECK ("inbound_events"."kind" IN ('pr_checks','pr_review','pr_merged','slack_reply')),
	CONSTRAINT "inbound_events_state_check" CHECK ("inbound_events"."state" IN ('received','delivered','dropped','failed')),
	CONSTRAINT "inbound_events_target_check" CHECK ("inbound_events"."target_kind" IN ('wait','none')
        AND ("inbound_events"."target_kind" = 'none') = ("inbound_events"."target_id" IS NULL)),
	CONSTRAINT "inbound_events_ref_check" CHECK (char_length("inbound_events"."dedupe_key") BETWEEN 1 AND 256
        AND ("inbound_events"."origin_ref" IS NULL OR char_length("inbound_events"."origin_ref") BETWEEN 1 AND 256)),
	CONSTRAINT "inbound_events_facts_check" CHECK (jsonb_typeof("inbound_events"."facts") = 'object'
        AND octet_length("inbound_events"."facts"::text) <= 8192),
	CONSTRAINT "inbound_events_payload_check" CHECK ("inbound_events"."payload" IS NULL OR "inbound_events"."state" IN ('received', 'failed')),
	CONSTRAINT "inbound_events_reason_check" CHECK (CASE "inbound_events"."state"
        WHEN 'dropped' THEN "inbound_events"."reason" IS NOT NULL AND "inbound_events"."reason" IN ('not_repository_writer','not_a_person','already_a_turn','target_ended','expired','superseded','asker_gone','needs_person')
        WHEN 'failed' THEN "inbound_events"."reason" IS NOT NULL AND char_length("inbound_events"."reason") BETWEEN 1 AND 64
        ELSE "inbound_events"."reason" IS NULL
      END),
	CONSTRAINT "inbound_events_turn_check" CHECK (("inbound_events"."turn_session_id" IS NULL) = ("inbound_events"."turn_sequence" IS NULL)
        AND num_nonnulls("inbound_events"."turn_session_id", "inbound_events"."conversation_turn_id")
          = CASE WHEN "inbound_events"."state" = 'delivered' THEN 1 ELSE 0 END),
	CONSTRAINT "inbound_events_settled_check" CHECK (("inbound_events"."state" = 'received') = ("inbound_events"."settled_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "inbound_events" DROP CONSTRAINT IF EXISTS "inbound_events_resend_fk", ADD CONSTRAINT "inbound_events_resend_fk" FOREIGN KEY ("resend_of") REFERENCES "public"."inbound_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inbound_events_dedupe_uniq" ON "inbound_events" USING btree ("source","dedupe_key","target_kind",coalesce("target_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_events_agent_idx" ON "inbound_events" USING btree ("agent_id","received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_events_target_idx" ON "inbound_events" USING btree ("target_id","received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_events_open_idx" ON "inbound_events" USING btree ("received_at") WHERE "inbound_events"."state" = 'received';--> statement-breakpoint
-- A row changes once, from received to how it ended. The apps' role may
-- update the table, so the database holds this, not only the store.
CREATE OR REPLACE FUNCTION "inbound_events_settle_once"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."state" <> 'received' THEN
    RAISE EXCEPTION 'inbound_events: a settled row is not changed';
  END IF;
  IF ROW(NEW."id", NEW."workspace_id", NEW."agent_id", NEW."source", NEW."kind", NEW."dedupe_key", NEW."target_kind", NEW."target_id", NEW."origin_ref", NEW."facts", NEW."payload", NEW."resend_of", NEW."received_at")
    IS DISTINCT FROM ROW(OLD."id", OLD."workspace_id", OLD."agent_id", OLD."source", OLD."kind", OLD."dedupe_key", OLD."target_kind", OLD."target_id", OLD."origin_ref", OLD."facts", OLD."payload", OLD."resend_of", OLD."received_at") THEN
    RAISE EXCEPTION 'inbound_events: only how a row ended is written';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "inbound_events_settle_once" ON "inbound_events";--> statement-breakpoint
CREATE TRIGGER "inbound_events_settle_once" BEFORE UPDATE ON "inbound_events"
  FOR EACH ROW EXECUTE FUNCTION "inbound_events_settle_once"();--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "armed_turn_sequence" integer;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "asker_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "push_intent_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_waits" ADD COLUMN IF NOT EXISTS "push_branch" text;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "agent_waits_open_push_uniq";--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY "agent_waits_open_push_uniq" ON "agent_waits" USING btree (coalesce("session_id", "topic_id"),"target_kind","repository_id","push_branch") WHERE "agent_waits"."state" <> 'ended' AND "agent_waits"."repository_id" IS NOT NULL AND "agent_waits"."pull_request_number" IS NULL;--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_push_check", ADD CONSTRAINT "agent_waits_push_check" CHECK (("agent_waits"."push_intent_id" IS NULL) = ("agent_waits"."push_branch" IS NULL)
        AND ("agent_waits"."push_branch" IS NULL OR char_length("agent_waits"."push_branch") BETWEEN 1 AND 256)
        AND ("agent_waits"."push_intent_id" IS NULL OR ("agent_waits"."session_id" IS NOT NULL AND "agent_waits"."repository_id" IS NOT NULL))) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_push_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_target_check", ADD CONSTRAINT "agent_waits_target_check" CHECK (CASE
        WHEN "agent_waits"."target_kind" IN ('pr_checks', 'pr_review', 'pr_merged')
          THEN "agent_waits"."repository_id" IS NOT NULL AND char_length("agent_waits"."repository_id") BETWEEN 1 AND 256
            AND coalesce("agent_waits"."pull_request_number" > 0, "agent_waits"."push_intent_id" IS NOT NULL)
            AND "agent_waits"."slack_thread_key" IS NULL
        WHEN "agent_waits"."target_kind" = 'slack_reply'
          THEN "agent_waits"."slack_thread_key" IS NOT NULL AND char_length("agent_waits"."slack_thread_key") BETWEEN 1 AND 256
            AND "agent_waits"."repository_id" IS NULL AND "agent_waits"."pull_request_number" IS NULL
      END) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_target_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_end_reason_check", ADD CONSTRAINT "agent_waits_end_reason_check" CHECK ("agent_waits"."end_reason" IS NULL OR "agent_waits"."end_reason" IN ('done','expired','cancelled_by_person','cancelled_by_agent','push_cancelled','place_gone','asker_gone','needs_person')) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_end_reason_check";--> statement-breakpoint
ALTER TABLE "agent_waits" DROP CONSTRAINT IF EXISTS "agent_waits_place_check", ADD CONSTRAINT "agent_waits_place_check" CHECK (("agent_waits"."session_id" IS NULL) = ("agent_waits"."armed_turn_sequence" IS NULL)
        AND ("agent_waits"."topic_id" IS NULL) = ("agent_waits"."armed_turn_id" IS NULL)
        AND num_nonnulls("agent_waits"."session_id", "agent_waits"."topic_id") = 1) NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_waits" VALIDATE CONSTRAINT "agent_waits_place_check";--> statement-breakpoint
RESET lock_timeout;