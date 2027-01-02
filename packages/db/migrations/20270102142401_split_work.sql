ALTER TABLE "agent_handoffs" DROP CONSTRAINT "agent_handoffs_agents_check";--> statement-breakpoint
ALTER TABLE "agent_handoffs" ADD CONSTRAINT "agent_handoffs_sessions_check" CHECK ("agent_handoffs"."giver_session_id" <> "agent_handoffs"."receiver_session_id") NOT VALID;--> statement-breakpoint
ALTER TABLE "agent_handoffs" ADD CONSTRAINT "agent_handoffs_agents_check" CHECK ("agent_handoffs"."giver_agent_id" <> "agent_handoffs"."receiver_agent_id" OR "agent_handoffs"."giver_session_id" IS NOT NULL) NOT VALID;
