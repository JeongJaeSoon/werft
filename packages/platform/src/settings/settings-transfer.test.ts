import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  apiConnectionFileSchema,
  defineSettings,
  egressFileSchema,
  GOOGLE_DRIVE_MCP,
  mcpServerFileSchema,
} from "@werft-ai/contracts";
import { z } from "zod";
import {
  catalogConnectionsSchema,
  sessionCatalogConfigSchema,
} from "../catalog/index.ts";
import type { SettingsNow } from "./ports/settings-transfer-store.ts";
import {
  type JudgedAddresses,
  planSettingsTransfer,
  readSettingsFile,
  settingsFileOf,
  settingsTodoOf,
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
  refused: new Map(),
  holds: () => true,
  ...over,
});
const planned = (
  document: Record<string, unknown>,
  here: SettingsNow = now(),
  allows: (action: string) => boolean = () => true,
  judged: JudgedAddresses = new Map(),
) =>
  planSettingsTransfer(
    readSettingsFile({ version: 2, ...document }, DEFINITIONS),
    here,
    judged,
    DEFINITIONS,
    allows,
  );

const mcp = (url: string) => ({
  url,
  auth_kind: "bearer",
  accepted_auth_kinds: ["bearer"],
});

const repository = (url: string) => ({
  url,
  branch: "main",
  auth: { kind: "github_app", app_id: 1, installation_id: 2, stored: true },
});

