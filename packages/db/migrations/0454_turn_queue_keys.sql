-- Who a turn counts against in line, which of their lines it waits in,
-- and since when; and whom a launch was reserved for. Nullable with no
-- default, so adding them rewrites nothing. Older rows stay null and are
-- read as their session's own, from chat, since their created_at.
ALTER TABLE "turns" ADD COLUMN "queue_owner" text;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "queue_source" text;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "queue_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN "queue_owner" text;--> statement-breakpoint
ALTER TABLE "worker_launches" ADD COLUMN "queue_source" text;