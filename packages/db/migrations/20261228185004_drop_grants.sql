-- A second list of who may do what, which no release's code ever read or
-- wrote: who may do something is the relations'. The line below needs a
-- release to name, so it names the first.
-- contract: grants last used by v0.1.0
--
-- No statement says CASCADE: whatever else came to depend on the table fails
-- the migration instead of going with it. The drop also locks "workspaces",
-- and its writers would queue behind it, so the wait ends and the migration
-- is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP TABLE IF EXISTS "grants";--> statement-breakpoint
RESET lock_timeout;
