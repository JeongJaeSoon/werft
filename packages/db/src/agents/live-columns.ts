import { getTableColumns } from "drizzle-orm";
import { agentReleases, agents } from "../schema.ts";

const {
  autoModelMigration: _autoModelMigration,
  modelMigrationFailedRevision: _modelMigrationFailedRevision,
  modelMigrationFailure: _modelMigrationFailure,
  modelMigrationFailedAt: _modelMigrationFailedAt,
  ...agent
} = getTableColumns(agents);

/** `agents` without its retired columns (`retireColumns`), as reads select it. */
export const agentColumns = agent;
export type AgentRow = Pick<
  typeof agents.$inferSelect,
  keyof typeof agentColumns
>;

const { note: _note, ...live } = getTableColumns(agentReleases);

/** `agent_releases` without its retired columns (`retireColumns`), as reads select it. */
export const agentReleaseColumns = live;
export type ReleaseRow = Omit<typeof agentReleases.$inferSelect, "note">;
