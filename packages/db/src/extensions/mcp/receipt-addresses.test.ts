import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../../schema.ts";
import { receipts } from "../../schema.ts";
import {
  pickAuditExportBundle,
  startAuditExport,
} from "../../sessions/audit-exports.ts";
import { receiptReadFromRow } from "../../sessions/receipt-reads.ts";
import { mcpAddressInReceipt } from "./receipt-addresses.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await startAuditExport(db);
});

afterAll(async () => {
  await client.close();
});

const OWNER = crypto.randomUUID();

/** The receipt's result as the API reads it and as the audit export prints it. */
async function shown(operation: string, result: unknown) {
  const id = crypto.randomUUID();
  await db.insert(receipts).values({
    id,
    ownerId: OWNER,
    operation,
    targetRef: {
      resource: { kind: "workspace", id: OWNER },
      workspace_id: OWNER,
    },
    result,
    status: "succeeded",
  });
  const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
  if (row === undefined) throw new Error("no receipt");
  const bundle = await pickAuditExportBundle(db, {
    table: "receipts",
    settledForMs: 0,
    maxRows: 1000,
    maxBytes: 1024 * 1024,
  });
  const line = bundle?.rows.find((picked) => picked.id === id)?.line;
  if (line === undefined) throw new Error("the receipt was not exported");
  return {
    stored: row.result,
    api: receiptReadFromRow(row).result,
    exported: JSON.parse(line).row.result,
  };
}

describe("an MCP server's address in a receipt", () => {
  test.each([
    [
      "https://MCP.example.com/v1/mcp?team=a",
      "https://mcp.example.com",
      "mcp.example.com:443",
    ],
    [
      "https://mcp.example.com:8443/v1/mcp",
      "https://mcp.example.com:8443",
      "mcp.example.com:8443",
    ],
    ["http://mcp.lan/mcp", "http://mcp.lan", "mcp.lan:80"],
    [
      "https://someone:word@mcp.example.com/mcp",
      "https://mcp.example.com",
      "mcp.example.com:443",
    ],
  ])("is written as its server: %s", (url, server, hostPort) => {
    expect(mcpAddressInReceipt(url)).toEqual({
      url: server,
      host_port: hostPort,
    });
  });

  test.each([
    ["https://MCP.example.com/v1/mcp?team=a", "https://mcp.example.com"],
    [
      "https://mcp.example.com:8443/v1?next=//x@y",
      "https://mcp.example.com:8443",
    ],
    ["https://mcp.example.com?team=a", "https://mcp.example.com"],
    ["https://mcp.example.com#part", "https://mcp.example.com"],
    ["https://someone:word@mcp.example.com/mcp", "https://mcp.example.com"],
    ["https://some@one:word@mcp.example.com/mcp", "https://mcp.example.com"],
    ["https://mcp.example.com\\v1@part", "https://mcp.example.com"],
    ["http://[fd00::1]:8080/mcp", "http://[fd00::1]:8080"],
    ["https://mcp.example.com", "https://mcp.example.com"],
    ["no address/part", null],
  ])("is read and exported as its server: %s", async (url, server) => {
    const result = { server_id: "s", name: "n", url };
    const { stored, api, exported } = await shown(
      "create_workspace_mcp_server",
      result,
    );
    expect(api).toEqual({ ...result, url: server });
    expect(exported).toEqual({ ...result, url: server });
    // Reading changes nothing.
    expect(stored).toEqual(result);
  });

  test.each([
    "delete_workspace_mcp_server",
    "import_mcp_server",
    "create_mcp_server",
  ])("is its server alone in %s too", async (operation) => {
    const { api, exported } = await shown(operation, {
      url: "https://mcp.example.com/v1/mcp",
    });
    expect(api).toEqual({ url: "https://mcp.example.com" });
    expect(exported).toEqual({ url: "https://mcp.example.com" });
  });

  test("is not made up where the receipt has none, and another operation's url stays", async () => {
    for (const [operation, result] of [
      ["delete_workspace_mcp_server", { server_id: "s", name: "n" }],
      ["create_workspace_mcp_server", null],
      ["add_repository", { url: "https://git.example.com/acme/app" }],
    ] as const) {
      const { api, exported } = await shown(operation, result);
      expect(api).toEqual(result);
      expect(exported).toEqual(result);
    }
  });
});
