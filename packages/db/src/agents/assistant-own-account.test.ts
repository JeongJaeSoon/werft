import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWorkspaceMcpEgressStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { callGateway } from "../testing/assistant-calls.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { claimLaunch } from "../testing/sessions.ts";

// Whose connected account the assistant's work uses: its own person's.

const URL = "https://tracker.example.com/mcp";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
const serverId = randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
  world = await dmTalkWorld(db, { kind: "assistant" });
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId: world.workspaceId,
    name: "tracker",
    url: URL,
    authKind: "bearer",
    acceptedAuthKinds: ["bearer"],
    toolDefault: "allow_all",
    tools: [{ name: "shared", description: null }],
  });
}, 60_000);
afterAll(() => client.close());

async function connect(
  userId: string,
  tool: string,
  off: Record<string, "new"> = {},
) {
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: `user:${userId}`,
    authKind: "bearer",
    state: "active",
    generation: 1,
    connectedAt: new Date(),
    toolList: {
      tools: [tool, ...Object.keys(off)].map((name) => ({
        name,
        description: null,
        readOnly: false,
      })),
      off,
      skipped: 0,
      unlistable: null,
      incomplete: null,
      generation: 1,
      readAt: new Date().toISOString(),
    },
  });
}

/**
 * Whose account the work a person's web message asked for uses, in its first
 * turn or in the one a `next` message goes on with.
 */
async function connectionOf(
  dm: Awaited<ReturnType<typeof world.person>>,
  next?: string,
  meanwhile = async () => {},
) {
  const work = dmWork(db, world);
  const { sessionId } = await work.askedFor(dm, "look into it");
  await db
    .update(sessions)
    .set({
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "tracker",
            url: URL,
            tools: ["ones", "added"].map((name) => `mcp__tracker__${name}`),
          },
        ],
      },
    })
    .where(eq(sessions.id, sessionId));
  if (next !== undefined) {
    await work.ended(sessionId, 1, "done");
    const { turnId } = await dm.writeOnWeb(next);
    await dm.askedForWork(turnId, sessionId);
    expect(await work.effects(dm).route(turnId)).toBe("routed");
  }
  const { worker } = await claimLaunch(db, gateway, sessionId, {
    workspace_mcp: true,
  });
  await gateway.nextInput(worker.principal, worker.scope);
  await meanwhile();
  const state = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId,
    attemptId: worker.scope.attempt_id,
    server: "tracker",
  });
  return state?.personConnection ?? null;
}

const accountOf = async (...asked: Parameters<typeof connectionOf>) =>
  (await connectionOf(...asked))?.userId ?? null;

describe("work a signed-in person asked the assistant for", () => {
  test("uses its person's connected account, and nobody else's", async () => {
    const [one, other, none] = [
      await world.person({ linked: false }),
      await world.person({ linked: false }),
      await world.person({ linked: false }),
    ];
    for (const dm of [one, other, none]) await dm.signIn();
    await connect(one.userId, "ones");
    await connect(other.userId, "others");
    for (const next of [undefined, "and the logs"]) {
      expect(await accountOf(one, next)).toBe(one.userId);
      expect(await accountOf(other, next)).toBe(other.userId);
      expect(await accountOf(none, next)).toBeNull();
    }
  });

  test("[보안] calls no tool that is off for its person's account until a person turns it on", async () => {
    const dm = await world.person({ linked: false });
    await dm.signIn();
    await connect(dm.userId, "ones", { added: "new" });
    const callable = async (meanwhile?: () => Promise<void>) => {
      const connection = await connectionOf(dm, undefined, meanwhile);
      return [connection?.tools, connection?.toolBlocks];
    };
    expect(await callable()).toEqual([["mcp__tracker__ones"], {}]);
    // One turned off while the session goes on.
    const turnOff = async () => {
      await db
        .update(workspaceMcpServers)
        .set({ toolsOff: { ones: "now_writes" } })
        .where(eq(workspaceMcpServers.id, serverId));
    };
    expect(await callable(turnOff)).toEqual([
      [],
      { mcp__tracker__ones: "not_turned_on" },
    ]);
  });
});
