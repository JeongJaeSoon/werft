ALTER TABLE "agents" ALTER COLUMN "conversation_shadow_awaits_invite" SET DEFAULT false;--> statement-breakpoint
-- A first day now holds beside `on`. One an older version left behind on an
-- agent a person had already turned on is over.
UPDATE "agents" SET "conversation_shadow_awaits_invite" = false, "conversation_shadow_since" = NULL
WHERE "conversation_rollout" = 'on'
  AND ("conversation_shadow_awaits_invite" OR "conversation_shadow_since" IS NOT NULL);
