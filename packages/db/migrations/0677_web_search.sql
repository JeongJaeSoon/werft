-- migrate:no-transaction
-- WebSearch gets a switch: off for a workspace made from this release on
-- (no key reads as off), on for every workspace made before, so no session
-- that searched stops; and an agent can be turned off on its own. This runs
-- before the release's api starts, so every row it finds was made before. `web_search_off` has a constant default, so no row is
-- rewritten. A refusal of a model call carrying the web search tool is kept
-- as `web_search_off`. The CHECK is added NOT VALID, then validated in a
-- statement of its own, as 0547 did: egress_denials gains a row at every
-- refused destination. Every statement may run again; the UPDATE skips a
-- workspace that already holds the key. An older image never writes the
-- reason and ignores the column and the key.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "web_search_off" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "workspaces" SET "settings" = "settings" || '{"web_search": true}'::jsonb WHERE NOT ("settings" ? 'web_search');--> statement-breakpoint
ALTER TABLE "egress_denials" DROP CONSTRAINT IF EXISTS "egress_denials_reason_check", ADD CONSTRAINT "egress_denials_reason_check" CHECK (("egress_denials"."reason" IS NULL OR "egress_denials"."reason" IN ('blocked', 'method', 'path', 'traversal', 'rule_error', 'websocket', 'tls_handshake_failed', 'web_search_off')) AND ("egress_denials"."method" IS NULL OR "egress_denials"."method" ~ '^[A-Za-z]{1,32}$') AND ("egress_denials"."hint" IS NULL OR "egress_denials"."hint" IN ('git_fetch'))) NOT VALID;--> statement-breakpoint
ALTER TABLE "egress_denials" VALIDATE CONSTRAINT "egress_denials_reason_check";--> statement-breakpoint
RESET lock_timeout;
