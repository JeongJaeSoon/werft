-- migrate:no-transaction
-- egress_denials can be long: the check is added without a scan and validated
-- under a lock that lets writes through. No stored connection is changed.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "api_connections" ADD COLUMN IF NOT EXISTS "follows_allowed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_connection_reason_check", ADD CONSTRAINT "egress_denials_connection_reason_check" CHECK ("egress_denials"."connection_reason" IS NULL OR ("egress_denials"."reason" IS NULL AND "egress_denials"."connection_reason" IN ('not_connected', 'foreign_key', 'keyless', 'key_rules', 'look_around', 'two_connections', 'place', 'no_key', 'key_unusable', 'github_read_only', 'github_api_only', 'github_unavailable', 'access_lost', 'budget_spent'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" VALIDATE CONSTRAINT "egress_denials_connection_reason_check";--> statement-breakpoint
RESET lock_timeout;
