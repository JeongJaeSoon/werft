-- A sent message's words are not kept: its place in Slack is. A trigger, so
-- that every write that ends a row does it, an older API's included. A posted
-- card keeps them while a redraw may still need them.
SET lock_timeout = '30s';--> statement-breakpoint
CREATE OR REPLACE FUNCTION "slack_outbox_empty_sent_body"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.status = 'sent' AND NEW.kind NOT IN ('input_notice', 'task_proposal'))
    OR NEW.settle_state = 'abandoned'
    OR (NEW.settle_state = 'settled' AND NEW.settle_uncertain_latest_at IS NULL) THEN
    NEW.body := (NEW.body - 'blocks') || '{"text": ""}';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "slack_outbox_empty_sent_body" ON "slack_outbox";--> statement-breakpoint
CREATE TRIGGER "slack_outbox_empty_sent_body" BEFORE INSERT OR UPDATE ON "slack_outbox"
  FOR EACH ROW EXECUTE FUNCTION "slack_outbox_empty_sent_body"();--> statement-breakpoint
RESET lock_timeout;
