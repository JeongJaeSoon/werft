ALTER TABLE "agents" ADD COLUMN "dm_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Only a person turns a DM row off, so one live row off keeps the agent off,
-- whichever of its installs it is in. Revoked rows are not read.
UPDATE "agents" a SET "dm_enabled" = false
WHERE EXISTS (
  SELECT 1 FROM "surface_bindings" b
  WHERE b.agent_id = a.id
    AND b.surface_kind = 'dm'
    AND b.revoked_at IS NULL
    AND b.mode = 'off'
);
