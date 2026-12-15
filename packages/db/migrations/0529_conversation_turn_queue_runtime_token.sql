-- migrate:no-transaction
-- The runtime token each lease is taken under. A nullable column with no
-- default, so no row is rewritten. A lease an older API takes leaves it null,
-- and only an env token acts on such a lease. The queue's writers would wait
-- behind the ALTER while it waits on another session's lock, so the wait
-- ends, and the migration is run again: the statement may run again. An older
-- image neither reads nor writes the column.
SET lock_timeout = '30s';--> statement-breakpoint
ALTER TABLE "conversation_turn_queue" ADD COLUMN IF NOT EXISTS "runtime_token_id" uuid;--> statement-breakpoint
RESET lock_timeout;
