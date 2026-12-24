import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { defineSettings } from "@werft-ai/contracts";
import { z } from "zod";
import type { SettingsNow } from "./ports/settings-transfer-store.ts";
import {
  planSettingsTransfer,
  readSettingsFile,
  settingsFileOf,
  type TransferDefinitions,
} from "./settings-transfer.ts";
import { anyTransferLists } from "./settings-transfer-lists.ts";

const setting = {
  scope: "workspace",
  applies: "now",
  receipt: "set_web_search",
  store: "workspace_settings",
  move: { file: true },
} as const;
const SETTINGS = defineSettings({
  plain: {
    ...setting,
    change: "workspace.manage",
    schema: z.number(),
    default: 1,
  },
  watched: {
    ...setting,
    change: "session_cleanup.manage",
    read: "workspace.manage",
    schema: z.number(),
    default: 1,
  },
  partly: {
    ...setting,
    change: "workspace.manage",
    schema: z.array(z.string()),
    default: [] as string[],
    inFile: (names: readonly string[]) =>
      names.filter((name) => !name.startsWith("agent:")),
  },
});
const DEFINITIONS: TransferDefinitions = {
  lists: new Map(
    anyTransferLists.map(([id]) => [id, { change: "workspace.manage" }]),
  ),
  values: new Map(Object.entries(SETTINGS)),
};

const now = (over: Partial<SettingsNow> = {}): SettingsNow => ({
  lists: new Map(),
  values: new Map(),
  refused: new Set(),
  holds: () => true,
  ...over,
});
const planned = (
  document: Record<string, unknown>,
  here: SettingsNow = now(),
  allows: (action: string) => boolean = () => true,
) =>
  planSettingsTransfer(
    readSettingsFile({ version: 2, ...document }, DEFINITIONS),
    here,
    new Map(),
    DEFINITIONS,
    allows,
  );

const mcp = (url: string) => ({
  url,
  auth_kind: "bearer",
  accepted_auth_kinds: ["bearer"],
});

describe("a settings file's plan", () => {
  test("a plan and a refusal tell an address without what a query can hide", () => {
    const hidden = randomUUID();
    const url = new URL("https://api.example.com/v1");
    url.searchParams.set("key", hidden);
    const { plan, writes } = planned({ mcp_servers: { docs: mcp(url.href) } });
    // An MCP server's address may hold a query, and is taken whole.
    expect(writes.lists.get("mcp_servers")).toEqual([
      expect.objectContaining({
        entry: expect.objectContaining({ url: url.href }),
      }),
    ]);
    expect(plan.add.map(({ address }) => address)).toEqual([
      "https://api.example.com/v1",
    ]);
    expect(JSON.stringify(plan)).not.toContain(hidden);

    // A model connection's may not, as in the console.
    const relay = {
      kind: "anthropic",
      endpoint: url.href,
      auth: { kind: "api_key", stored: true },
    };
    let said = "";
    try {
      planned({ connections: { relay } });
    } catch (error) {
      said = String(error);
    }
    expect(said).toContain("connections.relay.endpoint");
    expect(said).not.toContain(hidden);
  });

  test("an entry turned off here is kept off, and an id with only its key left is taken", () => {
    const file = { mcp_servers: { docs: mcp("https://mcp.example.com/") } };
    const entry = readSettingsFile({ version: 2, ...file }, DEFINITIONS)
      .lists.get("mcp_servers")
      ?.get("docs");
    const held = (row: object) =>
      now({
        lists: new Map([
          [
            "mcp_servers",
            [{ id: "docs", entry, active: false, need: null, ...row }],
          ],
        ]),
      });
    expect(planned(file, held({})).plan.keep).toEqual([
      expect.objectContaining({ id: "docs", inactive: true }),
    ]);
    expect(planned(file, held({ entry: null })).plan.leave).toEqual([
      expect.objectContaining({ reason: "different", fields: ["key"] }),
    ]);
  });

  test("a right the transaction finds gone leaves out what the policy allowed", () => {
    const file = { settings: { plain: 2, watched: 3 } };
    const gone = now({ holds: (action) => action === "workspace.manage" });
    const { plan, writes } = planned(file, gone);
    expect(writes.values).toEqual(new Map([["plain", 2]]));
    // The value here is told, as the person may read it.
    expect(plan.leave).toEqual([
      expect.objectContaining({ id: "watched", reason: "not_allowed", now: 1 }),
    ]);
    const { plan: unread } = planned(file, now(), () => false);
    expect(unread.add).toEqual([]);
    expect(unread.leave).toHaveLength(2);
    for (const line of unread.leave) expect(line).not.toHaveProperty("now");
  });

  test("the part that names agents is neither written to a file nor read from one", () => {
    const here = now({ values: new Map([["partly", ["ui", "agent:7"]]]) });
    expect(settingsFileOf(here, DEFINITIONS, () => true).settings).toEqual({
      partly: ["ui"],
    });
    expect(planned({ settings: { partly: ["ui"] } }, here).plan.keep).toEqual([
      expect.objectContaining({ id: "partly" }),
    ]);
    expect(
      planned({ settings: { partly: ["ui", "agent:7"] } }).writes.values,
    ).toEqual(new Map([["partly", ["ui"]]]));
    // One that holds only agents' entries is not empty: it is not replaced.
    expect(
      planned(
        { settings: { partly: ["ui"] } },
        now({ values: new Map([["partly", ["agent:7"]]]) }),
      ).plan.leave,
    ).toEqual([expect.objectContaining({ reason: "different" })]);
  });

  test("a stored value this version cannot read is not exported, nor replaced", () => {
    const here = now({ values: new Map([["plain", "a later spelling"]]) });
    expect(settingsFileOf(here, DEFINITIONS, () => true).settings).toEqual({});
    expect(planned({ settings: { plain: 5 } }, here).plan.leave).toEqual([
      expect.objectContaining({ id: "plain", reason: "different" }),
    ]);
  });

  test("the digest changes with the file and with what is here", () => {
    const file = { settings: { plain: 2 } };
    const { digest } = planned(file).plan;
    expect(planned(file).plan.digest).toBe(digest);
    expect(planned({ settings: { plain: 3 } }).plan.digest).not.toBe(digest);
    expect(
      planned(file, now({ values: new Map([["plain", 9]]) })).plan.digest,
    ).not.toBe(digest);
  });
});
