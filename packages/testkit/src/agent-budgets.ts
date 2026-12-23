/**
 * Gives every agent a test inserts a monthly budget no test reaches. An agent
 * without one does not run, and most tests are about something else. A test
 * about an agent's budget sets its own over it, or opts out. It can run again:
 * several test files share one database.
 */
export const DEFAULT_AGENT_BUDGETS_SQL = `
CREATE OR REPLACE FUNCTION testkit_agent_budget() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd)
  VALUES (NEW.workspace_id, 'agent', NEW.id, 1000000)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER testkit_agent_budget AFTER INSERT ON agents
  FOR EACH ROW EXECUTE FUNCTION testkit_agent_budget();
-- Also where a test turns foreign keys off (session_replication_role).
ALTER TABLE agents ENABLE ALWAYS TRIGGER testkit_agent_budget;
`;
