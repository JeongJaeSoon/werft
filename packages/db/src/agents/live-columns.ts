import { getTableColumns } from "drizzle-orm";
import { agentReleases } from "../schema.ts";

const { note: _note, ...live } = getTableColumns(agentReleases);

/** `agent_releases` without its retired columns (`retireColumns`), as reads select it. */
export const agentReleaseColumns = live;
export type ReleaseRow = Omit<typeof agentReleases.$inferSelect, "note">;
