-- Who wrote a message the inbox took in, kept once its payload is cleared: a
-- wait for a reply asks whether a member wrote it. Nullable with no default,
-- so no row is rewritten; rows from before it are read by nothing.
ALTER TABLE "slack_inbound_events" ADD COLUMN "author_user_id" text;
