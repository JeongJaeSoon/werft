import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type Caller, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import {
  agentMcpServerSettings,
  extensionAttachments,
  receipts,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { receiptReadFromRow } from "../../sessions/receipt-reads.ts";
import {
  githubSkillWithoutSource,
  newAgent as makeAgent,
  skill as makeSkill,
  world as makeWorld,
  skillsOf as readSkills,
  repositorySkill,
  startedWith,
  type World,
} from "../../testing/default-install-world.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "../mcp/workspace-mcp.ts";
import { createPostgresSkillDefaultInstallStore } from "./default-installs.ts";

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

  const world = () => makeWorld(db);
  const newAgent = (w: World) => makeAgent(db, w);
  const skill = (
    w: World,
    name: string,
    state: "current" | "pending" | "archived",
  ) => makeSkill(db, w, name, state);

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
    });
  const servers = () =>
    createPostgresWorkspaceMcpStore(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
  const setServerAs = (
    w: World,
    serverId: string,
    on: boolean,
    by: Caller = w.owner,
  ) =>
    servers().setDefaultInstall({
      principal: by,
      actorUserId: idOf(by),
      workspaceId: w.ws,
      serverId,
      defaultInstall: on,
    });
  const setServer = (w: World, serverId: string, on: boolean) =>
    setServerAs(w, serverId, on);

  const skillsOf = (agentId: string) => readSkills(db, agentId);
  const offOf = async (agentId: string) =>
    (
      await db
        .select({ serverId: agentMcpServerSettings.serverId })
        .from(agentMcpServerSettings)
        .where(
          and(
            eq(agentMcpServerSettings.agentId, agentId),
            eq(agentMcpServerSettings.state, "off"),
          ),
        )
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

  test("a repository skill switched off or removed, and a GitHub version with no source, are not attached; a switched-on one is", async () => {
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "on", "on")),
    ).toEqual(["skills:on"]);
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "off", "off")),
    ).toEqual([]);
    expect(
      await startedWith(db, (w) => repositorySkill(db, w, "gone", "removed")),
    ).toEqual([]);
    expect(
      await startedWith(db, async (w) => {
        await githubSkillWithoutSource(db, w, "by-path");
        return "by-path";
      }),
    ).toEqual([]);
  });

  test("a skill name of another workspace is not found, and is not set", async () => {
    const mine = await world();
    const theirs = await world();
    await skill(theirs, "research", "current");
    expect((await setSkill(mine, "research", true)).outcome).toBe("not_found");
    expect(await defaults().names(mine.ws)).toEqual(new Set());
    expect(await defaults().names(theirs.ws)).toEqual(new Set());
    expect((await setSkill(theirs, "research", true)).outcome).toBe("saved");
    expect(await defaults().names(mine.ws)).toEqual(new Set());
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

  test("a member and a manager of another workspace may not set a server's default install", async () => {
    const w = await world();
    const serverId = await server(w, "open", "none");
    const other = await world();
    const refused = [await person(db, w.ws, "member"), other.owner];
    for (const by of refused) {
      expect((await setServerAs(w, serverId, false, by)).outcome).toBe(
        "actor_inactive",
      );
    }
    const [row] = await db
      .select({ on: workspaceMcpServers.defaultInstall })
      .from(workspaceMcpServers)
      .where(eq(workspaceMcpServers.id, serverId));
    expect(row?.on).toBe(true);
    expect(await offOf(await newAgent(w))).toEqual([]);
    expect((await setServerAs(w, serverId, false)).outcome).toBe("saved");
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
      .select()
      .from(receipts)
      .where(
        and(
          eq(receipts.ownerId, w.ws),
          eq(receipts.operation, "set_skill_default_install"),
        ),
      );
    // As GET /v1/receipts/{id} reads it.
    expect(
      written.map(receiptReadFromRow).map(({ target_ref, result }) => ({
        target_ref,
        result,
      })),
    ).toEqual([
      {
        target_ref: {
          resource: { kind: "skill", id: "research" },
          workspace_id: w.ws,
        },
        result: { name: "research", before: false, after: true },
      },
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
