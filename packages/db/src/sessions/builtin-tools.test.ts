import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  BuiltinToolPermissions,
  WorkerCapabilities,
} from "@werft-ai/contracts";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresAgentBuiltinToolsStore } from "../agents/builtin-tools.ts";
import { createPostgresWorkerPendingStore } from "../index.ts";
import * as schema from "../schema.ts";
import { fixtureTeam, joinFixtureTeam } from "../testing/fixture-team.ts";
import {
  runNextTurn,
  type TestWorker,
  testWorkerGateway,
} from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
  sendInput,
} from "../testing/sessions.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "../testing/spec-pins.ts";

/**
 * What an agent's settings say of the engine's own tools: who saves them,
 * and how they reach its sessions. A turn that runs ends as it began, and
 * the next one runs on what is saved then.
 */

const KEEPS: WorkerCapabilities = {
  egress_start_bind: true,
  permission_rules: true,
  builtin_tool_values: true,
};
const ALLOWED: BuiltinToolPermissions = {
  shell: "allow",
  file_edit: "allow",
  web: "allow",
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    pending: createPostgresWorkerPendingStore(db),
  });
}, 60_000);
afterAll(() => client.close());

const store = () => createPostgresAgentBuiltinToolsStore(db);

/** An agent with its manager. */
async function agentWithManager() {
  const release = await makeFixtureRelease(db);
  const { agentId, workspaceId } = await releaseAgent(db, release);
  await fixtureTeam(db, workspaceId);
  const manager = await person(db, workspaceId, "member");
  await joinFixtureTeam(db, workspaceId, manager.actor?.userId ?? "");
  const read = () => store().read(workspaceId, agentId);
  const save = async (
    permissions: Partial<BuiltinToolPermissions>,
    by: Caller = manager,
  ) => {
    const now = await read();
    return store().put({
      workspaceId,
      agentId,
      change: {
        permissions,
        expected_permissions: Object.fromEntries(
          Object.keys(permissions).map((group) => [
            group,
            now?.[group as keyof BuiltinToolPermissions],
          ]),
        ),
      },
      principal: by,
    });
  };
  return { release, agentId, workspaceId, manager, read, save };
}

type Agent = Awaited<ReturnType<typeof agentWithManager>>;

async function claimed(
  { release }: Agent,
  capabilities: WorkerCapabilities = KEEPS,
) {
  const owner = testCaller(randomUUID());
  const sessionId = await queuedSession(db, {
    principal: owner,
    agentReleaseId: release,
    model: TEST_MODEL,
  });
  const claim = async () => {
    const { claimed, worker } = await claimLaunch(
      db,
      gateway,
      sessionId,
      capabilities,
    );
    return { worker, config: claimed.runtime_config };
  };
  return {
    sessionId,
    claim,
    send: () => sendInput(db, owner, sessionId, "again"),
    next: async (worker: TestWorker) => {
      await confirmExecutionGone(db, worker.executionId);
      return claim();
    },
  };
}
const poll = (worker: TestWorker) =>
  gateway.nextInput(worker.principal, worker.scope);
const DRAINING = { input: null, draining: true };

const receiptsOf = async (agentId: string) =>
  (
    await db
      .select({
        target: schema.receipts.targetRef,
        result: schema.receipts.result,
      })
      .from(schema.receipts)
      .where(eq(schema.receipts.operation, "set_agent_builtin_tools"))
  )
    .filter(({ target }) => JSON.stringify(target).includes(agentId))
    .map(({ result }) => result);

