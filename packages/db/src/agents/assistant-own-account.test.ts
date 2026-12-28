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
  turns,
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
  world = await dmTalkWorld(db, "assistant");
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

async function connect(userId: string, tool: string) {
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: `user:${userId}`,
    authKind: "bearer",
    state: "active",
    generation: 1,
    connectedAt: new Date(),
    toolList: {
      tools: [{ name: tool, description: null, readOnly: false }],
      skipped: 0,
      unlistable: null,
      incomplete: null,
      generation: 1,
      readAt: new Date().toISOString(),
    },
  });
}

/**
 * Whose account the work a person's web message asked for uses: by the sign-in
 * the message left on it, or one written on the turn here.
 */
async function accountOf(
  dm: Awaited<ReturnType<typeof world.person>>,
  signIn: "from the message" | "written here" = "written here",
) {
  const { sessionId } = await dmWork(db, world).askedFor(dm, "look into it");
  await db
    .update(sessions)
    .set({
      workspaceMcpStart: {
        servers: [{ id: serverId, name: "tracker", url: URL, tools: [] }],
      },
    })
    .where(eq(sessions.id, sessionId));
  if (signIn === "written here") {
    await db
      .update(turns)
      .set({
        requesterAuth: { method: "web_session", web_session_id: randomUUID() },
      })
      .where(eq(turns.sessionId, sessionId));
  }
  const { worker } = await claimLaunch(db, gateway, sessionId, {
    workspace_mcp: true,
  });
  await gateway.nextInput(worker.principal, worker.scope);
  const state = await createPostgresWorkspaceMcpEgressStore(db).sessionState({
    sessionId,
    attemptId: worker.scope.attempt_id,
    server: "tracker",
  });
  return state?.personConnection?.userId ?? null;
}

describe("work a signed-in person asked the assistant for", () => {
  test("uses its person's connected account, and nobody else's", async () => {
    const [one, other, none] = [
      await world.person({ linked: false }),
      await world.person({ linked: false }),
      await world.person({ linked: false }),
    ];
    await connect(one.userId, "ones");
    await connect(other.userId, "others");
    expect(await accountOf(one)).toBe(one.userId);
    expect(await accountOf(other)).toBe(other.userId);
    expect(await accountOf(none)).toBeNull();
  });

  // To pass, and so to lose its mark, once a web message keeps its sign-in.
  test.failing("knows the person from the web message itself", async () => {
    const dm = await world.person({ linked: false });
    await connect(dm.userId, "theirs");
    expect(await accountOf(dm, "from the message")).toBe(dm.userId);
  });
});
