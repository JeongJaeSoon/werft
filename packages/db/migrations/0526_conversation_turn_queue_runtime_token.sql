-- The runtime token each lease is taken under. A nullable column with no
-- default, so the add rewrites no row. A lease an older API takes leaves it
-- null, and only an env token acts on such a lease.
ALTER TABLE "conversation_turn_queue" ADD COLUMN "runtime_token_id" uuid;
