import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { GOOGLE_DRIVE_MCP, MCP_TOOL_PREFIX } from "@werft-ai/contracts";
import { mcpToolDenied, workspaceMcpToolPermission } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/pglite";
import { NO_MCP_SERVERS } from "./access-control/narrowed-mcp-servers.ts";
import { releaseMcpOf } from "./agents/index.ts";
import {
  agentToolRulesOf,
  listedTo,
  toolRulesOf,
} from "./extensions/mcp/tool-rules.ts";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  migrationsThrough,
  migrationsWhere,
} from "./testing/migrations-through.ts";
import { activatedRelease, makeFixtureRelease } from "./testing/spec-pins.ts";

/**
 * An installation of the release before, with its MCP tools let through or
 * kept back in every way that release had, and what each agent may call of
 * each list before the upgrade and after it.
 */

const TAG = "20270101220116_mcp_tool_permissions";
const folders: string[] = [];
const kept = (folder: string) => {
  folders.push(folder);
  return folder;
};

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const ada = randomUUID();
const bo = randomUUID();
const person = randomUUID();

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await migrate(db, {
    migrationsFolder: kept(
      migrationsThrough(NO_MCP_SERVERS, { exclusive: true }),
    ),
  });
}, 60_000);

afterAll(async () => {
  await client.close();
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const upgrade = () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
const refusal = async (upgrading: Promise<void>) =>
  upgrading.then(
    () => "",
    (error: Error) => error.message,
  );
const migrationCount = async () =>
  (
    await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations",
    )
  ).rows[0]?.n;

const servers = Object.fromEntries(
  ["open", "open_", "narrow", "personal", "unread", "shut", "drive"].map(
    (name) => [name, randomUUID()],
  ),
) as Record<string, string>;

async function seed() {
  const release = await makeFixtureRelease(db, {
    workspaceId,
    agentId: await agent(ada, "ada"),
  });
  await activatedRelease(
    db,
    release,
    {},
    {
      policyPins: {
        tools: {
          default: { builtin: "allow", mcp: "ask" },
          per_tool: {
            Bash: "deny",
            mcp__open__create: "deny",
            mcp__open__report: "ask",
            mcp__open__blocked: "ask",
            // Of `open` and of `open_`, by what each lists.
            mcp__open___read: "deny",
            mcp__narrow__look: "allow",
            mcp__narrow__gone: "deny",
            "mcp__shut__*": "deny",
            mcp__nowhere__tool: "deny",
          },
        },
      },
      runtimeConfigSnapshot: { mcp_deny: ["mcp__narrow__peek"] },
    },
  );
  await agent(bo, "bo");

  const row = async (
    name: string,
    values: Partial<typeof schema.workspaceMcpServers.$inferInsert> = {},
  ) => {
    const readAt = new Date();
    await db.insert(schema.workspaceMcpServers).values({
      id: servers[name] as string,
      workspaceId,
      name,
      url: `https://${name.replace("_", "-two")}.example.com/mcp`,
      authKind: "none",
      toolDefault: "allow_all",
      toolsReadAt: readAt,
      toolsHintsReadAt: readAt,
      ...values,
    });
  };
  const tools = (...names: string[]) =>
    names.map((name) => ({ name, description: null }));
  await row("open", {
    tools: tools("search", "create", "later", "drop", "blocked", "_read"),
    toolsReadOnly: ["search", "drop", "_read"],
    toolsOff: { later: "new" },
    toolChoices: { drop: "block", search: "allow", unknown: "block" },
  });
  await row("open_", { tools: tools("read"), toolsReadOnly: ["read"] });
  await row("narrow", {
    toolDefault: "read_only",
    tools: tools("look", "peek", "write"),
    toolsReadOnly: ["look", "peek"],
  });
  await row("personal", { tools: tools("shared") });
  await row("unread", { toolsReadAt: null, toolsHintsReadAt: null });
  await row("shut", { tools: tools("any") });
  await row("drive", { url: GOOGLE_DRIVE_MCP.url, tools: tools("create") });

  const list = (
    server: string,
    subject: string,
    names: Record<string, boolean>,
    over: object = {},
  ) =>
    db.insert(schema.workspaceMcpConnections).values({
      serverId: servers[server] as string,
      subject,
      authKind: "bearer",
      state: "active",
      connectedAt: new Date(),
      generation: 1,
      toolList: {
        tools: Object.entries(names).map(([name, readOnly]) => ({
          name,
          description: null,
          readOnly,
        })),
        unlistable: null,
        skipped: 0,
        incomplete: null,
        generation: 1,
        readAt: new Date().toISOString(),
        ...over,
      },
    });
  await list(
    "open",
    `agent:${ada}`,
    { search: true, later: false, report: false, kept_off: false },
    { on: ["later"], off: { kept_off: "new" } },
  );
  await list("open", `user:${person}`, { create: false, later: false });
  await list("personal", `user:${person}`, { mine: false });

  const setting = (
    agentId: string,
    server: string,
    values: Partial<typeof schema.agentMcpServerSettings.$inferInsert>,
  ) =>
    db.insert(schema.agentMcpServerSettings).values({
      agentId,
      workspaceId,
      serverId: servers[server] as string,
      ...values,
    });
  await setting(ada, "open", {
    blockedTools: ["blocked"],
    blockedByUserId: person,
    blockedAt: new Date(),
  });
  await setting(bo, "narrow", { state: "off", stateAt: new Date() });
}

async function agent(id: string, name: string) {
  await client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id, status)
     VALUES ($1, $2, $3, $3, gen_random_uuid(), 'active')`,
    [id, workspaceId, name],
  );
  return id;
}

/**
 * What the one rule says of every tool, by agent, server and list. Before the
 * upgrade the settings file's own say comes on top.
 */
async function answers(withFile: boolean) {
  const rows = await db.select().from(schema.workspaceMcpServers);
  const connections = await db.select().from(schema.workspaceMcpConnections);
  const settings = await db.select().from(schema.agentMcpServerSettings);
  const found: Record<string, string> = {};
  for (const agentId of [ada, bo]) {
    const [active] = (
      await client.query<{ id: string | null }>(
        "SELECT active_release_id AS id FROM agents WHERE id = $1",
        [agentId],
      )
    ).rows;
    const file = active?.id ? await releaseMcpOf(db, active.id) : null;
    const denied = withFile ? (file?.deny ?? []) : [];
    for (const server of rows) {
      const own = settings.find(
        (row) => row.agentId === agentId && row.serverId === server.id,
      );
      const lists = [
        { whose: "workspace", row: server },
        ...connections
          .filter((row) => row.serverId === server.id)
          .map((row) => ({
            whose: row.subject.split(":")[0] as string,
            row: listedTo(server, row),
          })),
      ];
      for (const { whose, row } of lists) {
        for (const { name } of row.tools) {
          const key = `${agentId === ada ? "ada" : "bo"} ${whose} ${server.name}/${name}`;
          const shut =
            own?.state === "off" ||
            mcpToolDenied(
              denied,
              server.name,
              `${MCP_TOOL_PREFIX}${server.name}__${name}`,
            );
          found[key] = shut
            ? "block"
            : workspaceMcpToolPermission(toolRulesOf(row), name, {
                blocked: own?.blockedTools ?? [],
                asks: own?.askTools ?? [],
              }).value;
        }
      }
    }
  }
  return found;
}

describe("caller limits that narrow MCP servers", () => {
  const sales = randomUUID();
  const limit = (
    agentId: string,
    kind: string,
    target: { team?: string; channel?: string },
    mcp: string[] | null,
  ) =>
    client.query(
      `INSERT INTO agent_caller_limits (agent_id, workspace_id, target_kind, team_id, channel_id, mcp_servers)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        agentId,
        workspaceId,
        kind,
        target.team ?? null,
        target.channel ?? null,
        mcp,
      ],
    );

  beforeAll(async () => {
    // The rows these name are not what is under test.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'Acme')",
      [workspaceId],
    );
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'Sales')",
      [sales, workspaceId],
    );
    await seed();
    await client.exec("SET session_replication_role = origin");
  });

  test("stop the upgrade before anything changes, each named with what to do instead", async () => {
    await client.exec("SET session_replication_role = replica");
    await limit(ada, "team", { team: sales }, ["open", "narrow"]);
    await client.exec("SET session_replication_role = origin");
    const at = await migrationCount();
    const one = await refusal(upgrade());
    expect(one).toStartWith("Refusing to migrate, nothing was changed: ");
    expect(one).toContain(
      `agent "ada" (${ada}) leaves the team "Sales" only open, narrow`,
    );
    expect(one).toContain("make an agent for each team");

    await client.exec("SET session_replication_role = replica");
    await limit(ada, "channel", { channel: "C0SALES" }, []);
    await limit(bo, "workspace", {}, ["open"]);
    // One that narrows something else alone is no reason to stop.
    await limit(bo, "channel", { channel: "C0OTHER" }, null);
    await client.exec("SET session_replication_role = origin");
    const many = await refusal(upgrade());
    expect(many).toContain("3 still do");
    expect(many).toContain(
      `agent "ada" (${ada}) leaves the channel "C0SALES" only no MCP server`,
    );
    expect(many).toContain(
      `agent "bo" (${bo}) leaves the whole workspace only open`,
    );
    expect(many).not.toContain("C0OTHER");
    expect(await migrationCount()).toBe(at);

    await client.query("UPDATE agent_caller_limits SET mcp_servers = NULL");
  });
});

