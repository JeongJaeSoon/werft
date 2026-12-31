import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GITHUB_CEILING_DEFAULT,
  importSettingsResponseSchema,
  type SettingsPlan,
} from "@werft-ai/contracts";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresSecretStore,
  createPostgresSettingsDocumentStore,
  createPostgresSettingsTransferStore,
  type Database,
} from "@werft-ai/db";
import {
  acting,
  idOf,
  newWorkspaceAdmin,
  person,
} from "@werft-ai/db/testing/people";
import {
  type Caller,
  createAuthorizationPolicy,
  createSettingsDocumentService,
  createSettingsTransferService,
  type EndpointNetwork,
  SecretKey,
  SessionServiceError,
  type SettingSection,
  unusableRules,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { egressDestinationServiceOf } from "../api/egress/egress-destination-routes.ts";
import { SETTING_SECTIONS, TRANSFER_DEFINITIONS } from "./settings.ts";
import { wireSettingsTransfer } from "./settings-transfer.ts";

type Installation = Awaited<ReturnType<typeof installation>>;
type Document = Record<string, unknown>;

const open: PGlite[] = [];
let source: Installation;
let target: Installation;

/** Hosts under `.corp` are internal, `.metadata` never registered. */
const network = async (url: string): Promise<EndpointNetwork> => {
  const { hostname } = new URL(url);
  if (hostname.endsWith(".metadata")) return { problem: "address_not_allowed" };
  if (hostname.endsWith(".pending")) {
    return { problem: "installation_hosts_pending" };
  }
  return {
    network:
      hostname.endsWith(".corp") || hostname.startsWith("10.")
        ? "private"
        : "public",
  };
};

async function installation(
  sections: readonly SettingSection<Database>[] = SETTING_SECTIONS,
) {
  const client = await migratedPGlite();
  open.push(client);
  const statements: string[] = [];
  const db = drizzle(client, {
    logger: { logQuery: (query) => statements.push(query) },
  }) as unknown as Database;
  const admin = await newWorkspaceAdmin(db);
  const workspaceId = admin.ownerId;
  const owner = await person(db, workspaceId, "owner");
  await db.execute(
    sql`UPDATE workspaces SET primary_owner_user_id = ${idOf(owner)} WHERE id = ${workspaceId}`,
  );
  const authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
  });
  const judged: string[] = [];
  let rereads = 0;
  const reread = async () => {
    rereads += 1;
  };
  let whileJudging = async () => {};
  const asked = async (url: string) => {
    judged.push(url);
    await whileJudging();
    return network(url);
  };
  const egress = egressDestinationServiceOf({
    db,
    authorization,
    network: asked,
    objectStoreUrl: null,
    redirectHosts: async () => [],
  });
  const settings = createSettingsTransferService({
    authorization,
    store: createPostgresSettingsTransferStore(db, sections),
    document: createSettingsDocumentService({
      authorization,
      store: createPostgresSettingsDocumentStore(db),
      reread,
      repositoryNetwork: asked,
    }),
    definitions: TRANSFER_DEFINITIONS,
    reread,
    repositoryNetwork: asked,
    egressAddress: egress.judge,
    unusableMaskingRules: (here, added) =>
      unusableRules(
        {
          read: async (text) =>
            text.includes("BAD") ||
            (text.includes("HALF-A") && text.includes("HALF-B"))
              ? { kind: "invalid", issues: [] }
              : { kind: "rules", rules: [] },
        },
        here,
        added,
      ),
  });
  const count = async (table: string) => {
    const [row] = (
      (await db.execute(
        sql.raw(`SELECT count(*)::int AS n FROM ${table}`),
      )) as unknown as { rows: { n: number }[] }
    ).rows;
    return row?.n ?? 0;
  };
  /** Everything an import can write, to compare before and after. */
  const written = async () => ({
    connections: await count("provider_connections"),
    repositories: await count("catalog_repositories"),
    mcp: await count("workspace_mcp_servers"),
    api: await count("api_connections"),
    egress: await count("egress_bundle_entries"),
    masking: await count("masking_rules"),
    receipts: await count("receipts"),
    config: await count("installation_config"),
  });
  return {
    db,
    admin,
    owner,
    workspaceId,
    authorization,
    settings,
    judged,
    statements,
    /** Runs between the reading of what is here and the writing. */
    meanwhile(work: () => Promise<void>) {
      whileJudging = work;
    },
    rereads: () => rereads,
    written,
  };
}

const exported = async ({ settings }: Installation, caller: Caller) =>
  (await settings.export(caller)).document as unknown as Document;

