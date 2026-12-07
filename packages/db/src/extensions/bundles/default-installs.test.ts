import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  agentCardRequestSchema,
  WORKSPACE_MANAGER_ROLES,
} from "@werft-ai/contracts";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentStore } from "../../agents/agents.ts";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentWorkspaceMcpServersOff,
  extensionAttachments,
  extensionBundles,
  receipts,
  workspaceMcpConnections,
  workspaceMcpServers,
  workspaces,
} from "../../schema.ts";
import { idOf, joinTeam, newTeam, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "../mcp/workspace-mcp.ts";
import { createPostgresSkillDefaultInstallStore } from "./default-installs.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

describe("default installs reach only agents created after them", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world() {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const owner = await person(db, ws, "admin");
    const team = await newTeam(db, owner);
    await joinTeam(db, owner, team, await person(db, ws, "member"));
    return { ws, owner, team };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function newAgent(w: World): Promise<string> {
    const made = await createPostgresAgentStore(db).create({
      principal: w.owner,
      workspaceId: w.ws,
      slug: `a-${randomUUID().slice(0, 8)}`,
      name: "agent",
      managingTeam: { id: w.team, managerRoles: [...WORKSPACE_MANAGER_ROLES] },
      card: agentCardRequestSchema.parse({
        role: "analyst",
        instructions: "x",
        model: "claude-sonnet-5",
        capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
      }),
      contentSha256: sha256(randomUUID()),
      createdBy: idOf(w.owner),
    });
    if (made.outcome !== "created") throw new Error(made.outcome);
    return made.detail.agent.id;
  }

  /** A skill version; `current` ones are approved. */
  async function skill(
    w: World,
    name: string,
    state: "current" | "pending" | "archived",
  ) {
    const reviewed = state !== "pending";
    await db.insert(extensionBundles).values({
      id: randomUUID(),
      workspaceId: w.ws,
      name,
      digest: sha256(randomUUID()),
      label: name,
      source: "upload",
      sizeBytes: 10,
      manifest: {},
      review: reviewed ? "approved" : "pending",
      registeredBy: idOf(w.owner),
      reviewedBy: reviewed ? idOf(w.owner) : null,
      reviewedAt: reviewed ? new Date() : null,
      version: 1,
      current: state === "current",
      archivedBy: state === "archived" ? idOf(w.owner) : null,
      archivedAt: state === "archived" ? new Date() : null,
    });
  }

  async function server(
    w: World,
    name: string,
    authKind: "none" | "bearer",
    connection: "active" | "none" | null = null,
  ) {
    const id = randomUUID();
    await db.insert(workspaceMcpServers).values({
      id,
      workspaceId: w.ws,
      name,
      url: `https://${name}.example.com/mcp`,
      authKind,
    });
    if (connection !== null) {
      await db.insert(workspaceMcpConnections).values({
        serverId: id,
        subject: "workspace",
        state: connection,
        connectedAt: connection === "active" ? new Date() : null,
      });
    }
    return id;
  }

  const defaults = () => createPostgresSkillDefaultInstallStore(db);
  const setSkill = (w: World, name: string, on: boolean, by?: Caller) =>
    defaults().set({
      workspaceId: w.ws,
      name,
      defaultInstall: on,
      principal: by ?? w.owner,
      managerRoles: WORKSPACE_MANAGER_ROLES,
    });
  const servers = () =>
    createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
  const setServer = (w: World, serverId: string, on: boolean) =>
    servers().setDefaultInstall({
      principal: w.owner,
      actorUserId: idOf(w.owner),
      workspaceId: w.ws,
      serverId,
      defaultInstall: on,
    });

  const skillsOf = async (agentId: string) =>
    (
      await db
        .select({
          name: extensionAttachments.name,
          follows: extensionAttachments.follows,
          mode: extensionAttachments.mode,
          bundleId: extensionAttachments.bundleId,
        })
        .from(extensionAttachments)
        .where(eq(extensionAttachments.agentId, agentId))
    ).sort((a, b) => a.name.localeCompare(b.name));
  const offOf = async (agentId: string) =>
    (
      await db
        .select({ serverId: agentWorkspaceMcpServersOff.serverId })
        .from(agentWorkspaceMcpServersOff)
        .where(eq(agentWorkspaceMcpServersOff.agentId, agentId))
    )
      .map((row) => row.serverId)
      .sort();

  test("a skill turned on attaches, following, to an agent created after it, and to no agent that existed", async () => {
    const w = await world();
    await skill(w, "research", "current");
    const before = await newAgent(w);
    expect(await setSkill(w, "research", true)).toMatchObject({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    const after = await newAgent(w);
    expect(await skillsOf(after)).toEqual([
      { name: "research", follows: true, mode: "required", bundleId: null },
    ]);
    expect(await skillsOf(before)).toEqual([]);
  });

  test("a skill turned off again attaches to no agent created after that", async () => {
    const w = await world();
    await skill(w, "research", "current");
    await setSkill(w, "research", true);
    const during = await newAgent(w);
    expect(await setSkill(w, "research", false)).toMatchObject({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    const after = await newAgent(w);
    expect(await skillsOf(after)).toEqual([]);
    expect((await skillsOf(during)).map((row) => row.name)).toEqual([
      "research",
    ]);
  });

  test("a skill with only archived or only pending versions is not attached; one with a current version is", async () => {
    const w = await world();
    await skill(w, "old", "archived");
    await skill(w, "waiting", "pending");
    await skill(w, "ready", "current");
    for (const name of ["old", "waiting", "ready"]) {
      expect((await setSkill(w, name, true)).outcome).toBe("saved");
    }
    const agent = await newAgent(w);
    expect((await skillsOf(agent)).map((row) => row.name)).toEqual(["ready"]);
  });

  test("a skill the workspace attaches itself is not attached to the agent again", async () => {
    const w = await world();
    await skill(w, "research", "current");
    await setSkill(w, "research", true);
    await db.insert(extensionAttachments).values({
      id: randomUUID(),
      workspaceId: w.ws,
      scope: "workspace",
      agentId: null,
      bundleId: null,
      follows: true,
      name: "research",
      mode: "required",
      createdBy: idOf(w.owner),
    });
    expect(await skillsOf(await newAgent(w))).toEqual([]);
  });

  test("a server turned off, and one whose connection is not active, start off for an agent created after; agents that existed keep theirs", async () => {
    const w = await world();
    const open = await server(w, "open", "none");
    const connected = await server(w, "connected", "bearer", "active");
    const signedOut = await server(w, "signed-out", "bearer", "none");
    const neverConnected = await server(w, "never", "bearer");
    const before = await newAgent(w);
    expect(await offOf(before)).toEqual([signedOut, neverConnected].sort());
    const saved = await setServer(w, open, false);
    expect(saved).toMatchObject({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    if (saved.outcome === "saved") {
      expect(saved.record.defaultInstall).toBe(false);
    }
    const after = await newAgent(w);
    expect(await offOf(after)).toEqual(
      [open, signedOut, neverConnected].sort(),
    );
    expect(await offOf(before)).toEqual([signedOut, neverConnected].sort());
    expect(await setServer(w, open, true)).toMatchObject({
      receiptId: expect.any(String),
    });
    expect(await offOf(await newAgent(w))).not.toContain(open);
    expect(await offOf(await newAgent(w))).not.toContain(connected);
  });

  test("an unchanged value writes no receipt; an unknown name, a member and a missing server are refused", async () => {
    const w = await world();
    await skill(w, "research", "current");
    const serverId = await server(w, "open", "none");
    await setSkill(w, "research", true);
    expect(await setSkill(w, "research", true)).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await setServer(w, serverId, true)).toMatchObject({
      outcome: "saved",
      receiptId: null,
    });
    expect((await setSkill(w, "unknown", true)).outcome).toBe("not_found");
    const member = await person(db, w.ws, "member");
    expect((await setSkill(w, "research", false, member)).outcome).toBe(
      "outranked",
    );
    expect((await setServer(w, randomUUID(), false)).outcome).toBe("not_found");
    expect(await defaults().names(w.ws)).toEqual(new Set(["research"]));
    const written = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, w.ws),
          eq(receipts.operation, "set_skill_default_install"),
        ),
      );
    expect(written.map((row) => row.result)).toEqual([
      { name: "research", before: false, after: true },
    ]);
  });

  test("many default installs never refuse an agent", async () => {
    const w = await world();
    const names = Array.from({ length: 12 }, (_, n) => `skill-${n}`);
    for (const name of names) {
      await skill(w, name, "current");
      await setSkill(w, name, true);
    }
    for (let n = 0; n < 12; n++) await server(w, `server-${n}`, "none");
    const agent = await newAgent(w);
    expect((await skillsOf(agent)).map((row) => row.name)).toEqual(
      [...names].sort(),
    );
    expect(await offOf(agent)).toEqual([]);
  });
});