describe("the move to one value for each tool", () => {
  let before: Record<string, string>;
  let after: Record<string, string>;

  test("stops with nothing changed when a blocked tool would open", async () => {
    before = await answers(true);
    const at = await migrationCount();
    const rows = () =>
      client
        .query("SELECT * FROM workspace_mcp_servers ORDER BY id")
        .then((result) => result.rows);
    const was = await rows();
    for (const [loosens, named] of [
      [
        `UPDATE "workspace_mcp_servers" SET "tool_choices" = "tool_choices" - 'drop'`,
        "- drop of open, for the workspace's connection",
      ],
      [
        `UPDATE "agent_mcp_server_settings" SET "blocked_tools" = '{}', "ask_tools" = '{}'`,
        `- create of open, for the agent ${ada}`,
      ],
      [
        `UPDATE "agent_mcp_server_settings" SET "state" = 'on', "state_at" = now()`,
        `- look of narrow, for the agent ${bo}`,
      ],
      [
        `UPDATE "workspace_mcp_servers" SET "tools_off" = '{}'`,
        "- a tool of open, for a person's connection",
      ],
    ] as const) {
      const folder = kept(migrationsWhere(() => true));
      const file = join(folder, `${TAG}.sql`);
      const text = readFileSync(file, "utf8");
      const broken = text.replace(
        "DO $$",
        () => `${loosens};--> statement-breakpoint\nDO $$`,
      );
      expect(broken).not.toBe(text);
      writeFileSync(file, broken);
      const said = await refusal(migrate(db, { migrationsFolder: folder }));
      expect(said).toContain("blocked MCP tools would open");
      expect(said).toContain(named);
      expect(await migrationCount()).toBe(at);
      expect(await rows()).toEqual(was);
    }
  }, 60_000);

  test("keeps every answer, but for the tools the settings file asks about", async () => {
    await upgrade();
    after = await answers(false);
    expect(after).toEqual({
      ...before,
      "ada agent open/report": "ask",
    });
    // Every way of each is among them.
    expect(before).toMatchObject({
      "ada workspace open/search": "allow",
      "ada workspace open/create": "block",
      "bo workspace open/create": "allow",
      "bo workspace open/drop": "block",
      "bo workspace open/later": "block",
      "ada agent open/later": "allow",
      "ada agent open/kept_off": "block",
      "ada workspace open/blocked": "block",
      "ada workspace open/_read": "block",
      "ada workspace open_/read": "block",
      "bo workspace open_/read": "allow",
      "ada workspace narrow/look": "allow",
      "ada workspace narrow/peek": "block",
      "bo workspace narrow/look": "block",
      "ada workspace shut/any": "block",
      "bo workspace shut/any": "allow",
      "bo user open/create": "allow",
      "bo user personal/mine": "allow",
      "bo workspace drive/create": "allow",
    });
  }, 60_000);

  test("writes each value out by tool, and names no tool of a person's own", async () => {
    const rows = await db
      .select({
        name: schema.workspaceMcpServers.name,
        start: schema.workspaceMcpServers.toolDefault,
        words: schema.workspaceMcpServers.toolChoices,
      })
      .from(schema.workspaceMcpServers);
    expect(
      Object.fromEntries(
        rows.map(({ name, start, words }) => [name, [start, words]]),
      ),
    ).toEqual({
      open: [
        "read_only",
        {
          search: "allow",
          create: "allow",
          later: "allow",
          blocked: "allow",
          report: "allow",
          _read: "allow",
          drop: "block",
          unknown: "block",
        },
      ],
      open_: ["read_only", { read: "allow" }],
      narrow: ["read_only", {}],
      personal: ["allow_all", { shared: "allow" }],
      unread: ["read_only", {}],
      shut: ["read_only", { any: "allow" }],
      drive: ["allow_all", {}],
    });
  });

  test("moves what the settings file said to the agent's own row, for the release before to read as blocked", async () => {
    const rows = await client.query(
      `SELECT s.name, m.state, m.blocked_tools, m.ask_tools, m.blocked_by_user_id, o.blocked AS before_blocked,
         EXISTS (SELECT 1 FROM agent_workspace_mcp_servers_off f WHERE f.agent_id = m.agent_id AND f.server_id = m.server_id) AS before_off
       FROM agent_mcp_server_settings m
       JOIN workspace_mcp_servers s ON s.id = m.server_id
       LEFT JOIN agent_workspace_mcp_server_tools o ON o.agent_id = m.agent_id AND o.server_id = m.server_id
       WHERE m.agent_id = $1 ORDER BY s.name`,
      [ada],
    );
    const row = (
      name: string,
      state: string | null,
      blocked: string[],
      asks: string[],
      by: string | null = null,
    ) => ({
      name,
      state,
      blocked_tools: blocked,
      ask_tools: asks,
      blocked_by_user_id: by,
      before_blocked: blocked.length > 0 ? blocked : null,
      before_off: state === "off",
    });
    expect(rows.rows).toEqual([
      row("narrow", null, ["gone", "peek"], []),
      row(
        "open",
        null,
        ["_read", "blocked", "create", "report"],
        ["report"],
        person,
      ),
      row("open_", null, ["read"], []),
      row("shut", "off", [], []),
    ]);
  });

  test("is read by the two releases before as blocked wherever a tool is not allowed, whatever word keeps it", async () => {
    await client.query(
      `UPDATE workspace_mcp_servers SET tool_choices = tool_choices || '{"search": "ask"}' WHERE id = $1`,
      [servers.open],
    );
    // The rule those releases judged every call by; v0.8.0 knew no `off`.
    const earlier = (
      rules: ReturnType<typeof toolRulesOf>,
      tool: string,
      blocked: readonly string[],
      knowsOff: boolean,
    ) => {
      if (blocked.includes(tool)) return false;
      if (knowsOff && rules.off.includes(tool)) return false;
      const choice = rules.choices[tool];
      if (choice !== undefined) return choice === "allow";
      return rules.toolDefault === "allow_all" || rules.readOnly.includes(tool);
    };
    const now = await answers(false);
    expect(now["bo workspace open/search"]).toBe("ask");
    const rows = await db.select().from(schema.workspaceMcpServers);
    const settings = await db.select().from(schema.agentMcpServerSettings);
    let kept = 0;
    for (const server of rows) {
      const rules = toolRulesOf(server);
      for (const { name } of server.tools) {
        for (const agentId of [ada, bo]) {
          const own = settings.find(
            (row) => row.agentId === agentId && row.serverId === server.id,
          );
          const key = `${agentId === ada ? "ada" : "bo"} workspace ${server.name}/${name}`;
          if (own?.state === "off" || now[key] === "allow") continue;
          const blocked = own?.blockedTools ?? [];
          expect([key, earlier(rules, name, blocked, true)]).toEqual([
            key,
            false,
          ]);
          if (!rules.off.includes(name)) {
            expect([key, earlier(rules, name, blocked, false)]).toEqual([
              key,
              false,
            ]);
          }
          kept++;
        }
      }
    }
    expect(kept).toBeGreaterThan(8);
  });

  test("[보안] a server registered later keeps blocked what the settings file blocks under its name, and a manager's later word on a moved one stands", async () => {
    const nowhere = randomUUID();
    await client.exec("SET session_replication_role = replica");
    const readAt = new Date();
    await db.insert(schema.workspaceMcpServers).values({
      id: nowhere,
      workspaceId,
      name: "nowhere",
      url: "https://nowhere.example.com/mcp",
      authKind: "none",
      toolDefault: "allow_all",
      tools: ["tool", "other"].map((name) => ({ name, description: null })),
      toolsReadAt: readAt,
      toolsHintsReadAt: readAt,
    });
    await client.query(
      "UPDATE agent_mcp_server_settings SET blocked_tools = '{}' WHERE agent_id = $1 AND server_id = $2",
      [ada, servers.narrow],
    );
    await client.exec("SET session_replication_role = origin");
    const narrow = servers.narrow as string;
    const rules = await agentToolRulesOf(db, ada, [nowhere, narrow]);
    expect(rules.get(nowhere)?.blocked).toEqual(["tool"]);
    expect(rules.get(narrow)?.blocked).toEqual([]);
    expect((await agentToolRulesOf(db, bo, [nowhere])).size).toBe(0);
  });

  test("leaves no limit that names an MCP server", async () => {
    await expect(
      client.query("UPDATE agent_caller_limits SET mcp_servers = '{open}'"),
    ).rejects.toThrow("agent_caller_limits_mcp_servers_check");
  });
});
