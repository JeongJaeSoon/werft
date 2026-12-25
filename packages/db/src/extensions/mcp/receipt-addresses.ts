import { type SQL, sql } from "drizzle-orm";

/**
 * A receipt says which server an MCP address leads to, and no more of the
 * address: scheme, host and port. It is written that way, and read that way
 * wherever a receipt leaves the database: `receiptResultShown` for the API,
 * `receiptRowShown` for the audit export.
 */

/** The operations whose `result.url` is an MCP server's address. */
const MCP_ADDRESS_OPERATIONS: readonly string[] = [
  "create_workspace_mcp_server",
  "delete_workspace_mcp_server",
  "import_mcp_server",
  "create_mcp_server",
];

/** An MCP server's address as its receipts are written with it. */
export function mcpAddressInReceipt(url: string) {
  const at = new URL(url);
  const port = at.port || (at.protocol === "https:" ? "443" : "80");
  return { url: at.origin, host_port: `${at.hostname}:${port}` };
}

/** A receipt's `result` as a reader is given it. An address that does not parse is null. */
export function receiptResultShown(row: {
  readonly operation: string;
  readonly result: unknown;
}): unknown {
  const result = row.result as Record<string, unknown> | null;
  if (
    !MCP_ADDRESS_OPERATIONS.includes(row.operation) ||
    result?.url === undefined
  ) {
    return result;
  }
  const { url } = result;
  return {
    ...result,
    url:
      typeof url === "string" && URL.canParse(url) ? new URL(url).origin : null,
  };
}

/**
 * The same of the receipt `t`, as jsonb: the export prints rows in the
 * database, where a number keeps its digits.
 */
export function receiptRowShown(): SQL {
  const operations = sql.join(
    MCP_ADDRESS_OPERATIONS.map((operation) => sql`${operation}`),
    sql`, `,
  );
  const url = sql`(t.result ->> 'url')`;
  return sql`CASE
    WHEN t.operation IN (${operations}) AND ${url} IS NOT NULL
    THEN jsonb_set(to_jsonb(t), '{result,url}', coalesce(to_jsonb(lower(
      substring(${url} from '^[A-Za-z][A-Za-z0-9+.-]*://')
      || substring(${url} from '^[^:]+://(?:[^/?#\\\\]*@)?([^/?#\\\\@]+)')
    )), 'null'::jsonb))
    ELSE to_jsonb(t) END`;
}
