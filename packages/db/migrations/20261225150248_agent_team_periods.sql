-- Which team managed an agent when, so that what was shared with "the team" and
-- what was spent stays with the team of its moment, and what the last change of
-- team cut. The previous release reads neither table; the triggers record the
-- changes it still makes. Adding the foreign keys, the triggers and the checks
-- waits for locks on agents, member_teams, routines and egress_allow_requests;
-- past 30 s the wait ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE TABLE "agent_team_changes" (
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_team_id" uuid NOT NULL,
	"to_team_id" uuid NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"record" jsonb,
	"connections_reviewed_at" timestamp with time zone,
	"repositories_reviewed_at" timestamp with time zone,
	"routines_reviewed_at" timestamp with time zone,
	"keys_reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agent_team_periods" (
	"agent_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone DEFAULT 'infinity' NOT NULL,
	CONSTRAINT "agent_team_periods_agent_id_started_at_pk" PRIMARY KEY("agent_id","started_at"),
	CONSTRAINT "agent_team_periods_order_check" CHECK ("agent_team_periods"."started_at" < "agent_team_periods"."ended_at")
);
--> statement-breakpoint
ALTER TABLE "routines" DROP CONSTRAINT "routines_state_check";--> statement-breakpoint
ALTER TABLE "egress_allow_requests" DROP CONSTRAINT "egress_allow_requests_value_check";--> statement-breakpoint
ALTER TABLE "agent_team_changes" ADD CONSTRAINT "agent_team_changes_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_team_changes" ADD CONSTRAINT "agent_team_changes_from_team_fk" FOREIGN KEY ("workspace_id","from_team_id") REFERENCES "public"."member_teams"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_team_changes" ADD CONSTRAINT "agent_team_changes_to_team_fk" FOREIGN KEY ("workspace_id","to_team_id") REFERENCES "public"."member_teams"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_team_periods" ADD CONSTRAINT "agent_team_periods_agent_fk" FOREIGN KEY ("workspace_id","agent_id") REFERENCES "public"."agents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_team_periods" ADD CONSTRAINT "agent_team_periods_team_fk" FOREIGN KEY ("workspace_id","team_id") REFERENCES "public"."member_teams"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_team_periods_team_idx" ON "agent_team_periods" USING btree ("team_id");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_state_check" CHECK ("routines"."state" IN ('on','paused','ended','deleted') AND ("routines"."state" = 'paused') = ("routines"."paused_reason" IS NOT NULL) AND ("routines"."paused_reason" IS NULL OR "routines"."paused_reason" IN ('person','misses','ignored','managing_team_changed')) AND ("routines"."paused_reason" IS DISTINCT FROM 'ignored' OR "routines"."kind" = 'look_around') AND ("routines"."state" = 'deleted') = ("routines"."deleted_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "egress_allow_requests" ADD CONSTRAINT "egress_allow_requests_value_check" CHECK ("egress_allow_requests"."port" BETWEEN 1 AND 65535 AND "egress_allow_requests"."host" <> '' AND "egress_allow_requests"."state" IN ('open', 'allowed', 'returned', 'cancelled') AND ("egress_allow_requests"."state" = 'open') = ("egress_allow_requests"."decided_at" IS NULL) AND ("egress_allow_requests"."state" = 'allowed') = ("egress_allow_requests"."scope" IS NOT NULL) AND ("egress_allow_requests"."scope" IS NULL OR "egress_allow_requests"."scope" IN ('workspace', 'agent')) AND ("egress_allow_requests"."reason" IS NULL OR "egress_allow_requests"."state" = 'returned'));--> statement-breakpoint
-- The holding team of migration 0243 stands for no team: the time under it goes
-- to the team the agent is given next.
CREATE FUNCTION "agent_team_periods_follow"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  changed_at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
    VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", '-infinity');
    RETURN NULL;
  END IF;
  -- The clock, not the transaction's start: a session made while this waited
  -- for the agent's row was still made for the team it leaves. Never at or
  -- before the period it ends, should the clock have gone back.
  SELECT greatest(clock_timestamp(), "started_at" + interval '1 microsecond') INTO changed_at
  FROM "public"."agent_team_periods"
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_changes" ("agent_id", "workspace_id", "from_team_id", "to_team_id", "changed_at")
  VALUES (NEW."id", NEW."workspace_id", OLD."managing_team_id", NEW."managing_team_id", changed_at)
  ON CONFLICT ("agent_id") DO UPDATE SET
    "from_team_id" = excluded."from_team_id", "to_team_id" = excluded."to_team_id",
    "changed_at" = excluded."changed_at", "record" = NULL,
    "connections_reviewed_at" = NULL, "repositories_reviewed_at" = NULL,
    "routines_reviewed_at" = NULL, "keys_reviewed_at" = NULL;
  IF EXISTS (
    SELECT 1 FROM "public"."member_teams"
    WHERE "id" = OLD."managing_team_id" AND "holds_unassigned"
  ) THEN
    UPDATE "public"."agent_team_periods" SET "team_id" = NEW."managing_team_id"
    WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
    RETURN NULL;
  END IF;
  UPDATE "public"."agent_team_periods" SET "ended_at" = changed_at
  WHERE "agent_id" = NEW."id" AND "ended_at" = 'infinity';
  INSERT INTO "public"."agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at")
  VALUES (NEW."id", NEW."workspace_id", NEW."managing_team_id", changed_at);
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- Before the rows below are read: creating them waits for every write of
-- agents under way, and a later one waits for this migration to commit.
CREATE TRIGGER "agents_team_period_insert" AFTER INSERT ON "agents" FOR EACH ROW EXECUTE FUNCTION "agent_team_periods_follow"();--> statement-breakpoint
CREATE TRIGGER "agents_team_period_update" AFTER UPDATE OF "managing_team_id" ON "agents" FOR EACH ROW WHEN (OLD."managing_team_id" IS DISTINCT FROM NEW."managing_team_id") EXECUTE FUNCTION "agent_team_periods_follow"();--> statement-breakpoint
-- The periods until now, from the receipts of the changes. An agent with none
-- counts as its present team's all along. A receipt may name no team, from
-- before 0243: that time, as the holding team's, goes to the next team named.
WITH "changes" AS (
  SELECT DISTINCT ON (a."id", r."created_at")
    a."id" AS "agent_id", r."created_at" AS "at",
    r."result" ->> 'from' AS "from_team", r."result" ->> 'to' AS "to_team"
  FROM "receipts" AS r
  JOIN "agents" AS a ON a."id"::text = r."target_ref" -> 'resource' ->> 'id'
  WHERE r."operation" = 'set_agent_managing_team' AND r."status" = 'succeeded'
  ORDER BY a."id", r."created_at", r."id" DESC
), "starts" AS (
  (SELECT DISTINCT ON ("agent_id") "agent_id", '-infinity'::timestamptz AS "started_at", "from_team" AS "team"
   FROM "changes" ORDER BY "agent_id", "at")
  UNION ALL
  SELECT "agent_id", "at", "to_team" FROM "changes"
  UNION ALL
  SELECT a."id", '-infinity', NULL FROM "agents" AS a
  WHERE NOT EXISTS (SELECT 1 FROM "changes" AS c WHERE c."agent_id" = a."id")
), "named" AS (
  SELECT a."id" AS "agent_id", a."workspace_id", s."started_at",
    -- The last one is what the agent has now, whatever its receipt says.
    CASE WHEN lead(s."started_at") OVER w IS NULL THEN a."managing_team_id" ELSE t."id" END AS "team_id"
  FROM "starts" AS s
  JOIN "agents" AS a ON a."id" = s."agent_id"
  LEFT JOIN "member_teams" AS t
    ON t."id"::text = s."team" AND t."workspace_id" = a."workspace_id" AND NOT t."holds_unassigned"
  WINDOW w AS (PARTITION BY a."id" ORDER BY s."started_at")
), "filled" AS (
  SELECT n."agent_id", n."workspace_id", n."started_at", (
    SELECT f."team_id" FROM "named" AS f
    WHERE f."agent_id" = n."agent_id" AND f."started_at" >= n."started_at" AND f."team_id" IS NOT NULL
    ORDER BY f."started_at" LIMIT 1
  ) AS "team_id"
  FROM "named" AS n
), "turned" AS (
  SELECT f.*, lag(f."team_id") OVER (PARTITION BY f."agent_id" ORDER BY f."started_at") AS "previous"
  FROM "filled" AS f
)
INSERT INTO "agent_team_periods" ("agent_id", "workspace_id", "team_id", "started_at", "ended_at")
SELECT "agent_id", "workspace_id", "team_id", "started_at",
  coalesce(lead("started_at") OVER (PARTITION BY "agent_id" ORDER BY "started_at"), 'infinity')
FROM "turned"
WHERE "previous" IS DISTINCT FROM "team_id";--> statement-breakpoint
-- An agent moved before keeps the API keys it had: its managers are shown how
-- many.
INSERT INTO "agent_team_changes" ("agent_id", "workspace_id", "from_team_id", "to_team_id", "changed_at")
SELECT DISTINCT ON (a."id")
  a."id", a."workspace_id", f."id", a."managing_team_id", r."created_at"
FROM "receipts" AS r
JOIN "agents" AS a
  ON a."id"::text = r."target_ref" -> 'resource' ->> 'id' AND a."managing_team_id"::text = r."result" ->> 'to'
JOIN "member_teams" AS f
  ON f."id"::text = r."result" ->> 'from' AND f."workspace_id" = a."workspace_id"
WHERE r."operation" = 'set_agent_managing_team' AND r."status" = 'succeeded'
ORDER BY a."id", r."created_at" DESC, r."id" DESC;--> statement-breakpoint
RESET lock_timeout;
