-- The allowed addresses from before bundles (0514 moved every row, with its
-- id), and the trigger that carried an older image's removal to the bundles.
-- contract: workspace_egress_destinations last used by v0.6.16
--
-- Dropping a table fires no DELETE trigger, so no bundle loses an entry. No
-- statement says CASCADE: whatever else came to depend on the table fails the
-- migration instead of going with it. The drop also locks "workspaces" and
-- "agents", and their writers would queue behind it, so the wait ends and the
-- migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP TABLE IF EXISTS "workspace_egress_destinations";--> statement-breakpoint
DROP FUNCTION IF EXISTS "egress_destination_removed"();--> statement-breakpoint
RESET lock_timeout;
