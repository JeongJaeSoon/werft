import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresHandoffStore,
  createPostgresLookAroundProposals,
  type Database,
  workspaceMcpServers,
} from "@werft-ai/db";
import {
  callGateway,
  type NotesWorker,
  workingOnNotes,
} from "@werft-ai/db/testing/assistant-calls";
import { createWerftMcpServer, handoffPart } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { werftMcpParts } from "../api/routes/extensions/builtin/werft-mcp.ts";
import { wireWebReads } from "./web-read.ts";
import { wireWerftMcpStores } from "./werft-mcp.ts";

let client: PGlite;
let db: Database;
let assistant: NotesWorker;
let agent: NotesWorker;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  const gateway = callGateway(db);
  assistant = await workingOnNotes(db, gateway, "assistant");
  agent = await workingOnNotes(db, gateway, "agent");
}, 60_000);

afterAll(() => client.close());

/** Asks the built-in server as `of`'s engine does. */
async function ask(of: NotesWorker, method: string, params?: unknown) {
  const files = { availableTo: async () => true };
  const { reader: webPages } = wireWebReads({
    db,
    proxy: null,
    objectStoreUrl: null,
    installationHosts: new Set(),
    logger: { warn() {}, info() {}, error() {} },
  } as unknown as Parameters<typeof wireWebReads>[0]);
  const parts = werftMcpParts({ version: "test" }, {
    ...wireWerftMcpStores(db),
    authorization: { authorize: async () => ({ outcome: "deny" }) },
    waits: "on",
    // As in the person's own Slack thread, where the files of an answer go.
    threadFiles: files,
    fileSender: files,
    lookAroundProposals: createPostgresLookAroundProposals(db, {
      openForMs: async () => 1_000,
    }),
    webPages,
  } as unknown as Parameters<typeof werftMcpParts>[1]).concat(
    handoffPart({
      store: createPostgresHandoffStore(
        db,
        () => {},
        () => {},
      ),
      place: { observe: async () => {} },
      agents: { listUsableAgents: async () => ({ items: [] }) },
    } as unknown as Parameters<typeof handoffPart>[0]),
  );
  const answer = await createWerftMcpServer({ parts, version: "test" })(
    { sessionId: of.sessionId, attemptId: of.worker.scope.attempt_id },
    { jsonrpc: "2.0", id: 1, method, params },
    "req-1",
  );
  return answer?.result;
}

/** The built-in server's tools a session is listed, by what they may do. */
async function toolsOf(of: NotesWorker) {
  const { tools } = (await ask(of, "tools/list")) as {
    tools: { name: string; annotations?: { readOnlyHint?: boolean } }[];
  };
  const named = (reads: boolean) =>
    tools
      .filter((tool) => (tool.annotations?.readOnlyHint === true) === reads)
      .map(({ name }) => name)
      .sort();
  return { reads: named(true), writes: named(false) };
}

// A tool that writes where anybody but the assistant's person reads it is held
// to that person's allow (`spendAssistantWrite`) before it is added here.
test("[보안] what the assistant writes with Werft's own tools stays with its person", async () => {
  expect(await toolsOf(assistant)).toEqual({
    reads: [
      "get_status",
      "list_handoff_agents",
      "list_routines",
      "people_in_thread",
      "read_handoffs",
      "read_skill",
      "read_web_page",
      "search_docs",
      "thread_files",
    ],
    writes: [
      // Refused to it, as below.
      "answer_handoff",
      // The person's own, as the two below that end the same.
      "draft_routine",
      "hand_off_work",
      // Into the session's own folder.
      "open_thread_file",
      "pause_routine",
      "reschedule_routine",
      // Under its answer, in the DM.
      "send_files",
      "update_progress",
      "wait_for",
    ],
  });
});

test("the assistant is told which accounts its person has not connected", async () => {
  for (const { world } of [assistant, agent]) {
    await db.insert(workspaceMcpServers).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      name: "mail",
      url: "https://mail.example.com/mcp",
      authKind: "bearer",
      network: "public",
      tools: [{ name: "send", description: null }],
      toolDefault: "allow_all",
    });
  }
  const missing = async (of: NotesWorker) => {
    const result = (await ask(of, "tools/call", {
      name: "get_status",
      arguments: {},
    })) as {
      structuredContent: { accounts_to_connect?: { servers: string[] } };
    };
    return result.structuredContent.accounts_to_connect?.servers;
  };
  expect(await missing(assistant)).toEqual(["mail"]);
  expect(await missing(agent)).toBeUndefined();
});

test("[보안] the assistant hands no work on with them", async () => {
  for (const { sessionId, worker } of [assistant, agent]) {
    await client.query(
      "UPDATE turns SET status = 'running', attempt_id = $2, started_at = now() WHERE session_id = $1",
      [sessionId, worker.scope.attempt_id],
    );
  }
  const handed = (of: NotesWorker) =>
    ask(of, "tools/call", {
      name: "hand_off_work",
      arguments: { agent_id: randomUUID(), title: "Look", request: "Look." },
    }).then((result) => JSON.stringify(result));
  expect(await handed(assistant)).toContain("you hand no work to other agents");
  expect(await handed(agent)).not.toContain("you hand no work");
});
