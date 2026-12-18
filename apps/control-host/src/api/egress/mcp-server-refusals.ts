import { mcpServerIdSchema } from "@werft-ai/contracts";
import { z } from "zod";
import type { EgressAuthorizerDeps } from "./deps.ts";
import { problem } from "./http.ts";

/**
 * Where the egress proxy reports that a workspace MCP server itself answered
 * an exchange 401 or 403, with the egress token the exchange carried. On the
 * authorizer's listener, behind the proxy's own bearer.
 */
export const EGRESS_MCP_SERVER_REFUSALS_PATH = "/mcp-server-refusals";

const reportSchema = z
  .object({
    token: z.string().min(1).max(512),
    server: mcpServerIdSchema,
    method: z.string().min(1).max(128).nullable(),
    tool: z.string().min(1).max(128).nullable(),
    status: z.union([z.literal(401), z.literal(403)]),
  })
  .strict();

/**
 * Keeps the report on the session the token stands for; nothing in the body
 * names a session. A token refused as an exchange's would be keeps nothing
 * and is answered as that refusal.
 */
export function answerMcpServerRefusal(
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
      "Expected {token, server, method, tool, status: 401 | 403}",
    );
  }
  return answerWithin(
    async () => ({
      outcome: await deps.gateway.recordMcpServerRefusal?.(report),
    }),
    {
      purpose: "mcp_server_refusal",
      server: report.server,
      method: report.method ?? undefined,
      tool: report.tool ?? undefined,
      status: String(report.status),
    },
  );
}
