import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWebSearchSetting } from "../access-control/workspace-settings.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberships, receipts, users, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresAgentWebSearchStore } from "./web-search.ts";

// The two stores that turn web search on or off: one agent's switch and the
// workspace's switch with its domain list. Each writes only for a manager of
// the workspace still in it, and each change leaves a receipt.

let pool: PGlite;
let db: Database;
const ws = crypto.randomUUID();
const other = crypto.randomUUID();
const adminId = crypto.randomUUID();
const keeperId = crypto.randomUUID();
let agentId: string;
let otherAgentId: string;

const principal = (role: WorkspaceRole = "owner") =>
  callerFor(
    {
      kind: "user",
      id: adminId,
      workspace_id: ws,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

const newAgent = async (workspaceId: string) => {
  const id = crypto.randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `agent-${id.slice(0, 8)}`,
    name: "agent",
  });
  return id;
};

const receiptsOf = async (operation: string) =>
  (
    await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.operation, operation))
  ).map((row) => row.result);

/** The owner leaves the workspace's managers: a member now. */
const demote = () =>
  db
    .update(memberships)
    .set({ role: "member" })
    .where(
      and(eq(memberships.workspaceId, ws), eq(memberships.userId, adminId)),
    );

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema }) as unknown as Database;
  await db.insert(workspaces).values([
    {
      id: ws,
      slug: "web-search",
      name: "web-search",
      settings: { web_search: true, web_fetch_preflight: true },
    },
    { id: other, slug: "other", name: "other", settings: {} },
  ]);
  // A second owner, so the first can be demoted: a workspace keeps one.
  await db.insert(users).values([
    { id: adminId, email: "admin@example.com", displayName: "admin" },
    { id: keeperId, email: "keeper@example.com", displayName: "keeper" },
  ]);
  await db.insert(memberships).values([
    { workspaceId: ws, userId: adminId, role: "owner" },
    { workspaceId: ws, userId: keeperId, role: "owner" },
  ]);
  agentId = await newAgent(ws);
  otherAgentId = await newAgent(other);
});

afterEach(async () => {
  await pool.close();
});

describe("one agent's web search switch", () => {
  test("[보안] reads the agent of the workspace asked only; another workspace's agent is none", async () => {
    const store = createPostgresAgentWebSearchStore(db);
    expect(await store.read(ws, agentId)).toEqual({
      web_search_off: false,
      workspace_web_search: true,
    });
    expect(await store.read(ws, otherAgentId)).toBeNull();
    // A workspace with no key has web search off.
    expect(await store.read(other, otherAgentId)).toEqual({
      web_search_off: false,
      workspace_web_search: false,
    });
  });

  test("a change leaves a receipt with before and after; saving the same value writes none", async () => {
    const store = createPostgresAgentWebSearchStore(db);
    const change = {
      workspaceId: ws,
      agentId,
      actorUserId: adminId,
      principal: principal(),
    };
    const first = await store.setOff({ ...change, off: true });
    expect(first.outcome).toBe("saved");
    expect(first.outcome === "saved" && first.receiptId).toBeTruthy();
    expect(await store.setOff({ ...change, off: true })).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await receiptsOf("set_agent_web_search")).toEqual([
      { web_search_off_before: false, web_search_off_after: true },
    ]);
    expect((await store.read(ws, agentId))?.web_search_off).toBe(true);
  });

  test("[보안] an owner who left the managers saves nothing", async () => {
    const store = createPostgresAgentWebSearchStore(db);
    await demote();
    expect(
      await store.setOff({
        workspaceId: ws,
        agentId,
        actorUserId: adminId,
        principal: principal(),
        off: true,
      }),
    ).toEqual({ outcome: "actor_inactive" });
    expect((await store.read(ws, agentId))?.web_search_off).toBe(false);
    expect(await receiptsOf("set_agent_web_search")).toEqual([]);
  });

  test("[보안] another workspace's agent is not found and keeps its value", async () => {
    const store = createPostgresAgentWebSearchStore(db);
    expect(
      await store.setOff({
        workspaceId: ws,
        agentId: otherAgentId,
        actorUserId: adminId,
        principal: principal(),
        off: true,
      }),
    ).toEqual({ outcome: "not_found" });
    const [row] = await db
      .select({ off: agents.webSearchOff })
      .from(agents)
      .where(eq(agents.id, otherAgentId));
    expect(row?.off).toBe(false);
  });
});

