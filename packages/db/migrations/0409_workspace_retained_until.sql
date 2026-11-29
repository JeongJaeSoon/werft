-- A closed session may keep its workspace until workspace_retained_until; the
-- scheduler's reclaim reads only that. A nullable column with no default only
-- changes the catalog; no row is rewritten, and null keeps the old behaviour
-- (a closed session's workspace is reclaimed at once). A scheduler on an image
-- before this one never reads it and reclaims such a workspace at once. The statement may run again.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "workspace_retained_until" timestamp with time zone;
