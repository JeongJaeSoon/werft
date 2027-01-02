import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ToolPermission } from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  captureWorkspaceMcpStart,
  createPostgresAgentWorkspaceMcpStore,
} from "../extensions/mcp/agent-workspace-mcp.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentMcpServerSettings,
  agentReleases,
  memberships,
  sessions,
  workspaceMcpServers,
} from "../schema.ts";
import {
  callGateway,
  callTool,
  type NotesWorker,
  workingOnNotes,
} from "../testing/assistant-calls.ts";
import { idOf } from "../testing/people.ts";
import { activatedRelease } from "../testing/spec-pins.ts";
import { sessionWorkspaceMcpOf } from "./workspace-mcp-egress.ts";

// A release may deny tools by itself. Until the agent's own row holds what it
// denies, those tools are blocked wherever the agent's permissions are read.

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
}, 60_000);
afterAll(() => client.close());

const BLOCKED = "does not allow this";

async function releaseOf({ sessionId }: NotesWorker): Promise<string> {
  const [row] = await db
    .select({ id: sessions.agentReleaseId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row?.id) throw new Error("no release");
  return row.id;
}

/** The release denies these from here on, as one made elsewhere would. */
async function denies(from: NotesWorker, over: object) {
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "UPDATE agent_releases SET policy_pins = policy_pins || $1::jsonb WHERE id = $2",
    [JSON.stringify(over), await releaseOf(from)],
  );
  await client.exec("SET session_replication_role = origin");
}
const perTool = (...tools: string[]) => ({
  tools: { per_tool: Object.fromEntries(tools.map((tool) => [tool, "deny"])) },
});

const call = (from: NotesWorker, tool: string) =>
  callTool(gateway, from, {
    tool,
    inputHash: approvalInputHash(`mcp__notes__${tool}`, {}),
    exchangeId: randomUUID(),
  });

/** What a session that takes its servers now is claimed with. */
async function claimed(from: NotesWorker): Promise<string[]> {
  const agentReleaseId = await releaseOf(from);
  const servers = await sessionWorkspaceMcpOf(db, {
    agentReleaseId,
    workspaceId: from.world.workspaceId,
    workspaceMcpStart: await captureWorkspaceMcpStart(
      db,
      agentReleaseId,
      false,
    ),
  });
  return servers.flatMap(({ tools }) => tools);
}

const store = () => createPostgresAgentWorkspaceMcpStore(db);
const shown = async ({ world }: NotesWorker) =>
  Object.fromEntries(
    ((await store().list(world.workspaceId, world.agentId)) ?? []).flatMap(
      ({ tools }) => tools.map(({ name, permission }) => [name, permission]),
    ),
  );
async function choose(
  { world, serverId, caller }: NotesWorker,
  permissions: Record<string, ToolPermission>,
  expected: Record<string, ToolPermission>,
) {
  const userId = idOf(caller);
  await db
    .update(memberships)
    .set({ role: "owner" })
    .where(eq(memberships.userId, userId));
  const { outcome } = await store().putTools({
    principal: caller,
    userId,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    serverId,
    permissions,
    expected,
  });
  return outcome;
}

test("[보안] a tool the release denies is in no list, and no call of it goes out, until a manager allows it", async () => {
  const agent = await workingOnNotes(db, gateway, "agent");
  expect(await call(agent, "keep")).toBe("granted");

  await denies(agent, perTool("mcp__notes__keep", "mcp__other__look"));
  expect(await claimed(agent)).toEqual(["mcp__notes__look"]);
  expect(await call(agent, "keep")).toContain(BLOCKED);
  expect(await call(agent, "look")).toBe("granted");
  expect(await shown(agent)).toEqual({ look: "allow", keep: "block" });

  // Another tool's value leaves it blocked, by the row from here on.
  expect(await choose(agent, { look: "ask" }, { look: "allow" })).toBe("saved");
  expect(await shown(agent)).toEqual({ look: "ask", keep: "block" });
  const [row] = await db
    .select()
    .from(agentMcpServerSettings)
    .where(eq(agentMcpServerSettings.serverId, agent.serverId));
  expect(row).toMatchObject({
    blockedTools: ["keep", "look"],
    askTools: ["look"],
    releaseDeniesHeld: [await releaseOf(agent)],
  });

  expect(await choose(agent, { keep: "allow" }, { keep: "block" })).toBe(
    "saved",
  );
  expect(await call(agent, "keep")).toBe("granted");
  expect((await claimed(agent)).sort()).toEqual([
    "mcp__notes__keep",
    "mcp__notes__look",
  ]);
}, 60_000);

test("[보안] a session still on that release goes without it, once the agent is on another", async () => {
  const agent = await workingOnNotes(db, gateway, "agent");
  const release = await releaseOf(agent);
  const [made] = await db
    .select({ policyPins: agentReleases.policyPins })
    .from(agentReleases)
    .where(eq(agentReleases.id, release));
  await denies(agent, perTool("mcp__notes__keep"));
  await activatedRelease(db, release, {}, made);
  expect(await shown(agent)).toEqual({ look: "allow", keep: "allow" });
  expect(await claimed(agent)).toEqual(["mcp__notes__look"]);
  expect(await call(agent, "keep")).toContain(BLOCKED);
}, 60_000);

test("[보안] a tool it denies is not asked about instead", async () => {
  const agent = await workingOnNotes(db, gateway, "agent", {
    agentAsks: ["look"],
  });
  await denies(agent, perTool("mcp__notes__look"));
  expect(await call(agent, "look")).toContain(BLOCKED);
  expect(await shown(agent)).toEqual({ look: "block", keep: "allow" });
}, 60_000);

test("[보안] a server it denies whole keeps every tool blocked but the one a manager allows", async () => {
  const agent = await workingOnNotes(db, gateway, "agent");
  await denies(agent, perTool("mcp__notes__*"));
  expect(await claimed(agent)).toEqual([]);
  for (const tool of ["look", "keep"]) {
    expect(await call(agent, tool)).toContain(BLOCKED);
  }
  expect(await choose(agent, { look: "allow" }, { look: "block" })).toBe(
    "saved",
  );
  expect(await shown(agent)).toEqual({ look: "allow", keep: "block" });
  expect(await call(agent, "look")).toBe("granted");
  expect(await call(agent, "keep")).toContain(BLOCKED);

  // One the server lists later too, which the workspace allows.
  await db
    .update(workspaceMcpServers)
    .set({
      toolDefault: "allow_all",
      toolChoices: {},
      tools: ["look", "keep", "later"].map((name) => ({
        name,
        description: null,
      })),
    })
    .where(eq(workspaceMcpServers.id, agent.serverId));
  expect(await shown(agent)).toEqual({
    look: "allow",
    keep: "block",
    later: "block",
  });
  expect(await claimed(agent)).toEqual(["mcp__notes__look"]);
  expect(await call(agent, "later")).toContain(BLOCKED);

  expect(await choose(agent, { later: "ask" }, { later: "block" })).toBe(
    "saved",
  );
  expect(await choose(agent, { look: "block" }, { look: "allow" })).toBe(
    "saved",
  );
  expect(await shown(agent)).toEqual({
    look: "block",
    keep: "block",
    later: "ask",
  });
}, 60_000);
