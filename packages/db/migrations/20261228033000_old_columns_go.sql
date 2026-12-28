-- contract: budget_limits.tokens last used by v0.6.19
-- A link that still says how it reports by its old column alone would post
-- everything once no code reads that column. The release before this one moves
-- such links as its API starts.
DO $$
DECLARE
  unmoved bigint;
BEGIN
  SELECT count(*) INTO unmoved FROM session_links
    WHERE visibility = 'summary' AND report_mode IS NULL;
  IF unmoved > 0 THEN
    RAISE EXCEPTION '% Slack session links still have no report mode', unmoved
      USING HINT = 'Start the release you had, wait until its API logs "Summary session links moved", then upgrade again.';
  END IF;
END $$;--> statement-breakpoint
-- An agent whose every push waited for a person has not pushed since that
-- approval went; it stays blocked, by the setting a person can turn off.
UPDATE "agent_github_settings" SET "push_attached" = 'deny', "push_approval" = false WHERE "push_approval";--> statement-breakpoint
ALTER TABLE "agent_github_settings" ALTER COLUMN "push_approval" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "agent_github_settings" ADD CONSTRAINT "agent_github_settings_push_approval_check" CHECK (NOT "agent_github_settings"."push_approval");--> statement-breakpoint
ALTER TABLE "api_connections" ADD COLUMN "rules_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_connections" ADD COLUMN "rules_set_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "budget_limits" DROP CONSTRAINT "budget_limits_nonneg_check";--> statement-breakpoint
ALTER TABLE "budget_limits" DROP COLUMN "tokens";--> statement-breakpoint
ALTER TABLE "budget_limits" ADD CONSTRAINT "budget_limits_nonneg_check" CHECK (("budget_limits"."cost_usd" >= 0 AND "budget_limits"."cost_usd" <> 'NaN'));