describe("a settings file's plan", () => {
  test("a plan and a refusal tell an address without what a query can hide", () => {
    const hidden = randomUUID();
    const url = new URL("https://api.example.com/v1");
    url.searchParams.set("key", hidden);
    const { plan, writes } = planned({ mcp_servers: { docs: mcp(url.href) } });
    // An MCP server's address may hold a query, which a person enters here.
    expect(writes.lists.get("mcp_servers")).toEqual([
      expect.objectContaining({
        entry: expect.objectContaining({ url: "https://api.example.com/v1?" }),
      }),
    ]);
    expect(plan.add).toEqual([
      expect.objectContaining({
        address: "https://api.example.com/v1",
        need: "address",
      }),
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

  test("an MCP server's query is in no file, and does not tell two servers apart", () => {
    const hidden = randomUUID();
    const whole = `https://mcp.example.com/mcp?key=${hidden}`;
    const here = now({
      lists: new Map([
        [
          "mcp_servers",
          [{ id: "docs", entry: mcp(whole), active: true, need: null }],
        ],
      ]),
    });
    const document = settingsFileOf(here, DEFINITIONS, () => true);
    expect(document.mcp_servers).toEqual({
      docs: mcp("https://mcp.example.com/mcp?"),
    });
    for (const url of [
      "https://mcp.example.com/mcp?",
      "https://mcp.example.com/mcp?key=other",
      "https://mcp.example.com/mcp",
    ]) {
      const { plan } = planned({ mcp_servers: { docs: mcp(url) } }, here);
      expect([plan.keep.length, plan.leave]).toEqual([1, []]);
    }
  });

  test("an entry is told with what it lets through beyond the defaults", () => {
    const rules = {
      methods: ["GET", "POST"],
      path_patterns: ["^/v1/charges"],
    };
    const { plan } = planned(
      {
        mcp_servers: {
          all: {
            ...mcp(GOOGLE_DRIVE_MCP.url),
            tools: { remove: "allow" },
          },
          narrowed: {
            ...mcp(GOOGLE_DRIVE_MCP.url),
            tool_default: "read_only",
            tools: { remove: "allow" },
          },
          some: {
            ...mcp("https://b.example.com/mcp"),
            tool_default: "allow_all",
            tools: {
              remove: "allow",
              add: "allow",
              read: "block",
              open: "ask",
            },
          },
          none: {
            ...mcp("https://c.example.com/mcp"),
            tools: { read: "block" },
          },
        },
        api_connections: {
          Pay: {
            hosts: [{ host: "pay.example.com", port: 443 }],
            fields: [
              {
                field_no: 1,
                env_name: "PAY",
                placement: "bearer",
                param_name: null,
                fake_prefix: "",
                fake_length: null,
              },
            ],
            ...rules,
          },
        },
        repositories: {
          inside: repository("https://git.example.com/a/inside.git"),
          outside: repository("https://git.example.com/a/outside.git"),
        },
      },
      now(),
      () => true,
      new Map([
        ["repositories:inside", { network: "private" }],
        ["repositories:outside", { network: "public" }],
      ]),
    );
    expect(
      Object.fromEntries(
        plan.add.map(({ id, notes, value }) => [id, { notes, value }]),
      ),
    ).toEqual({
      all: { notes: ["all_tools"], value: { allowed_tools: [] } },
      narrowed: {
        notes: ["more_tools"],
        value: { allowed_tools: ["remove"] },
      },
      some: {
        notes: ["more_tools"],
        value: { allowed_tools: ["add", "remove"] },
      },
      none: { notes: [], value: { allowed_tools: [] } },
      Pay: { notes: [], value: rules },
      inside: { notes: ["private_address"], value: undefined },
      outside: { notes: [], value: undefined },
    });
  });

  test("an API connection is taken only with a place a key is attached in", () => {
    const planWith = (placement: string, param_name: string | null) =>
      planned({
        api_connections: {
          Pay: {
            hosts: [{ host: "pay.example.com", port: 443 }],
            fields: [
              {
                field_no: 1,
                env_name: "PAY",
                placement,
                param_name,
                fake_prefix: "",
                fake_length: null,
              },
            ],
          },
        },
      });
    for (const [placement, name] of [
      ["bearer", null],
      ["header", "x-pay-key"],
    ] as const) {
      expect(planWith(placement, name).plan.add).toHaveLength(1);
    }
    for (const [placement, name] of [
      ["bearer", "x-pay-key"],
      ["header", null],
      ["header", "host"],
      ["query", "key"],
      ["basic_password", null],
    ] as const) {
      expect(() => planWith(placement, name)).toThrow(
        "api_connections.Pay.fields",
      );
    }
  });

  test("a repository tells the API address its App signs in at, in every part of the plan and while it waits", () => {
    const at = (api_base?: string, url = "https://github.com/acme/app") => {
      const one = repository(url);
      return api_base === undefined
        ? one
        : { ...one, auth: { ...one.auth, api_base } };
    };
    const other = "https://api.example.net/api/v3";
    const inside = "http://10.0.0.5/api/v3";
    const file = {
      repositories: {
        usual: at(),
        spelled: at("https://api.github.com"),
        other: at(other),
        inside: at(inside),
        resolved: at("https://ghe.example.org/api/v3"),
        elsewhere: at(undefined, "https://git.example.com/acme/app"),
        kept: at(other),
        clash: at(inside),
      },
    };
    const entries = readSettingsFile(
      { version: 2, ...file },
      DEFINITIONS,
    ).lists.get("repositories");
    const row = (id: string, from = id) => ({
      id,
      entry: entries?.get(from),
      active: true,
      need: "private_key" as const,
    });
    const here = now({
      lists: new Map([["repositories", [row("kept"), row("clash", "usual")]]]),
    });
    const judged: JudgedAddresses = new Map([
      ["repositories.api:resolved", { network: "private" }],
    ]);
    const told = (lines: readonly { id: string; api_address?: unknown }[]) =>
      Object.fromEntries(lines.map(({ id, api_address }) => [id, api_address]));
    const outside = { address: other, network: "public" };
    const within = { address: inside, network: "private" };

    const { plan } = planned(file, here, () => true, judged);
    expect(told(plan.add)).toEqual({
      usual: undefined,
      spelled: undefined,
      other: outside,
      inside: within,
      resolved: {
        address: "https://ghe.example.org/api/v3",
        network: "private",
      },
      elsewhere: { address: "https://api.github.com", network: "public" },
    });
    expect(told(plan.keep)).toEqual({ kept: outside });
    expect(told(plan.leave)).toEqual({ clash: within });
    const refused = planned(file, here, () => false, judged).plan;
    expect(told(refused.leave)).toMatchObject({
      other: outside,
      inside: within,
    });
    expect(
      told(
        settingsTodoOf(
          now({ lists: new Map([["repositories", [row("inside")]]]) }),
          new Map(),
          DEFINITIONS,
          () => true,
        ),
      ),
    ).toEqual({ inside: within });
  });

  // A field added to an entry stops here until it is decided whether calls go
  // where it says, and so whether the plan has to tell it.
  test("every field of an entry that says where calls go is known", () => {
    const pathsOf = (schema: unknown, at = ""): string[] => {
      const node = schema as Record<string, unknown>;
      const under = (name: string) => (at === "" ? name : `${at}.${name}`);
      const inner: [string, unknown][] = [
        ...((node.anyOf ?? node.oneOf ?? []) as unknown[]).map(
          (one): [string, unknown] => [at, one],
        ),
        ...Object.entries((node.properties ?? {}) as object).map(
          ([name, one]): [string, unknown] => [under(name), one],
        ),
      ];
      if (node.items) inner.push([`${at}[]`, node.items]);
      if (typeof node.additionalProperties === "object")
        inner.push([under("*"), node.additionalProperties]);
      return inner.length === 0
        ? [at]
        : inner.flatMap(([path, one]) => pathsOf(one, path));
    };
    const known = {
      connections: {
        schema: catalogConnectionsSchema,
        reached: ["*.endpoint"],
        rest: ["*.auth.kind", "*.auth.stored", "*.billing", "*.kind"],
      },
      repositories: {
        schema: sessionCatalogConfigSchema,
        reached: ["repositories.*.auth.api_base", "repositories.*.url"],
        rest: [
          "repositories.*.auth.app_id",
          "repositories.*.auth.installation_id",
          "repositories.*.auth.kind",
          "repositories.*.auth.stored",
          "repositories.*.branch",
        ],
      },
      mcp_servers: {
        schema: mcpServerFileSchema,
        reached: ["url"],
        rest: [
          "accepted_auth_kinds[]",
          "auth_kind",
          "connection_layers[]",
          "default_install",
          "tool_default",
          "tools.*",
        ],
      },
      api_connections: {
        schema: apiConnectionFileSchema,
        reached: ["hosts[].host", "hosts[].port"],
        rest: [
          "fields[].env_name",
          "fields[].fake_length",
          "fields[].fake_prefix",
          "fields[].field_no",
          "fields[].param_name",
          "fields[].placement",
          "methods[]",
          "path_patterns[]",
        ],
      },
      egress: {
        schema: egressFileSchema,
        reached: ["host", "port"],
        rest: ["kind", "methods[]", "path_patterns[]"],
      },
    };
    expect(Object.keys(known).sort()).toEqual(
      anyTransferLists.map(([id]) => id as string).sort(),
    );
    for (const { schema, reached, rest } of Object.values(known)) {
      const paths = pathsOf(z.toJSONSchema(schema, { io: "input" }));
      expect([...new Set(paths)].sort()).toEqual([...reached, ...rest].sort());
    }
  });

  test("an entry of a list the person may not change is left out", () => {
    const file = { mcp_servers: { docs: mcp("https://mcp.example.com/mcp") } };
    for (const [here, allows] of [
      [now({ holds: () => false }), () => true],
      [now(), () => false],
    ] as const) {
      const { plan, writes } = planned(file, here, allows);
      expect(plan.add).toEqual([]);
      expect(plan.leave).toEqual([
        expect.objectContaining({ id: "docs", reason: "not_allowed" }),
      ]);
      expect(writes.lists.get("mcp_servers")).toEqual([]);
    }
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

  test("the digest changes with a part of the file the plan does not tell", () => {
    const servers = (default_install: boolean) => ({
      mcp_servers: {
        docs: { ...mcp("https://mcp.example.com/mcp"), default_install },
      },
    });
    const { digest: one, ...told } = planned(servers(true)).plan;
    const { digest: other, ...same } = planned(servers(false)).plan;
    expect(same).toEqual(told);
    expect(other).not.toBe(one);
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
