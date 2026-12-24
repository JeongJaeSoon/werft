-- migrate:no-transaction
-- egress_requests grows by a row for every request: the check is added
-- without a scan and validated under a lock that lets writes through.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "egress_requests" ALTER COLUMN "connection_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "egress_requests" ADD COLUMN IF NOT EXISTS "identity" text;--> statement-breakpoint
ALTER TABLE "egress_requests" DROP CONSTRAINT IF EXISTS "egress_requests_identity_check", ADD CONSTRAINT "egress_requests_identity_check" CHECK ("egress_requests"."identity" IS NULL OR ("egress_requests"."identity" = 'github_app' AND "egress_requests"."connection_id" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_requests" VALIDATE CONSTRAINT "egress_requests_identity_check";--> statement-breakpoint
RESET lock_timeout;
