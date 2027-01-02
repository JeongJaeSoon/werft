import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresPendingRequests } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentMcpServerSettings,
  pendingRequests,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { answerAs } from "../testing/asking-session.ts";
import {
  callGateway,
  callTool,
  type NotesWorker,
  workingOnNotes,
} from "../testing/assistant-calls.ts";
import { idOf } from "../testing/people.ts";

// A tool set to always ask goes out on a person's allow for that very call,
// whichever side set it, whatever the worker and the proxy know of it.

const REFUSED = "write_not_allowed";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
}, 60_000);
afterAll(() => client.close());

const named = (tool: string) => `mcp__notes__${tool}`;

const call = (
  from: NotesWorker,
  tool: string,
  input: unknown,
  over: Parameters<typeof callTool>[2] = {},
) =>
  callTool(gateway, from, {
    tool,
    inputHash: approvalInputHash(named(tool), input),
    exchangeId: randomUUID(),
    ...over,
  });

async function asked(
  from: NotesWorker,
  tool: string,
  input: Record<string, unknown>,
) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(from.worker.principal, {
    ...from.worker.scope,
    turn_id: from.turnId,
    request_id: requestId,
    input_hash: approvalInputHash(named(tool), input),
    request: {
      kind: "permission",
      tool: named(tool),
      input,
      remember_offer: [{ tool_name: named(tool) }],
    },
    announce: { tool_use_id: `toolu_${randomUUID()}`, tool: named(tool) },
  });
  return requestId;
}

const answer = (
  from: NotesWorker,
  requestId: string,
  remember?: "session",
): Promise<string> =>
  answerAs(db, from.caller, from.sessionId, {
    request_id: requestId,
    kind: "permission",
    decision: "allow",
    ...(remember === undefined ? {} : { remember }),
  });

const claimedAsks = (from: NotesWorker) =>
  from.servers.find(({ name }) => name === "notes")?.asks;

test.each([
  ["a workspace owner", { choices: { look: "ask" as const } }],
  ["an agent manager", { agentAsks: ["look"] }],
])(
  "[보안] %s has a person asked about each call, one that reads too",
  async (_, set) => {
    const agent = await workingOnNotes(db, gateway, "agent", set);
    expect(claimedAsks(agent)).toEqual([named("look")]);

    const input = { text: "one" };
    expect(await call(agent, "look", input)).toBe(REFUSED);
    expect(await call(agent, "keep", input)).toBe("granted");

    const requestId = await asked(agent, "look", input);
    const [row] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row?.payload).toMatchObject({ read_whole: true });
    expect(row?.payload).not.toHaveProperty("remember_offer");
    expect(await answer(agent, requestId, "session")).not.toBe("ok");
    expect(await answer(agent, requestId)).toBe("ok");
    expect(await call(agent, "look", { text: "two" })).toBe(REFUSED);
    expect(await call(agent, "look", input)).toBe("granted");
    // The same call again is asked about again.
    expect(await call(agent, "look", input)).toBe(REFUSED);
    expect(await answer(agent, await asked(agent, "look", input))).toBe("ok");
    expect(await call(agent, "look", input)).toBe("granted");
  },
  60_000,
);

/** What the list says of the connected tool the request asks about. */
const listedTool = async (from: NotesWorker, requestId: string) =>
  (
    (await createPostgresPendingRequests(db).listOpen(
      from.world.workspaceId,
      from.sessionId,
    )) ?? []
  ).find(({ request_id }) => request_id === requestId) as
    | { connected_tool?: unknown }
    | undefined;

test("a request says what its tool does and who connected the account, as it was asked about", async () => {
  const agent = await workingOnNotes(db, gateway, "agent", {
    choices: { look: "ask" },
  });
  const userId = idOf(agent.caller);
  await db
    .update(users)
    .set({ displayName: "Kim" })
    .where(eq(users.id, userId));
  await db
    .update(workspaceMcpConnections)
    .set({ connectedByUserId: userId })
    .where(eq(workspaceMcpConnections.serverId, agent.serverId));
  const describe = (description: string) =>
    db
      .update(workspaceMcpServers)
      .set({ tools: [{ name: "look", description }] })
      .where(eq(workspaceMcpServers.id, agent.serverId));
  await describe("\n  Looks a note up.  \n\nArgs: text");
  const requestId = await asked(agent, "look", {});
  await describe("Something else.");
  expect(await listedTool(agent, requestId)).toMatchObject({
    connected_tool: {
      does: "Looks a note up.",
      account: { owner: "workspace", name: "Kim" },
    },
  });

  await db
    .update(workspaceMcpConnections)
    .set({ state: "none" })
    .where(eq(workspaceMcpConnections.serverId, agent.serverId));
  const unconnected = await listedTool(agent, await asked(agent, "look", {}));
  expect(unconnected).toBeDefined();
  expect(unconnected).not.toHaveProperty("connected_tool");
}, 60_000);

test("[보안] a worker that knows of no such tools gets none of their calls out", async () => {
  const agent = await workingOnNotes(db, gateway, "agent", {
    choices: { look: "ask" },
    workerAsks: false,
  });
  expect(claimedAsks(agent)).toBeUndefined();
  expect(await call(agent, "look", {})).toBe(REFUSED);
}, 60_000);

test("[보안] nor does a proxy that says nothing of what goes into them", async () => {
  const agent = await workingOnNotes(db, gateway, "agent", {
    choices: { look: "ask" },
  });
  expect(await answer(agent, await asked(agent, "look", {}))).toBe("ok");
  const silent = { toolInput: false, inputHash: undefined };
  expect(await call(agent, "look", {}, silent)).toContain("upgrade the proxy");
  expect(await call(agent, "keep", {}, silent)).toBe("granted");
  expect(await call(agent, "look", {})).toBe("granted");
}, 60_000);

test("[보안] one set to ask, or blocked, while the session runs is at its next call", async () => {
  const agent = await workingOnNotes(db, gateway, "agent");
  expect(claimedAsks(agent)).toBeUndefined();
  expect(await call(agent, "look", {})).toBe("granted");
  const kept = await asked(agent, "look", {});
  expect(await answer(agent, kept, "session")).toBe("ok");

  await db
    .update(workspaceMcpServers)
    .set({ toolChoices: { look: "ask" } })
    .where(eq(workspaceMcpServers.id, agent.serverId));
  // Not even on an allow kept for the session.
  expect(await call(agent, "look", { text: "other" })).toBe(REFUSED);

  await db.insert(agentMcpServerSettings).values({
    agentId: agent.world.agentId,
    workspaceId: agent.world.workspaceId,
    serverId: agent.serverId,
    blockedTools: ["look"],
    blockedAt: new Date(),
  });
  expect(await call(agent, "look", {})).toContain("does not allow this");
}, 60_000);
