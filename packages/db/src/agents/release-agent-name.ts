import { type SQL, sql } from "drizzle-orm";
import { agentReleases, agents } from "../schema.ts";

/** The agent a release belongs to, for a release id column or value. */
export const agentIdOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT r.agent_id FROM ${agentReleases} r WHERE r.id = ${releaseId})`;

/** The name of the agent a release belongs to, for a release id column or value. */
export const agentNameOfRelease = (releaseId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.name FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;

/** The switch on the public package registries of the agent a release belongs to. */
export const packagesEnabledOfRelease = (releaseId: SQL | unknown) =>
  sql<
    boolean | null
  >`(SELECT a.packages_enabled FROM ${agents} a JOIN ${agentReleases} r ON r.agent_id = a.id WHERE r.id = ${releaseId})`;
