-- Where an allowed address came from: console for one an owner or admin
-- added, env_import for one migrate carried from the installation's
-- EGRESS_ALLOWLIST. A constant default, so no row is rewritten; an older
-- image never names the column and its rows are console's. The table holds
-- a workspace's handful of addresses, so the check's scan is short.
ALTER TABLE "workspace_egress_destinations" ADD COLUMN "source" text DEFAULT 'console' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_egress_destinations" ADD CONSTRAINT "workspace_egress_destinations_source_check" CHECK ("workspace_egress_destinations"."source" IN ('console', 'env_import'));
