-- migrate:no-transaction
-- A refusal of a request to an API connection's address is kept under its own
-- reason, in a column of its own: an api from before it reads `reason` alone
-- and refuses its own answer over a value it does not know. The workspace's
-- list of requests to those addresses gets an index. The CHECK is added NOT
-- VALID, then validated in a statement of its own, as 0679 did. Every
-- statement may run again.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "connection_reason" text;--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_connection_reason_check", ADD CONSTRAINT "egress_denials_connection_reason_check" CHECK ("egress_denials"."connection_reason" IS NULL OR ("egress_denials"."reason" IS NULL AND "egress_denials"."connection_reason" IN ('not_connected', 'foreign_key', 'keyless', 'look_around', 'two_connections', 'place', 'no_key', 'key_unusable'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" VALIDATE CONSTRAINT "egress_denials_connection_reason_check";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "egress_requests_workspace_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "egress_requests_workspace_idx" ON "egress_requests" USING btree ("workspace_id","allowed_at");--> statement-breakpoint
RESET lock_timeout;
