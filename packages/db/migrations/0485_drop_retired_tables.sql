-- Two tables no release reads or writes any more. 0304 copied the catalog MCP
-- selections into retired_agent_mcp_settings; v0.6.2's agent settings were
-- its last reader. The Slack notice approval was retired in v0.6.0; v0.5.0
-- was the last release to read or write slack_notice_approvals.
-- contract: retired_agent_mcp_settings last used by v0.6.2
-- contract: slack_notice_approvals last used by v0.5.0
-- Counts only: what the rows held stays out of the log.
DO $$
DECLARE
  selections integer;
  approvals integer;
BEGIN
  SELECT count(*) INTO selections FROM "retired_agent_mcp_settings";
  SELECT count(*) INTO approvals FROM "slack_notice_approvals";
  IF selections > 0 OR approvals > 0 THEN
    RAISE NOTICE '0485: dropped rows: retired_agent_mcp_settings %, slack_notice_approvals %', selections, approvals;
  END IF;
END $$;--> statement-breakpoint
-- A drop waits for every lock holder of its table, and the approvals' foreign
-- key also locks "agents" to drop; writers would queue behind a waiting drop,
-- so the wait ends and the migration is run again.
SET lock_timeout = '30s';--> statement-breakpoint
DROP TABLE "retired_agent_mcp_settings";--> statement-breakpoint
DROP TABLE "slack_notice_approvals";--> statement-breakpoint
RESET lock_timeout;
