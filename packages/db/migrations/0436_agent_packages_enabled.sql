-- Whether an agent's sessions reach the public package registries. The
-- agents that were there before the switch keep them on, so the column is
-- added on and only then defaults to off for the agents made after. Adding
-- a column with a constant default rewrites no row.
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "packages_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ALTER COLUMN "packages_enabled" SET DEFAULT false;
