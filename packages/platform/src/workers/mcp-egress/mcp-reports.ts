import { mcpServerRefusalRecorder } from "./mcp-server-refusal.ts";
import { mcpToolListRecorder } from "./mcp-tool-list.ts";
import type { WorkspaceMcpEgressDeps } from "./workspace-mcp-egress.ts";

/** What the egress proxy tells of the MCP answers it passed on. */
export const mcpReportRecorders = (
  deps: WorkspaceMcpEgressDeps | undefined,
  authorize: Parameters<typeof mcpToolListRecorder>[1],
) => ({
  recordMcpServerRefusal: mcpServerRefusalRecorder(
    deps?.store,
    authorize,
    deps,
  ),
  recordMcpToolList: mcpToolListRecorder(deps?.store, authorize),
});