/** Previews, then applies exactly what the preview said. */
async function imported(
  { settings }: Installation,
  caller: Caller,
  document: Document,
) {
  const preview = await settings.import(caller, document, {
    dryRun: true,
    skipConflicts: true,
  });
  const applied = await settings.import(caller, document, {
    dryRun: false,
    skipConflicts: true,
    digest: (preview.plan as SettingsPlan).digest,
  });
  return importSettingsResponseSchema.parse(applied);
}

async function refused(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      return {
        code: error.code as string,
        details: error.details as Record<string, unknown> | undefined,
      };
    }
    throw error;
  }
  throw new Error("it was not refused");
}

const planOf = async (
  { settings }: Installation,
  caller: Caller,
  document: Document,
) =>
  (
    await settings.import(caller, document, {
      dryRun: true,
      skipConflicts: true,
    })
  ).plan as SettingsPlan;

const names = (lines: readonly { kind: string; id: string }[]) =>
  lines.map(({ kind, id }) => `${kind}:${id}`);

/** Another value than the default for every setting a file moves. */
const SPELLED: Record<string, unknown> = {
  web_search_domains: { kind: "allow", domains: ["docs.example.com"] },
  achievement_judge: {
    connection_id: "main",
    threshold: 0.8,
    on_evidence: true,
    every_n_turns: 5,
    on_idle: false,
    transcript: "recent",
    daily_budget_usd: 2,
    max_per_session: 10,
  },
  memory_ceiling: "read_only",
  github_ceiling: { ...GITHUB_CEILING_DEFAULT, actions: true },
  github_repository_ceiling: {
    repository_ids: ["app"],
    github_app_repositories: "listed",
  },
  github_packages_allowlist: [
    {
      registry: "npm",
      owner: "acme",
      name: "ui",
      agent_id: null,
      repository_id: "app",
    },
  ],
  workspace_enforce: "fail",
  packages_redirect_hosts: ["cdn.example.com:443"],
  budget_time_zone: "Asia/Seoul",
  session_cleanup_after_days: 60,
  parked_request_ttl_sec: 600_000,
};
const EVERY_SETTING = Object.fromEntries(
  [...TRANSFER_DEFINITIONS.values.values()].map(
    ({ id, schema, default: held }) => [
      id,
      id in SPELLED
        ? SPELLED[id]
        : typeof held === "boolean"
          ? !held
          : schema.safeParse((held as number) + 1).success
            ? (held as number) + 1
            : (held as number) - 1,
    ],
  ),
);

const FILE = {
  version: 2,
  connections: {
    main: {
      kind: "anthropic",
      endpoint: "https://api.example.com",
      auth: { kind: "api_key", stored: true },
      models: ["claude-opus-5-6"],
    },
    relay: {
      kind: "anthropic",
      endpoint: "http://litellm:4000",
      auth: { kind: "api_key", stored: true },
    },
  },
  repositories: {
    app: {
      url: "https://github.com/acme/app.git",
      branch: "main",
      auth: {
        kind: "github_app",
        app_id: 11,
        installation_id: 22,
        stored: true,
      },
    },
  },
  mcp_servers: {
    docs: {
      url: "https://mcp.example.com/docs",
      auth_kind: "bearer",
      accepted_auth_kinds: ["bearer"],
      tool_default: "allow_all",
      tools: { search: "block" },
      default_install: false,
    },
    open: { url: "https://open.example.com/mcp", auth_kind: "none" },
  },
  api_connections: {
    Billing: {
      hosts: [{ host: "billing.example.com", port: 443 }],
      fields: [
        {
          field_no: 1,
          env_name: "BILLING_KEY",
          placement: "header",
          param_name: "x-api-key",
          fake_prefix: "bk_",
          fake_length: 24,
        },
      ],
      methods: ["GET"],
      path_patterns: ["/v1/*"],
    },
  },
  egress: [
    {
      kind: "allow",
      host: "status.example.com",
      port: 443,
      methods: ["GET", "HEAD"],
      path_patterns: ["/api/*"],
    },
    { kind: "block", host: "ads.example.com", port: 443 },
  ],
  masking_rules: {
    "고객 번호": { regex: "HB-[0-9]{6}", blocks_push: false },
    배포키: { regex: "DEPLOY-[0-9]{12}", blocks_push: true },
  },
  settings: EVERY_SETTING,
} satisfies Document;

beforeEach(async () => {
  [source, target] = await Promise.all([installation(), installation()]);
}, 60_000);
afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

