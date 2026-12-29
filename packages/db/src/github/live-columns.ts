import { getTableColumns } from "drizzle-orm";
import { agentGitHubSettings } from "../schema.ts";

const {
  pushApproval: _pushApproval,
  startRepositoryId: _startRepositoryId,
  ...live
} = getTableColumns(agentGitHubSettings);

/** `agent_github_settings` without its retired columns (`retireColumns`), as reads select it. */
export const agentGitHubSettingsColumns = live;
