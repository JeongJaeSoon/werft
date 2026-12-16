-- migrate:no-transaction
-- Which live attempts are bound to the address a request without a token
-- came from: the egress proxy asks before it dials a destination on its own
-- lists. Only live `egress_report` rows are indexed, so a revoked row leaves
-- it; `expires_at` is left out, since every heartbeat moves it. The table
-- keeps revoked rows and every claim writes to it, so the index is built
-- CONCURRENTLY, after dropping what a failed build left. Every statement may
-- run again. An older image neither reads nor writes through it.
DROP INDEX CONCURRENTLY IF EXISTS "worker_credentials_egress_address_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "worker_credentials_egress_address_idx" ON "worker_credentials" USING btree ("binding") WHERE "worker_credentials"."purpose" = 'egress_report' AND "worker_credentials"."revoked_at" IS NULL;