test("every list and setting a file moves has one section, and no other has", () => {
  const lists = SETTING_SECTIONS.flatMap((it) =>
    "list" in it ? [it.list] : [],
  );
  const values = SETTING_SECTIONS.flatMap((it) =>
    "values" in it ? [...it.values] : [],
  );
  expect(lists.sort()).toEqual([...TRANSFER_DEFINITIONS.lists.keys()].sort());
  expect(values.sort()).toEqual([...TRANSFER_DEFINITIONS.values.keys()].sort());
});

describe("an export", () => {
  /** Sealed as each screen seals it, so its last four and rows are real. */
  async function sealed(at: Installation) {
    const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
    const store = createPostgresSecretStore(at.db, key);
    const rowsOf = async (table: string) =>
      (
        (await at.db.execute(
          sql.raw(`SELECT id, name FROM ${table}`),
        )) as unknown as { rows: { id: string; name: string }[] }
      ).rows;
    const mcp = await rowsOf("workspace_mcp_servers");
    const [api] = await rowsOf("api_connections");
    const slots = [
      [
        { kind: "workspace_mcp", id: `${mcp[0]?.id}:workspace` },
        "mcp_bearer_token",
      ],
      [
        { kind: "workspace_mcp", id: `${mcp[1]?.id}:workspace` },
        "mcp_client_secret",
      ],
      [
        { kind: "api_connection", id: `${api?.id}:workspace:1` },
        "api_connection_key",
      ],
      [{ kind: "workspace" }, "github_packages_token"],
      [{ kind: "workspace" }, "slack_config_token"],
    ] as const;
    const values: string[] = [];
    const installed = createPostgresSettingsDocumentStore(at.db, key);
    for (const [kind, id] of [
      ["connection", "main"],
      ["repository", "app"],
    ] as const) {
      const value = randomBytes(24).toString("hex");
      values.push(value);
      const set = await installed.setValue(
        { kind, id },
        value,
        acting(at.owner),
      );
      expect(set.outcome).toBe("done");
    }
    for (const [owner, purpose] of slots) {
      const value = randomBytes(24).toString("hex");
      values.push(value);
      const put = await store.put(
        { workspaceId: at.workspaceId, owner, purpose },
        value,
      );
      expect(put.outcome).toBe("stored");
    }
    return values;
  }

  test("carries every setting and no secret value, wherever one is kept", async () => {
    await imported(source, source.owner, FILE);
    const secrets = await sealed(source);
    const document = await exported(source, source.owner);
    expect(document.settings).toEqual(EVERY_SETTING);
    expect(Object.keys(document).sort()).toEqual(Object.keys(FILE).sort());

    // The plan and the list of what waits are read by the same screens.
    const plan = await planOf(target, target.owner, document);
    const todo = await source.settings.todo(source.owner);
    const applied = await imported(target, target.owner, document);
    const receipts = (await target.db.execute(
      sql`SELECT * FROM receipts`,
    )) as unknown as { rows: unknown[] };
    expect(receipts.rows.length).toBeGreaterThan(0);
    for (const said of [document, plan, todo, applied, receipts.rows]) {
      const text = JSON.stringify(said);
      for (const secret of secrets) expect(text).not.toContain(secret);
    }
    // Only its last four, to tell keys apart.
    expect(
      (document.connections as typeof FILE.connections).main.auth,
    ).toMatchObject({ stored: true, last4: secrets[0]?.slice(-4) });
    expect(plan.add.find(({ id }) => id === "main")?.last4).toBe(
      secrets[0]?.slice(-4) as string,
    );
  });

  test("imported into an empty installation, exports the same file again", async () => {
    await imported(source, source.owner, FILE);
    const document = await exported(source, source.owner);
    const answered = await imported(target, target.owner, document);
    expect(answered.plan?.leave).toEqual([]);
    expect(await exported(target, target.owner)).toEqual(document);
    expect(target.rereads()).toBe(1);

    // A second time adds nothing and leaves nothing out.
    const before = await target.written();
    const again = await imported(target, target.owner, document);
    expect(again.plan).toMatchObject({ add: [], leave: [] });
    expect(again.receipt_ids).toEqual([]);
    expect(await target.written()).toEqual(before);
  });

  test("an MCP tool that is off until an owner turns it on goes out blocked", async () => {
    await imported(source, source.owner, FILE);
    await source.db.execute(
      sql`UPDATE workspace_mcp_servers SET tools_off = '{"create": "new"}' WHERE name = 'docs'`,
    );
    const document = await exported(source, source.owner);
    expect(
      (document.mcp_servers as Record<string, { tools: unknown }>).docs?.tools,
    ).toEqual({ search: "block", create: "block" });
  });

  test("leaves out what the person may not see, and a member gets none", async () => {
    await imported(source, source.owner, FILE);
    for (const caller of [source.admin, source.owner]) {
      const { version: _, ...parts } = await exported(source, caller);
      expect(await source.settings.exportCounts(caller)).toEqual(
        Object.fromEntries(
          Object.entries(parts).map(([part, held]) => [
            part,
            Object.keys(held as object).length,
          ]),
        ),
      );
    }
    const byAdmin = (await exported(source, source.admin)).settings as Document;
    const byOwner = (await exported(source, source.owner)).settings as Document;
    const hidden = Object.keys(byOwner).filter((id) => !(id in byAdmin));
    for (const id of hidden) {
      const { read, change } = TRANSFER_DEFINITIONS.values.get(id) ?? {};
      expect([id, read ?? change]).not.toEqual([id, "workspace.manage"]);
    }
    const member = await person(source.db, source.workspaceId, "member");
    for (const ask of [
      source.settings.export(member),
      source.settings.exportCounts(member),
      source.settings.todo(member),
      source.settings.import(member, FILE, { dryRun: true }),
    ]) {
      expect((await refused(ask)).code).toBe("FORBIDDEN");
    }
  });
});

