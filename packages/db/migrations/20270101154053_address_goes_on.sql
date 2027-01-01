-- Who is in and was off before "cut_off_at" was kept: when they last went off,
-- by its receipt. Of whoever is off, null says their access is yet to be ended.
-- Ahead of the changes to "users", which hold up whoever signs in.
UPDATE "memberships" m SET "cut_off_at" = r."at"
FROM (
	SELECT "target_ref" ->> 'user_id' AS "user_id", max("created_at") AS "at"
	FROM "receipts"
	WHERE "operation" IN ('disable_member', 'disable_user') AND "status" = 'succeeded'
	GROUP BY 1
) r
WHERE r."user_id" = m."user_id"::text AND m."cut_off_at" IS NULL AND m."disabled_at" IS NULL
	AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = m."user_id" AND u."disabled_at" IS NULL);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "former_email" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "succeeded_by" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_succeeded_by_users_id_fk" FOREIGN KEY ("succeeded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
