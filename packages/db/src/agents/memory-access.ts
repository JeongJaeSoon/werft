import { type SQL, sql } from "drizzle-orm";
import { agents } from "../schema.ts";

/** An agent's own memory setting, for an agent id column or value; null when no agent has it. */
export const agentMemoryAccessOf = (agentId: SQL | unknown) =>
  sql<
    string | null
  >`(SELECT a.memory_access FROM ${agents} a WHERE a.id = ${agentId})`;
