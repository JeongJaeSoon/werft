-- A seat has one live enrolled token. The table came with this release and
-- holds one row per runtime that ever enrolled, so the index is built at once.
CREATE UNIQUE INDEX "conversation_runtime_tokens_live_seat_uniq" ON "conversation_runtime_tokens" USING btree ("seat") WHERE "conversation_runtime_tokens"."origin" = 'enrolled' AND "conversation_runtime_tokens"."revoked_at" IS NULL;
