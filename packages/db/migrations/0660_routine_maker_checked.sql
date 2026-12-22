ALTER TABLE "routines" ADD COLUMN "maker_checked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- A run that ran through asked for its maker before it opened.
UPDATE "routines" SET "maker_checked" = true
WHERE EXISTS (
	SELECT 1 FROM "routine_runs"
	WHERE "routine_runs"."routine_id" = "routines"."id"
		AND "routine_runs"."state" = 'ended'
);