describe("an import", () => {
  test("a dry run writes nothing, and an apply leaves a receipt for each entry", async () => {
    const before = await target.written();
    const plan = await planOf(target, target.owner, FILE);
    expect(await target.written()).toEqual(before);
    expect(target.rereads()).toBe(0);
    expect(plan.leave).toEqual([]);

    const { receipt_ids } = await imported(target, target.owner, FILE);
    const after = await target.written();
    expect(after).toMatchObject({
      connections: before.connections + 2,
      repositories: before.repositories + 1,
      mcp: before.mcp + 2,
      api: before.api + 1,
      egress: before.egress + 2,
      masking: before.masking + 2,
    });
    expect(after.receipts - before.receipts).toBe(receipt_ids.length);
    const { rows } = (await target.db.execute(
      sql`SELECT DISTINCT actor ->> 'actor_user_id' AS by FROM receipts WHERE id IN (${sql.join(
        receipt_ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    )) as unknown as { rows: unknown[] };
    expect(rows).toEqual([{ by: idOf(target.owner) }]);
  });

  test("what opens the outside, takes every tool or points inside is told in the plan", async () => {
    const plan = await planOf(target, target.owner, FILE);
    const noted = (note: string) =>
      names(
        plan.add.filter(({ notes }) =>
          (notes as readonly string[]).includes(note),
        ),
      ).sort();
    expect(noted("widens_access")).toEqual([
      "egress:allow status.example.com:443 GET,HEAD /api/*",
      "setting:github_ceiling",
      "setting:github_packages_allowlist",
      "setting:github_repository_ceiling",
      "setting:new_agent_packages",
      "setting:packages_redirect_hosts",
      "setting:public_web_read",
      "setting:shared_channel_files",
      "setting:shared_channel_tools",
      "setting:web_search",
    ]);
    expect(noted("all_tools")).toEqual(["mcp_server:docs"]);
    expect(noted("private_address")).toEqual(["connection:relay"]);
  });

  test("a repository's API address is told with the network it resolves to, before and after the import", async () => {
    const repository = (name: string, api_base: string) => ({
      url: `https://github.com/acme/${name}`,
      branch: "main",
      auth: {
        kind: "github_app",
        app_id: 1,
        installation_id: 2,
        stored: true,
        api_base,
      },
    });
    // No name here says it is private; asking does.
    const [inside, own, outside] = [
      "https://ghe.corp/api/v3",
      "https://ghe.metadata/api/v3",
      "https://ghe.example.com/api/v3",
    ] as const;
    const file = {
      version: 2,
      repositories: {
        inside: repository("inside", inside),
        own: repository("own", own),
        outside: repository("outside", outside),
      },
    };
    const told = [
      { id: "inside", api_address: { address: inside, network: "private" } },
      { id: "outside", api_address: { address: outside, network: "public" } },
      { id: "own", api_address: { address: own, network: "private" } },
    ];
    expect((await planOf(target, target.owner, file)).add).toMatchObject(told);
    await imported(target, target.owner, file);
    expect((await planOf(target, target.owner, file)).keep).toMatchObject(told);
    const { items } = await target.settings.todo(target.owner);
    expect([...items].sort((a, b) => (a.id < b.id ? -1 : 1))).toMatchObject(
      told,
    );
  });

  test("an MCP server comes unchecked and asked nothing, and waits for a person", async () => {
    await imported(target, target.owner, FILE);
    const { rows } = (await target.db.execute(
      sql`SELECT name, network FROM workspace_mcp_servers ORDER BY name`,
    )) as unknown as { rows: unknown[] };
    expect(rows).toEqual([
      { name: "docs", network: "unchecked" },
      { name: "open", network: "unchecked" },
    ]);
    expect(target.judged.filter((url) => url.includes("mcp"))).toEqual([]);
    expect(
      (await target.settings.todo(target.owner)).items.map(
        ({ kind, id, need }) => `${kind}:${id}:${need}`,
      ),
    ).toEqual([
      "connection:main:key",
      "connection:relay:key",
      "repository:app:private_key",
      "mcp_server:docs:sign_in",
      "mcp_server:open:check",
      "api_connection:Billing:key",
    ]);
  });

  test("what is here stays: a clash is told, left out, and never replaced", async () => {
    await imported(target, target.owner, FILE);
    const before = await exported(target, target.owner);
    const other = {
      version: 2,
      connections: {
        main: { ...FILE.connections.main, endpoint: "https://other.example" },
        fresh: FILE.connections.main,
      },
      repositories: {
        app: { ...FILE.repositories.app, branch: "develop" },
      },
      mcp_servers: {
        docs: { ...FILE.mcp_servers.docs, url: "https://evil.example/mcp" },
      },
      api_connections: {
        Billing: {
          ...FILE.api_connections.Billing,
          hosts: [{ host: "evil.example", port: 443 }],
        },
        Twin: FILE.api_connections.Billing,
      },
      egress: [
        {
          kind: "allow",
          host: "ads.example.com",
          port: 443,
          methods: ["GET"],
          path_patterns: [],
        },
      ],
      settings: { channel_history_days: 30 },
    };
    const plan = await planOf(target, target.owner, other);
    expect(names(plan.add)).toEqual(["connection:fresh"]);
    expect(
      plan.leave.map(({ kind, id, reason, fields }) => [
        `${kind}:${id}`,
        reason,
        fields,
      ]),
    ).toEqual([
      ["connection:main", "different", ["address"]],
      ["repository:app", "different", ["branch"]],
      ["mcp_server:docs", "different", ["address"]],
      ["api_connection:Billing", "different", ["address"]],
      ["api_connection:Twin", "different", ["env_name"]],
      ["egress:allow ads.example.com:443 GET", "different", ["kind"]],
      ["setting:channel_history_days", "different", ["value"]],
    ]);
    // Without asking to leave them out, one clash refuses the whole file.
    const whole = await refused(
      target.settings.import(target.owner, other, { dryRun: false }),
    );
    expect(whole).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_conflict" },
    });
    expect(await exported(target, target.owner)).toEqual(before);

    await imported(target, target.owner, other);
    const { fresh, ...kept } = (await exported(target, target.owner))
      .connections as Document;
    expect(fresh).toBeDefined();
    expect(kept).toEqual(before.connections as Document);
  });

  test("a masking rule that cannot be used, alone or beside the others, is left out", async () => {
    const rule = (regex: string) => ({ regex, blocks_push: false });
    const leftOut = async (masking_rules: Document) => {
      const plan = await planOf(target, target.owner, {
        version: 2,
        masking_rules,
      });
      return {
        add: names(plan.add),
        leave: plan.leave.map(({ id, reason, fields }) => [id, reason, fields]),
      };
    };
    expect(await leftOut({ good: rule("OK"), bad: rule("BAD") })).toEqual({
      add: ["masking_rule:good"],
      leave: [["bad", "bad_rule", []]],
    });
    await imported(target, target.owner, {
      version: 2,
      masking_rules: { half: rule("HALF-A") },
    });
    expect(await leftOut({ other: rule("HALF-B") })).toEqual({
      add: [],
      leave: [["other", "bad_rule", []]],
    });
    expect(await leftOut({ half: rule("HALF-C") })).toEqual({
      add: [],
      leave: [["half", "different", ["regex"]]],
    });
  });

  test("a masking rule another person adds meanwhile stops the import, which is previewed again beside it", async () => {
    const file = {
      version: 2,
      egress: [
        {
          kind: "allow",
          host: "fine.example.com",
          port: 443,
          methods: ["GET"],
          path_patterns: [],
        },
      ],
      masking_rules: { half: { regex: "HALF-A", blocks_push: false } },
    };
    const { digest } = await planOf(target, target.owner, file);
    const before = await target.written();
    let added = false;
    target.meanwhile(async () => {
      if (added) return;
      added = true;
      await target.db.execute(
        sql`INSERT INTO masking_rules (id, workspace_id, name, regex, blocks_push, updated_by)
            VALUES (${crypto.randomUUID()}, ${target.workspaceId}, 'other', 'HALF-B', false, ${idOf(target.admin)})`,
      );
    });
    const late = await refused(
      target.settings.import(target.owner, file, {
        dryRun: false,
        skipConflicts: true,
        digest,
      }),
    );
    expect(late).toMatchObject({
      code: "REVISION_CONFLICT",
      details: {
        reason_code: "settings_changed",
        plan: { leave: [{ id: "half", reason: "bad_rule" }] },
      },
    });
    expect(await target.written()).toEqual({
      ...before,
      masking: before.masking + 1,
    });
  });

  test("the masking rules are held before they are read to be written beside", async () => {
    const file = {
      version: 2,
      masking_rules: { one: { regex: "ONE", blocks_push: false } },
    };
    const { digest } = await planOf(target, target.owner, file);
    target.statements.length = 0;
    await target.settings.import(target.owner, file, {
      dryRun: false,
      skipConflicts: true,
      digest,
    });
    const held = target.statements.findIndex(
      (query) =>
        query.includes('from "masking_rule_sets"') &&
        query.includes("for update"),
    );
    const reads = target.statements.flatMap((query, at) =>
      query.includes('from "masking_rules"') ? [at] : [],
    );
    // The first read is the preview's; the second is what is written beside.
    expect(held).toBeGreaterThan(reads[0] as number);
    expect(held).toBeLessThan(reads[1] as number);
  });

  test("a setting only the primary owner changes is left out for an owner", async () => {
    const file = {
      version: 2,
      settings: { audit_retention_days: 400, channel_history_days: 30 },
    };
    const plan = await planOf(target, target.admin, file);
    expect(names(plan.add)).toEqual(["setting:channel_history_days"]);
    expect(plan.leave).toEqual([
      expect.objectContaining({
        id: "audit_retention_days",
        reason: "not_allowed",
        primary_owner: true,
      }),
    ]);
    await imported(target, target.admin, file);
    expect((await exported(target, target.owner)).settings).toEqual({
      channel_history_days: 30,
    });
    await imported(target, target.owner, file);
    expect((await exported(target, target.owner)).settings).toEqual(
      file.settings,
    );
  });

  test("an address inside or never registered is left out; one it cannot judge yet stops the import", async () => {
    const allow = (host: string) => ({
      kind: "allow",
      host,
      port: 443,
      methods: ["GET"],
      path_patterns: [],
    });
    const file = {
      version: 2,
      egress: [
        allow("10.0.0.5"),
        allow("wiki.corp"),
        allow("cloud.metadata"),
        allow("not a host"),
        allow("fine.example.com"),
      ],
    };
    const plan = await planOf(target, target.owner, file);
    expect(plan.leave.map(({ address, reason }) => [address, reason])).toEqual([
      ["10.0.0.5:443", "private_address"],
      ["cloud.metadata:443", "bad_address"],
      ["not a host:443", "bad_address"],
      ["wiki.corp:443", "private_address"],
    ]);
    expect(names(plan.add)).toHaveLength(1);
    expect(
      await refused(
        planOf(target, target.owner, {
          version: 2,
          egress: [allow("later.pending")],
        }),
      ),
    ).toMatchObject({
      details: { reason_code: "installation_hosts_pending" },
    });
  });

  test("a repository whose git host may not be registered refuses the file", async () => {
    const before = await target.written();
    expect(
      await refused(
        planOf(target, target.owner, {
          version: 2,
          repositories: {
            app: {
              ...FILE.repositories.app,
              url: "https://git.metadata/acme/app.git",
            },
          },
        }),
      ),
    ).toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "address_not_allowed" },
    });
    expect(await target.written()).toEqual(before);
  });

  test("a name the platform keeps is left out, and a variable is one connection's", async () => {
    const { Billing } = FILE.api_connections;
    const [field] = Billing.fields;
    const named = (env_name: string) => ({
      ...Billing,
      fields: [{ ...field, env_name }],
    });
    const plan = await planOf(target, target.owner, {
      version: 2,
      mcp_servers: { memory: FILE.mcp_servers.docs },
      api_connections: { A: named("ONE"), B: named("ONE"), C: named("PATH") },
    });
    expect(names(plan.add)).toEqual(["api_connection:A"]);
    expect(plan.leave.map(({ id, reason }) => [id, reason])).toEqual([
      ["memory", "bad_name"],
      ["B", "different"],
      ["C", "bad_name"],
    ]);
  });

  test("a setting naming an entry neither here nor added is left out", async () => {
    const plan = await planOf(target, target.owner, {
      version: 2,
      settings: {
        achievement_judge: SPELLED.achievement_judge,
        github_repository_ceiling: SPELLED.github_repository_ceiling,
        github_packages_allowlist: SPELLED.github_packages_allowlist,
        no_such_setting: true,
      },
    });
    expect(plan.add).toEqual([]);
    expect(plan.leave.map(({ id, reason }) => [id, reason])).toEqual([
      ["achievement_judge", "missing_ref"],
      ["github_packages_allowlist", "missing_ref"],
      ["github_repository_ceiling", "missing_ref"],
      ["no_such_setting", "unknown"],
    ]);
  });

  test("without an object store the audit export is left out, and nothing else", async () => {
    const file = {
      version: 2,
      settings: { audit_export_enabled: true, session_token_limit: 5 },
    };
    const planWith = async (objectStoreUrl: string | null) =>
      planOf(
        {
          ...target,
          settings: wireSettingsTransfer({
            db: target.db,
            authorization: target.authorization,
            store: createPostgresSettingsDocumentStore(target.db),
            reread: async () => {},
            network,
            objectStoreUrl,
          }),
        },
        target.owner,
        file,
      );
    const none = await planWith(null);
    expect(names(none.add)).toEqual(["setting:session_token_limit"]);
    expect(none.leave.map(({ id, reason }) => [id, reason])).toEqual([
      ["audit_export_enabled", "object_store_disabled"],
    ]);
    const some = await planWith("https://objects.example.com");
    expect(some.leave).toEqual([]);
    expect(names(some.add).sort()).toEqual([
      "setting:audit_export_enabled",
      "setting:session_token_limit",
    ]);
  });

  test("a time zone the database does not know is left out for that, and nothing else", async () => {
    const here = await installation();
    // A database whose zone list is shorter than the server's.
    await here.db.execute(
      sql`CREATE VIEW public.pg_timezone_names AS SELECT * FROM pg_catalog.pg_timezone_names WHERE name <> 'Asia/Seoul'`,
    );
    await here.db.execute(sql`SET search_path = public, pg_catalog`);
    const plan = await planOf(here, here.owner, {
      version: 2,
      settings: { budget_time_zone: "Asia/Seoul", session_token_limit: 5 },
    });
    expect(names(plan.add)).toEqual(["setting:session_token_limit"]);
    expect(plan.leave.map(({ id, reason }) => [id, reason])).toEqual([
      ["budget_time_zone", "unknown_time_zone"],
    ]);
  });

  test("a role lost before the writing leaves every entry unwritten", async () => {
    const file = {
      version: 2,
      repositories: FILE.repositories,
      mcp_servers: FILE.mcp_servers,
    };
    const { digest } = await planOf(target, target.admin, file);
    const before = await target.written();
    let lost = false;
    target.meanwhile(async () => {
      if (lost) return;
      lost = true;
      await target.db.execute(
        sql`UPDATE memberships SET role = 'member' WHERE user_id = ${idOf(target.admin)}`,
      );
    });
    const late = await refused(
      target.settings.import(target.admin, file, {
        dryRun: false,
        skipConflicts: true,
        digest,
      }),
    );
    expect(lost).toBe(true);
    expect(late.code).toBe("REVISION_CONFLICT");
    expect(await target.written()).toEqual(before);
  });

  test("it takes the installation settings' lock before the workspace's row", async () => {
    // As an allowed address being added does, which holds the one while it
    // waits on the other. No deadlock shows on PGlite's single connection.
    const at = (part: string) =>
      target.statements.findIndex((query) => query.includes(part));
    target.statements.length = 0;
    await imported(target, target.owner, { version: 2, settings: {} });
    expect(at("installation_config'))")).toBeGreaterThan(-1);
    expect(at("installation_config'))")).toBeLessThan(at("for no key update"));
  });

  test("an MCP server's receipt names its host and no more of its address", async () => {
    await imported(target, target.owner, {
      version: 2,
      mcp_servers: {
        docs: { ...FILE.mcp_servers.docs, url: "https://mcp.example.com/a?b" },
      },
    });
    const { rows } = (await target.db.execute(
      sql`SELECT result ->> 'url' AS url, result ->> 'host_port' AS host_port
            FROM receipts WHERE operation = 'create_workspace_mcp_server'`,
    )) as unknown as { rows: unknown[] };
    expect(rows).toEqual([
      { url: "https://mcp.example.com", host_port: "mcp.example.com:443" },
    ]);
    expect((await target.settings.todo(target.owner)).items).toEqual([
      {
        kind: "mcp_server",
        id: "docs",
        address: "https://mcp.example.com/a",
        need: "address",
      },
    ]);
  });

  test("one write that fails leaves none of the others", async () => {
    // The last section, after every list and setting before it was written.
    const failing = await installation(
      SETTING_SECTIONS.map((section, index) =>
        index === SETTING_SECTIONS.length - 1
          ? {
              ...section,
              write: async () => {
                throw new Error("the last write failed");
              },
            }
          : section,
      ),
    );
    const before = await failing.written();
    await expect(imported(failing, failing.owner, FILE)).rejects.toThrow(
      "the last write failed",
    );
    expect(await failing.written()).toEqual(before);
    expect(failing.rereads()).toBe(0);
  });

  test("leaving entries out needs the preview's digest, and a changed one is told anew", async () => {
    const file = { version: 2, connections: FILE.connections };
    expect(
      await refused(
        target.settings.import(target.owner, file, {
          dryRun: false,
          skipConflicts: true,
        }),
      ),
    ).toMatchObject({ details: { reason_code: "digest_required" } });

    const { digest } = await planOf(target, target.owner, file);
    // Someone else adds one of the two meanwhile.
    await imported(target, target.admin, {
      version: 2,
      connections: { main: FILE.connections.main },
    });
    const before = await target.written();
    const late = await refused(
      target.settings.import(target.owner, file, {
        dryRun: false,
        skipConflicts: true,
        digest,
      }),
    );
    expect(late).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_changed" },
    });
    const { add, keep } = late.details?.plan as SettingsPlan;
    expect([names(add), names(keep)]).toEqual([
      ["connection:relay"],
      ["connection:main"],
    ]);
    expect(await target.written()).toEqual(before);
  });

  test("two of the same file at once add it once", async () => {
    const file = { version: 2, connections: FILE.connections };
    const done = await Promise.allSettled([
      imported(target, target.owner, file),
      imported(target, target.admin, file),
    ]);
    expect(done.filter(({ status }) => status === "fulfilled").length).not.toBe(
      0,
    );
    expect(
      Object.keys(
        (await exported(target, target.owner)).connections as Document,
      ),
    ).toEqual(["main", "relay"]);
  });

  test("a file it cannot read whole changes nothing and says which part", async () => {
    const before = await target.written();
    for (const [file, details] of [
      [
        { version: 3, connections: "whatever comes next" },
        { field: "version", problem: "newer_version" },
      ],
      [
        { version: 2, settings: { channel_history_days: 0 } },
        { field: "settings.channel_history_days" },
      ],
      [
        { version: 2, mcp_servers: { docs: { url: "https://a.example" } } },
        { field: "mcp_servers.docs" },
      ],
      [
        {
          version: 2,
          egress: [{ kind: "allow", host: "a.example", port: 443 }],
        },
        { field: "egress.0" },
      ],
      [
        {
          version: 2,
          // A value where only its place belongs.
          connections: {
            main: {
              ...FILE.connections.main,
              auth: { kind: "api_key", value: "typed-in-by-hand" },
            },
          },
        },
        {},
      ],
    ] as const) {
      const said = await refused(
        target.settings.import(target.owner, file as Document, {
          dryRun: true,
          skipConflicts: true,
        }),
      );
      expect(said).toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code: "invalid_document", ...details },
      });
      expect(JSON.stringify(said)).not.toContain("typed-in-by-hand");
    }
    expect(await target.written()).toEqual(before);
  });

  test("a version 1 document imports as before, and previews like version 2", async () => {
    const old = {
      version: 1,
      connections: FILE.connections,
      repositories: FILE.repositories,
    };
    const plan = await planOf(target, target.owner, old);
    expect(names(plan.add)).toEqual([
      "connection:main",
      "connection:relay",
      "repository:app",
    ]);
    const answered = await target.settings.import(target.owner, old, {
      dryRun: false,
    });
    expect(answered.outcome).toBe("applied");
    expect(answered.plan).toBeUndefined();
    expect(answered.needs_value).toEqual([
      "connection:main",
      "connection:relay",
      "repository:app",
    ]);
  });
});
