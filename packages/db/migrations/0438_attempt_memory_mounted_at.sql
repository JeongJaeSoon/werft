-- When an attempt was handed its agent's memory folder to lay out. A turn's
-- memory writes are taken only from an attempt that has it, so an attempt
-- handed its folder before this column was there hands nothing in. Nullable
-- with no default: no row is rewritten.
ALTER TABLE "attempts" ADD COLUMN IF NOT EXISTS "memory_mounted_at" timestamp with time zone;
