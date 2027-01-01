import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { receipts } from "../../schema.ts";
import {
  pickAuditExportBundle,
  startAuditExport,
} from "../../sessions/audit-exports.ts";
import { receiptReadFromRow } from "../../sessions/receipt-reads.ts";
import { insertSystemReceipt } from "../../sessions/receipt-writes.ts";
import {
  mcpAddressInReceipt,
  repositoryAddressInReceipt,
} from "./receipt-addresses.ts";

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
      ["open_pull_request", { url: "https://git.example.com/a/b/pull/1#c" }],
    ] as const) {
      const { api, exported } = await shown(operation, result);
      expect(api).toEqual(result);
      expect(exported).toEqual(result);
    }
  });
});

test.each([
  { provider_id: "sso", kind: "google", members_unlinked: 2 },
  { provider_id: "sso", kind: "scim" },
])("a person's mail address is in neither: $kind", async (result) => {
  const address = `${crypto.randomUUID()}@example.invalid`;
  const kept = { ...result, account_email: address };
  for (const written of [result, kept]) {
    const read = await shown("connect_login_directory", written);
    expect(read).toEqual({ stored: written, api: result, exported: result });
  }
});

test("the account on GitHub that called an agent is kept, and is in neither", async () => {
  const result = { outcome: "answered", repository_id: "app", number: 7 };
  const kept = { ...result, github_user_id: 1234, github_login: "octocat" };
  expect(await shown("github_mention", kept)).toEqual({
    stored: kept,
    api: result,
    exported: result,
  });
  expect(await shown("github_mention", null)).toEqual({
    stored: null,
    api: null,
    exported: null,
  });
});

test("a receipt is written as it is shown, whichever store writes it", async () => {
  const id = crypto.randomUUID();
  await insertSystemReceipt(db as unknown as Database, {
    id,
    ownerId: OWNER,
    requestId: null,
    operation: "resolve_repository",
    targetRef: {
      resource: { kind: "workspace", id: OWNER },
      workspace_id: OWNER,
    },
    result: { url: "https://someone:word@git.example.com/acme/app?a=b" },
    status: "succeeded",
  });
  const [row] = await db.select().from(receipts).where(eq(receipts.id, id));
  expect(row?.result).toEqual({ url: "https://git.example.com/acme/app" });
});

test.each([
  "import_connection",
  "create_connection",
  "disable_connection",
  "enable_connection",
])(
  "a model connection's address in %s is read and exported as its server",
  async (operation) => {
    const result = {
      connection_id: "relay",
      endpoint: "https://someone:word@models.example.com:8443/team-a/v1?k=v",
      host_port: "models.example.com:8443",
    };
    const { stored, api, exported } = await shown(operation, result);
    const server = {
      ...result,
      endpoint: "https://models.example.com:8443",
    };
    expect(api).toEqual(server);
    expect(exported).toEqual(server);
    expect(stored).toEqual(result);
  },
);

describe("a repository's address in a receipt", () => {
  const CASES = [
    ["https://git.example.com/acme/app", "https://git.example.com/acme/app"],
    [
      "https://someone:word@git.example.com:8443/acme/app.git?a=b#part",
      "https://git.example.com:8443/acme/app.git",
    ],
    ["https://some@one:word@git.example.com/a", "https://git.example.com/a"],
    ["https://git.example.com/a@b/app#x@y", "https://git.example.com/a@b/app"],
    ["https://git.example.com?a=b", "https://git.example.com"],
    ["http://someone@[fd00::1]:8080/a", "http://[fd00::1]:8080/a"],
    ["git@git.example.com:acme/app.git", "git.example.com:acme/app.git"],
    // Cut at the `?`, what is left names no port.
    ["https://someone:wo?rd@git.example.com/a", null],
  ] as const;

  test.each(CASES)("is written with its path alone: %s", (url, kept) => {
    expect(repositoryAddressInReceipt(url)).toBe(kept);
  });

  test.each(CASES)("is read and exported so: %s", async (url, kept) => {
    const result = { repository_id: "r", url };
    const { stored, api, exported } = await shown("add_repository", result);
    expect(api).toEqual({ ...result, url: kept });
    expect(exported).toEqual({ ...result, url: kept });
    expect(stored).toEqual(result);
  });

  test.each([
    ["import_repository", "url"],
    ["resolve_repository", "url"],
    ["set_repository_branch", "url"],
    ["register_skill_repository", "url"],
    ["push", "remote_url"],
  ])("is so in %s too", async (operation, field) => {
    const { api, exported } = await shown(operation, {
      [field]: "https://someone:word@git.example.com/acme/app",
    });
    const kept = { [field]: "https://git.example.com/acme/app" };
    expect(api).toEqual(kept);
    expect(exported).toEqual(kept);
  });
});
