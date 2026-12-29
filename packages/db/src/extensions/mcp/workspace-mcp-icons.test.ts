import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createWorkspaceMcpService,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  FAKE_MCP_URL,
  type FakeRemoteOptions,
  fakeRemote,
} from "@werft-ai/platform/testing/workspace-mcp";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../../queries.ts";
import * as schema from "../../schema.ts";
import { workspaceMcpServerIcons, workspaces } from "../../schema.ts";
import { idOf, person } from "../../testing/people.ts";
import { createPostgresWorkspaceMcpStore } from "./workspace-mcp.ts";

const ICON = { src: new URL("/icon.png", FAKE_MCP_URL).href };
const png = (tail: number) =>
  Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    Buffer.alloc(24, tail),
  ]);

describe("the icon kept of a registered server", () => {
  let client: PGlite;
  let db: Database;
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  async function world(options: FakeRemoteOptions) {
    const ws = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
    const admin = await person(db, ws, "owner");
    const member = await person(db, ws, "member");
    const value = randomBytes(18).toString("base64url");
    const remote = fakeRemote({ oauth: false, accepted: [value], ...options });
    const service = createWorkspaceMcpService({
      authorization: createAuthorizationPolicy(),
      store: createPostgresWorkspaceMcpStore(db, key),
      secretStoreOn: true,
      remote,
      serverUrlProblem: () => null,
      serverNetwork: async () => ({ network: "public" }),
      redirectUriFor: () => null,
    });
    const server = await service.create(admin, {
      name: "tracker",
      url: FAKE_MCP_URL,
      auth_kind: "bearer",
      token: value,
    });
    return { admin, member, service, server, remote, id: server.id };
  }

  const refusalOf = (run: Promise<unknown>) =>
    run.then(
      () => "answered",
      (error: unknown) => {
        if (error instanceof SessionServiceError) return error.code;
        throw error;
      },
    );

  test("is stored on registering, replaced when it changes, and dropped once the server names none", async () => {
    let icons: unknown[] = [ICON];
    let bytes = png(1);
    const w = await world({
      icons: () => icons,
      iconFile: () => ({ status: 200, bytes }),
    });
    const { service, admin, member, id } = w;
    const asked = w.remote.requests.find(({ url }) => url === ICON.src);
    expect(asked?.headers).toBeUndefined();
    const first = w.server.icon;
    if (first?.kind !== "own") throw new Error("no icon");
    // Any member reads it: they see the server on an agent's page.
    expect(await service.readIcon(member, id)).toMatchObject({
      contentType: "image/png",
      version: first.version,
    });
    expect(Buffer.from((await service.readIcon(member, id)).bytes)).toEqual(
      bytes,
    );
    const outsider = (await world({})).admin;
    expect(await refusalOf(service.readIcon(outsider, id))).toBe("NOT_FOUND");
    const apiKey = callerFor(
      {
        kind: "api_key",
        id: randomUUID(),
        owner_id: member.ownerId,
        workspace_id: member.ownerId,
        scopes: [...scopesForRole("member")],
      },
      { kind: "api" },
      randomUUID(),
      { creatorId: idOf(member) },
    );
    expect(await refusalOf(service.readIcon(apiKey, id))).toBe("FORBIDDEN");

    bytes = png(2);
    const second = (await service.refreshTools(admin, id)).icon;
    expect(second).toMatchObject({ kind: "own" });
    expect(second).not.toEqual(first);
    icons = [];
    expect((await service.refreshTools(admin, id)).icon).toBeUndefined();
    expect(await refusalOf(service.readIcon(member, id))).toBe("NOT_FOUND");
  });

  test("one that cannot be had leaves the server registered, its tools read, and nothing to draw", async () => {
    const { server } = await world({
      icons: () => [ICON, "not an icon", { src: 5 }],
      iconFile: () => ({ status: 404, text: "" }),
    });
    expect(server.icon).toBeUndefined();
    expect(server.connection.state).toBe("active");
    expect(server.tools).toHaveLength(1);
  });

  test("goes with the server", async () => {
    const { service, admin, id } = await world({
      icons: () => [ICON],
      iconFile: () => ({ status: 200, bytes: png(3) }),
    });
    await service.delete(admin, id);
    expect(
      await db
        .select({ id: workspaceMcpServerIcons.serverId })
        .from(workspaceMcpServerIcons)
        .where(eq(workspaceMcpServerIcons.serverId, id)),
    ).toEqual([]);
    expect(await refusalOf(service.readIcon(admin, id))).toBe("NOT_FOUND");
  });
});