describe("saving them", () => {
  test("an agent starts with all allowed; a save changes what it names, with a receipt of it", async () => {
    const { agentId, read, save } = await agentWithManager();
    expect(await read()).toEqual(ALLOWED);
    expect(await save({ shell: "ask", web: "block" })).toMatchObject({
      outcome: "saved",
      receiptId: expect.any(String),
    });
    expect(await save({ shell: "allow", web: "block" })).toMatchObject({
      outcome: "saved",
    });
    expect(await read()).toEqual({ ...ALLOWED, web: "block" });
    // What is stored already is no change.
    expect(await save({ web: "block" })).toEqual({
      outcome: "saved",
      receiptId: null,
    });
    expect(await receiptsOf(agentId)).toEqual([
      {
        before: { shell: "allow", web: "allow" },
        after: { shell: "ask", web: "block" },
      },
      { before: { shell: "ask" }, after: { shell: "allow" } },
    ]);
  });

  test("[보안] a save over what someone else saved since changes nothing", async () => {
    const { workspaceId, agentId, manager, read, save } =
      await agentWithManager();
    await save({ shell: "block" });
    const late = (named: Partial<BuiltinToolPermissions>) =>
      store().put({
        workspaceId,
        agentId,
        change: {
          permissions: named,
          expected_permissions: Object.fromEntries(
            Object.keys(named).map((group) => [group, "allow" as const]),
          ),
        },
        principal: manager,
      });
    expect(await late({ shell: "ask", web: "ask" })).toEqual({
      outcome: "stale",
    });
    expect(await read()).toEqual({ ...ALLOWED, shell: "block" });
    // Another group is another setting.
    expect(await late({ web: "ask" })).toMatchObject({ outcome: "saved" });
    expect(await read()).toEqual({ ...ALLOWED, shell: "block", web: "ask" });
  });

  test("[보안] someone who no longer manages the agent saves nothing, nor does anyone in another workspace", async () => {
    const { workspaceId, agentId, read, save } = await agentWithManager();
    const member = await person(db, workspaceId, "member");
    expect(await save({ shell: "block" }, member)).toEqual({
      outcome: "outranked",
    });
    const other = await agentWithManager();
    expect(await store().read(other.workspaceId, agentId)).toBeNull();
    expect(
      await store().put({
        workspaceId: other.workspaceId,
        agentId,
        change: {
          permissions: { shell: "block" },
          expected_permissions: { shell: "allow" },
        },
        principal: other.manager,
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await read()).toEqual(ALLOWED);
  });

  test("[보안] the row keeps nothing a read would not take", async () => {
    const { agentId } = await agentWithManager();
    for (const kept of ['{"shell":"allow"}', '{"x":"ask"}', "[]", '{"web":1}'])
      await expect(
        client.query("UPDATE agents SET builtin_tools = $1 WHERE id = $2", [
          kept,
          agentId,
        ]),
      ).rejects.toThrow("agents_builtin_tools_check");
  });
});

describe("[보안] a session's worker", () => {
  test("is handed the tools to ask about and to go without; one that cannot ask goes without both", async () => {
    const agent = await agentWithManager();
    const before = (await (await claimed(agent)).claim()).config;
    expect(before.builtin_tools).toBeUndefined();
    expect(before.disallowed_tools).toBeUndefined();

    await agent.save({ shell: "ask", file_edit: "block" });
    const files = ["Edit", "Write", "NotebookEdit"];
    const keeps = (await (await claimed(agent)).claim()).config;
    expect(keeps.builtin_tools).toEqual({ ask: ["Bash"], block: files });
    expect(keeps.disallowed_tools).toBeUndefined();

    const older = (
      await (
        await claimed(agent, {
          egress_start_bind: true,
          permission_rules: true,
        })
      ).claim()
    ).config;
    expect(older.builtin_tools).toBeUndefined();
    expect(older.disallowed_tools).toEqual(["Bash", ...files]);
  });

  test("ends its turn on what it was handed, goes before the next, and the next one is handed what is saved now", async () => {
    const agent = await agentWithManager();
    const session = await claimed(agent);
    const first = await session.claim();
    await runNextTurn(gateway, first.worker);
    await agent.save({ shell: "block" });
    await session.send();
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    expect(await poll(first.worker)).toMatchObject(DRAINING);

    const second = await session.next(first.worker);
    expect(second.config.builtin_tools?.block).toEqual(["Bash"]);
    await runNextTurn(gateway, second.worker);
    // Nothing saved since: the same worker goes on.
    await session.send();
    await runNextTurn(gateway, second.worker);

    await agent.save({ shell: "allow" });
    await session.send();
    expect(await poll(second.worker)).toMatchObject(DRAINING);
    const third = await session.next(second.worker);
    expect(third.config.builtin_tools).toBeUndefined();
  });

  test("goes for a tool blocked now though the agent's newer settings do not fit the session", async () => {
    const agent = await agentWithManager();
    const session = await claimed(agent);
    const first = await session.claim();
    await runNextTurn(gateway, first.worker);
    // A model this installation does not offer holds the release back.
    await activatedRelease(db, agent.release, { model: "claude-none" });
    await agent.save({ shell: "block" });
    await session.send();
    expect(await poll(first.worker)).toMatchObject(DRAINING);
    const second = await session.next(first.worker);
    expect(second.config.model).toBe(TEST_MODEL);
    expect(second.config.builtin_tools?.block).toEqual(["Bash"]);
  });

  test("has its model calls refused web search from the moment the web is blocked", async () => {
    const agent = await agentWithManager();
    const { config } = await (await claimed(agent)).claim();
    const { auth } = config.provider;
    if (auth.kind !== "egress_token") throw new Error("no egress token");
    const grant = async () =>
      (
        await gateway.authorizeEgress({
          token: auth.token,
          purpose: "provider",
        })
      ).web_search;
    expect(await grant()).toBeUndefined();
    await agent.save({ web: "ask" });
    expect(await grant()).toBeUndefined();
    await agent.save({ web: "block" });
    expect(await grant()).toEqual({ off: true });
  });

  test("cannot offer to keep an allow of a tool that is always asked about, and its whole input is shown", async () => {
    const agent = await agentWithManager();
    await agent.save({ shell: "ask" });
    const { worker } = await (await claimed(agent)).claim();
    const turn = (await poll(worker)).input?.turn_id ?? "";
    const kept = async (tool: string) => {
      const requestId = `req_${randomUUID()}`;
      const input = { command: "ls" };
      await gateway.registerPending(worker.principal, {
        ...worker.scope,
        turn_id: turn,
        request_id: requestId,
        input_hash: approvalInputHash(tool, input),
        request: {
          kind: "permission",
          tool,
          input,
          remember_offer: [{ tool_name: tool }],
        },
        announce: { tool_use_id: `toolu_${randomUUID()}`, tool },
      });
      const [row] = await db
        .select({ payload: schema.pendingRequests.payload })
        .from(schema.pendingRequests)
        .where(eq(schema.pendingRequests.requestId, requestId));
      return row?.payload;
    };
    expect(await kept("Bash")).toMatchObject({ read_whole: true });
    expect(await kept("Bash")).not.toHaveProperty("remember_offer");
    expect(await kept("WebFetch")).toHaveProperty("remember_offer");
  });
});
