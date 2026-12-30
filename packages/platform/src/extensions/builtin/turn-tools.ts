import type { WerftMcpTool } from "./part.ts";
import type { SEARCH_DOCS_TOOL } from "./parts/docs.ts";
import type { FIND_WORK_TOOL } from "./parts/find-work.ts";
import type { READ_SKILL_TOOL } from "./parts/guide.ts";
import type { WERFT_STATUS_TOOL } from "./parts/status.ts";

/** The server's tools that every turn of a conversation has too. */
export type EveryTurnToolName =
  | typeof FIND_WORK_TOOL
  | typeof READ_SKILL_TOOL
  | typeof SEARCH_DOCS_TOOL
  | typeof WERFT_STATUS_TOOL;

/** The tool as a conversation's turn carries it to its engine. */
export const turnToolOf = <Call>({
  name,
  description,
  inputSchema,
}: WerftMcpTool<Call>) => ({ name, description, input_schema: inputSchema });
