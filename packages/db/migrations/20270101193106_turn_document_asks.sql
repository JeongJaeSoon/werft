-- Where the person of a turn said its document goes. A nullable column with no
-- default, so no row is read or written. The ALTER would queue every reader of
-- `turns` behind it while it waits on another session's lock, so that wait
-- ends.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "document_asks" text[];
