import { type SQL, sql } from "drizzle-orm";
import { agentReleases, agents } from "../schema.ts";

/** The name of the agent a release belongs to, for a release id column or value. */
export const agentNameOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.name FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;
