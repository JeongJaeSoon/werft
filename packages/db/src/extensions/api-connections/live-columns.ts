import { getTableColumns } from "drizzle-orm";
import { apiConnections } from "../../schema.ts";

const { subjectKinds: _subjectKinds, ...live } =
  getTableColumns(apiConnections);

/** `api_connections` without its retired columns (`retireColumns`), as reads select it. */
export const apiConnectionColumns = live;
