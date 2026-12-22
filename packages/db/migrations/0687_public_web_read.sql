-- An admin can let one agent read public addresses no allowed address lists
-- (the workspace's switch is a settings key, off while absent). A constant
-- default rewrites no row. An older image ignores the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "public_web_read" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Marks a refusal of an address a credential is carried to, which no admin
-- opens. An older image writes the default.
ALTER TABLE "egress_denials" ADD COLUMN IF NOT EXISTS "credential_route" boolean DEFAULT false NOT NULL;--> statement-breakpoint
RESET lock_timeout;
