import { getTableColumns } from "drizzle-orm";
import {
  providerConnections,
  providerUsage,
  sessionEventArchives,
} from "../schema.ts";

// Tables without their retired columns (`retireColumns`), as reads select
// them. Not beside the tables: every value schema.ts exports is part of the
// type each database handle is compared by, and these four made that
// comparison too deep for TypeScript.

const {
  autoMode: _autoMode,
  modelFamilies: _modelFamilies,
  ...connection
} = getTableColumns(providerConnections);
export const providerConnectionColumns = connection;

const { firstHeaderMs: _firstHeaderMs, ...usage } =
  getTableColumns(providerUsage);
export const providerUsageColumns = usage;

const {
  activity: _activity,
  activityThrough: _activityThrough,
  ...archive
} = getTableColumns(sessionEventArchives);
export const sessionEventArchiveColumns = archive;