describe("the workspace's web search switch and domain list", () => {
  const settingsOf = async (id: string) =>
    (
      await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, id))
    )[0]?.settings;

  test("merges what is sent into the settings, keeping every other key, stores a null list, and leaves a receipt with what changed before and after", async () => {
    const store = createPostgresWebSearchSetting(db);
    const domains = { kind: "allow" as const, domains: ["docs.example.com"] };
    expect(
      await store.setWebSearch({
        workspaceId: ws,
        actorUserId: adminId,
        principal: principal(),
        change: { web_search: false, web_search_domains: domains },
      }),
    ).toBeTruthy();
    expect(await settingsOf(ws)).toEqual({
      web_search: false,
      web_fetch_preflight: true,
      web_search_domains: domains,
    });
    const switched = await store.setWebSearch({
      workspaceId: ws,
      actorUserId: keeperId,
      principal: principal(),
      change: { web_search: true },
    });
    expect(switched?.setting).toEqual({
      web_search: true,
      web_search_domains: domains,
    });
    await store.setWebSearch({
      workspaceId: ws,
      actorUserId: adminId,
      principal: principal(),
      change: { web_search_domains: null },
    });
    expect(await settingsOf(ws)).toEqual({
      web_search: true,
      web_fetch_preflight: true,
      web_search_domains: null,
    });
    expect(await receiptsOf("set_web_search")).toEqual([
      {
        web_search_before: true,
        web_search_after: false,
        web_search_domains_before: null,
        web_search_domains_after: domains,
      },
      { web_search_before: false, web_search_after: true },
      {
        web_search_domains_before: domains,
        web_search_domains_after: null,
      },
    ]);
  });

  test("[보안] a domain list put in the place of another than its sender read is refused with the whole change; the switch alone says nothing of the list", async () => {
    const store = createPostgresWebSearchSetting(db);
    type List = { kind: "allow" | "block"; domains: string[] } | null;
    const list = (...domains: string[]) => ({
      kind: "allow" as const,
      domains,
    });
    const save = (
      change: { web_search?: boolean; web_search_domains?: List },
      read?: List,
    ) =>
      store.setWebSearch({
        workspaceId: ws,
        actorUserId: adminId,
        principal: principal(),
        change,
        seen: { web_search_domains: { read } },
      });
    const [first, second] = [list("a.example.com"), list("b.example.com")];
    await save({ web_search_domains: first }, null);
    const before = await settingsOf(ws);
    for (const refused of [
      () => save({ web_search: false, web_search_domains: second }, null),
      () => save({ web_search_domains: second }),
      () => save({ web_search_domains: null }, second),
    ])
      await expect(refused()).rejects.toMatchObject({
        code: "REVISION_CONFLICT",
        details: { reason_code: "settings_changed" },
      });
    expect(await settingsOf(ws)).toEqual(before);
    expect(await receiptsOf("set_web_search")).toHaveLength(1);

    await save({ web_search_domains: first });
    await save({ web_search: false });
    await save({ web_search_domains: second }, first);
    expect(await settingsOf(ws)).toMatchObject({
      web_search: false,
      web_search_domains: second,
    });
  });

  test("[보안] an owner who left the managers saves nothing", async () => {
    const store = createPostgresWebSearchSetting(db);
    await demote();
    expect(
      await store.setWebSearch({
        workspaceId: ws,
        actorUserId: adminId,
        principal: principal(),
        change: { web_search: false },
      }),
    ).toBeNull();
    expect(await settingsOf(ws)).toEqual({
      web_search: true,
      web_fetch_preflight: true,
    });
    expect(await receiptsOf("set_web_search")).toEqual([]);
  });
});
