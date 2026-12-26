-- The rows that connected a credential's name to an agent. v0.6.16 was the last
-- release to write one, and an agent is given nothing by one. The rows of the
-- identities agents run on stay, and so does the trigger that keeps a name to
-- one of them. Who connected and released a name stays in the receipts.
DELETE FROM "credential_bindings" WHERE "target" = 'agent';--> statement-breakpoint
ALTER TABLE "credential_bindings" DROP CONSTRAINT IF EXISTS "credential_bindings_target_check";--> statement-breakpoint
ALTER TABLE "credential_bindings" ADD CONSTRAINT "credential_bindings_target_check" CHECK ("credential_bindings"."target" = 'agent_identity');
