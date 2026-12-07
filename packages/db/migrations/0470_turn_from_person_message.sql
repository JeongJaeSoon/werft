-- Whether the turn's input was handed on from a person's own message (a
-- mention or a DM), so its model calls are a person's to wait on. It does
-- not change where the turn waits in line. A constant default, so adding it
-- rewrites no row; older rows and a release that does not write it read
-- false. The table's writers would queue behind this statement while it
-- waits on another session's lock, so the wait ends, and the migration is
-- run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "from_person_message" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
