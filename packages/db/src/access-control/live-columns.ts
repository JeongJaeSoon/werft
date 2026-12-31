import { getTableColumns } from "drizzle-orm";
import { memberTeams } from "../schema.ts";

const { holdsUnassigned: _holdsUnassigned, ...live } =
  getTableColumns(memberTeams);

/** `member_teams` without its retired columns (`retireColumns`), as reads select it. */
export const memberTeamColumns = live;
