import { type SQL, sql } from "drizzle-orm";

/** The agent's one-to-one setting as a DM binding's mode, `on` or `off`. */
export const dmModeOf = (agentId: SQL) =>
  sql<
    "on" | "off"
  >`(SELECT CASE WHEN dm_agent.dm_enabled THEN 'on' ELSE 'off' END
    FROM agents dm_agent WHERE dm_agent.id = ${agentId})`;
