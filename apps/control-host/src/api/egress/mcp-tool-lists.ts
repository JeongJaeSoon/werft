import { mcpServerIdSchema } from "@werft-ai/contracts";
import { z } from "zod";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { problem } from "./http.ts";

/**
 * Where the egress proxy reports the tools a workspace MCP server listed to a
 * session, with the egress token the listing carried. On the authorizer's
 * listener, behind the proxy's own bearer.
 */
export const EGRESS_MCP_TOOL_LISTS_PATH = "/mcp-tool-lists";
/** The one report as long as a server's list of tools. */
export const MAX_TOOL_LIST_BYTES = 64 * 1024;

const reportSchema = z
  .object({
    token: z.string().min(1).max(512),
    server: mcpServerIdSchema,
    part: z.string().min(1).max(32).optional(),
    account: z.string().min(1).max(64),
    tools: z.array(
      z
        .object({ name: z.string().min(1).max(256), readOnly: z.boolean() })
        .strict(),
    ),
  })
  .strict();

/** As `answerMcpServerRefusal`, for what the server listed. */
export function answerMcpToolList(
  deps: Pick<EgressAuthorizerDeps, "gateway">,
  text: string,
  answerWithin: (
    work: () => Promise<unknown>,
    fields: Record<string, string | undefined>,
  ) => Promise<Response>,
): Promise<Response> | Response {
  let report: z.infer<typeof reportSchema>;
  try {
    report = reportSchema.parse(JSON.parse(text));
  } catch {
    return problem(
      400,
      "BAD_REQUEST",
      "Expected {token, server, part?, account, tools: [{name, readOnly}]}",
    );
  }
  return answerWithin(
    async () => ({ outcome: await deps.gateway.recordMcpToolList?.(report) }),
    { purpose: "mcp_tool_list", server: report.server },
  );
}
