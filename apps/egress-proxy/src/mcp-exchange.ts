import type { EgressGrant } from "./credential-grant.ts";
import { type McpCall, mcpCallOf } from "./credential-route.ts";
import type { McpServerRefusal } from "./denial-report.ts";
import { createToolListReader, type McpToolList } from "./tool-list-report.ts";

export type McpReports = {
  /** Where a workspace MCP server's own 401 or 403 is reported; nowhere when absent. */
  reportMcpServerRefusal?: (refusal: McpServerRefusal) => void;
  /** Where the tools a workspace MCP server listed are reported; nowhere when absent. */
  reportMcpToolList?: (list: McpToolList) => void;
};

/**
 * What the authorizer is asked of an MCP request, and the body to send when it
 * is another than the worker's; the refusal of a request that is none.
 */
export function mcpRequestOf(method: string, read: unknown) {
  if (method === "POST") {
    const parsed = read instanceof Uint8Array ? mcpCallOf(read) : null;
    if (parsed === null) {
      return { refused: "one JSON-RPC message is required" };
    }
    const { call: rpc, confirm, body } = parsed;
    return { asked: { rpc, confirm }, body };
  }
  // Judged as no call at all, so it must carry none: a server that reads a
  // DELETE's body would otherwise run an unchecked one.
  return read instanceof Uint8Array && read.byteLength > 0
    ? { refused: "a GET or DELETE carries no body" }
    : { asked: { rpc: { method: null, tool: null } } };
}

/** One MCP call that went out, for what is reported of its answer. */
export type McpExchange = {
  answered(grant: EgressGrant, status: number): void;
  /** The body to hand on: the one given, read on its way when it lists tools. */
  read(
    body: ReadableStream<Uint8Array> | null,
    answer: { grant: EgressGrant; response: Response; ended: AbortSignal },
    /** The request as it was sent. */
    sent: Uint8Array | null,
  ): ReadableStream<Uint8Array> | null;
};

/** A built-in server's answers are the API's own, and none is reported. */
export function createMcpExchanges(reports: McpReports) {
  const { reportMcpServerRefusal, reportMcpToolList } = reports;
  const toolLists =
    reportMcpToolList && createToolListReader(reportMcpToolList);
  return (token: string, route: { server?: string; part?: string }) => {
    const { server = "", part } = route;
    return (rpc: McpCall): McpExchange => ({
      answered(grant, status) {
        if (!grant.builtin && (status === 401 || status === 403)) {
          reportMcpServerRefusal?.({ token, server, ...rpc, status });
        }
      },
      read(body, { grant, response, ended }, sent) {
        // Only a workspace server's grant names an account.
        const { account } = grant;
        if (rpc.method !== "tools/list" || !body || !account) return body;
        const from = {
          token,
          server,
          ...(part === undefined ? {} : { part }),
          account,
        };
        const contentType = response.headers.get("content-type");
        return toolLists?.(from, sent, { body, contentType }, ended) ?? body;
      },
    });
  };
}
