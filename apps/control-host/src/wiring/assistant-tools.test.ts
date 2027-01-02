import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { GOOGLE_DRIVE_MCP } from "@werft-ai/contracts";
import {
  agentUsage,
  createPostgresAssistantDraftStore,
  createPostgresHandoffStore,
  createPostgresLookAroundProposals,
  createPostgresPendingRequests,
  createPostgresSessionReader,
  type Database,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "@werft-ai/db";
import {
  askingSession,
  PERMISSION,
  QUESTION,
} from "@werft-ai/db/testing/asking-session";
import {
  callGateway,
  type NotesWorker,
  workingOnNotes,
} from "@werft-ai/db/testing/assistant-calls";
import { signedIn } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  makeFixtureRelease,
  releaseAgent,
} from "@werft-ai/db/testing/spec-pins";
import {
  assistantDraftsPart,
  createPendingRequestService,
  createWerftMcpServer,
  handoffPart,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { werftMcpParts } from "../api/routes/extensions/builtin/werft-mcp.ts";
import { wireAgentStatus, wireWorkFinding } from "./agent-status.ts";
import { saidWorkParts } from "./said-work.ts";
import { wireAccountNotices } from "./waits.ts";
import { wireWebReads } from "./web-read.ts";
import { wireWerftMcpStores } from "./werft-mcp.ts";
import { wireDocumentPlaces } from "./workspace-mcp.ts";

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
  const asked = {
    db,
    consoleOrigin: "https://werft.example",
    authorization: databasePolicy(db),
    readers: { settle: async () => {} },
  };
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
    documentPlaces: wireDocumentPlaces(
      db,
      {
        channelGuests: { guestsIn: async () => "absent" },
        guestPauses: { pause: async () => null },
      } as unknown as Parameters<typeof wireDocumentPlaces>[1],
      { folderOf: async () => null },
      async () => ({ refused: null, shared: false }),
    ),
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
    assistantDraftsPart({
      drafts: createPostgresAssistantDraftStore(db),
    } as unknown as Parameters<typeof assistantDraftsPart>[0]),
    wireWorkFinding({ ...asked, events: createPostgresSessionReader(db) }).part,
    ...wireAgentStatus({
      ...asked,
      pendingRequests: createPendingRequestService({
        authorization: asked.authorization,
        store: createPostgresPendingRequests(db),
        accountNotices: wireAccountNotices(db, asked.authorization),
      }),
      version: "test",
      objectStoreUrl: null,
      minReleaseAgeDays: async () => 7,
    }).parts,
    ...saidWorkParts({ channelIdOf: async () => null }, {
      ...asked,
      handoffs: {
        isHanded: async () => false,
        isThreadAttached: async () => false,
      },
    } as unknown as Parameters<typeof saidWorkParts>[1]),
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
      "find_work",
      "get_status",
      "list_handoff_agents",
      "list_routines",
      "people_in_thread",
      "read_handoffs",
      "read_skill",
      "read_web_page",
      "read_web_page_confirmed",
      "search_docs",
      "thread_files",
    ],
    writes: [
      // To an agent at work where only the person looks, as `hand_off_work`.
      "answer_handoff",
      // The person's own, as the two below that end the same.
      "draft_routine",
      "hand_off_work",
      // A card in the person's own thread; what it asks is sent by their press.
      "offer_address_request",
      // Into the session's own folder.
      "open_thread_file",
      "pause_routine",
      "reschedule_routine",
      // Of its own, which its person allows before anybody else reads it.
      "send_draft_confirmed",
      // Under its answer, in the DM.
      "send_files",
      // Where others read, these two send nothing but tell of the one above.
      "send_to_session",
      // Wakes this same session, as `wait_for` does.
      "set_follow_up",
      "start_team_session",
      "update_progress",
      "wait_for",
    ],
  });
});

test("an agent's routines and stopping what it handed on are asked of an agent, not of the assistant", async () => {
  const { reads, writes } = await toolsOf(agent);
  expect([...reads, ...writes]).toEqual(
    expect.arrayContaining(["scheduled_work", "propose_routine", "stop_work"]),
  );
});

test("asked for a Google sheet, the assistant hands over a file and says it uploads none", async () => {
  const places = async (kind: "assistant" | "agent", asked: string) => {
    const of = await workingOnNotes(
      db,
      callGateway(db),
      kind,
      GOOGLE_DRIVE_MCP.url,
    );
    const { content } = (await ask(of, "tools/call", {
      name: "document_place",
      arguments: { asked_for: asked },
    })) as { content: { text: string }[] };
    return content[0]?.text;
  };
  for (const asked of ["google", "folder"]) {
    const text = await places("assistant", asked);
    expect(text).toContain("`send_files`");
    expect(text).toContain("you cannot upload a file to Google Drive");
    expect(text).not.toContain("create_file");
  }
  expect(await places("agent", "google")).not.toContain("cannot upload");
});

/** The turn a session's worker runs, as the engine's calls find it. */
const running = ({ sessionId, worker }: NotesWorker) =>
  client.query(
    "UPDATE turns SET status = 'running', attempt_id = $2, started_at = now() WHERE session_id = $1",
    [sessionId, worker.scope.attempt_id],
  );

const structured = async (
  of: NotesWorker,
  name: string,
  args: Record<string, unknown>,
) =>
  (
    (await ask(of, "tools/call", { name, arguments: args })) as {
      structuredContent: Record<string, unknown>;
    }
  ).structuredContent;

test("[보안] the assistant tells its person all that waits on them, and nothing that waits on someone else alone", async () => {
  await running(assistant);
  const { workspaceId } = assistant.world;
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  await db.insert(agentUsage).values(await releaseAgent(db, releaseId));
  const world = { workspaceId, releaseId, installationId: "" };
  const carries = { egress_start_bind: true, workspace_mcp: true } as const;
  const waiting = async () => {
    const told = await structured(assistant, "get_status", {
      about: "approvals",
    });
    return {
      state: told.state,
      waits: (told.waits_for_them as { link: string }[]).map(
        ({ link, ...wait }) => ({ ...wait, link: new URL(link).pathname }),
      ),
    };
  };
  const other = await assistant.world.person({ linked: false });
  const theirs = await askingSession(
    db,
    world,
    signedIn(workspaceId, "member", other.userId),
    PERMISSION,
    carries,
  );
  expect(await waiting()).toEqual({ state: "none_waiting", waits: [] });

  const mine = signedIn(workspaceId, "member", assistant.dm.userId);
  const allow = await askingSession(db, world, mine, PERMISSION, carries);
  const question = await askingSession(db, world, mine, QUESTION, carries);
  const { state, waits } = await waiting();
  expect(state).toBe("waiting");
  expect(waits).toEqual([
    expect.objectContaining({
      kind: "permission",
      what: "Bash",
      link: `/sessions/${allow.sessionId}`,
      since: expect.any(String),
      agent: expect.any(String),
    }),
    expect.objectContaining({
      kind: "question",
      what: "Which environment?",
      link: `/sessions/${question.sessionId}`,
    }),
  ]);
  expect(JSON.stringify(waits)).not.toContain(theirs.sessionId);
});

test("[보안] of the assistant, its person is told the servers it uses and their own sign-ins, and an owner the rest", async () => {
  await running(assistant);
  const { workspaceId } = assistant.world;
  const serverId = randomUUID();
  await db.insert(workspaceMcpServers).values({
    id: serverId,
    workspaceId,
    name: "mail",
    url: "https://mail.example.com/mcp",
    authKind: "bearer",
    network: "public",
    tools: [{ name: "send", description: null }],
    toolDefault: "allow_all",
  });
  const mail = async () => {
    const told = await structured(assistant, "get_status", {
      about: "connections",
    });
    const { servers } = told.mcp_servers as {
      servers: { name: string; state: string }[];
    };
    expect(servers).toContainEqual({ name: "notes", state: "connected" });
    return servers.find(({ name }) => name === "mail")?.state;
  };
  const connect = (subject: string) =>
    db.insert(workspaceMcpConnections).values({
      serverId,
      subject,
      authKind: subject === "workspace" ? null : "bearer",
      state: "active",
      connectedAt: new Date(),
    });
  expect(await mail()).toBe("sign_in_needed");
  // The company's account is not one the assistant uses.
  await connect("workspace");
  expect(await mail()).toBe("sign_in_needed");
  const { userId } = assistant.dm;
  await connect(`user:${userId}`);
  // The session began before it.
  expect(await mail()).toBe("left_out");

  // Of the tools off, it says those its person's own account is listed.
  const list = (names: string[], off: Record<string, "new">) => ({
    tools: names.map((name) => ({ name, description: null, readOnly: true })),
    skipped: 0,
    unlistable: null,
    incomplete: null,
    generation: 1,
    readAt: new Date().toISOString(),
    off,
  });
  await db
    .update(workspaceMcpServers)
    .set({
      tools: ["send", "company"].map((name) => ({ name, description: null })),
      toolsOff: { send: "new", company: "new" },
    })
    .where(eq(workspaceMcpServers.id, serverId));
  await db
    .update(workspaceMcpConnections)
    .set({ generation: 1, toolList: list(["send", "mine"], { mine: "new" }) })
    .where(
      and(
        eq(workspaceMcpConnections.serverId, serverId),
        eq(workspaceMcpConnections.subject, `user:${userId}`),
      ),
    );
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: `user:${randomUUID()}`,
    authKind: "bearer",
    state: "active",
    connectedAt: new Date(),
    generation: 1,
    toolList: list(["others"], { others: "new" }),
  });
  const { mcp_servers } = await structured(assistant, "get_status", {
    about: "connections",
  });
  expect(mcp_servers).toMatchObject({
    tools_off: { count: 1 },
    own_tools_off: { count: 1 },
  });
  expect(
    (
      mcp_servers as { servers: { name: string; tools_off?: unknown }[] }
    ).servers.find(({ name }) => name === "mail")?.tools_off,
  ).toEqual({ count: 2, names: ["send", "mine"] });

  // One that takes no person's account is none it can use.
  await db
    .update(workspaceMcpServers)
    .set({ connectionLayers: ["workspace"] })
    .where(eq(workspaceMcpServers.id, serverId));
  expect(await mail()).toBeUndefined();

  const kept = async () => {
    const [network, secrets, budget] = await Promise.all(
      ["network", "secrets", "budget"].map((about) =>
        structured(assistant, "get_status", { about }),
      ),
    );
    return [network?.allowed, secrets, budget].map(
      (part) => (part as { state: string }).state === "not_told_here",
    );
  };
  expect(await kept()).toEqual([true, true, true]);
  await client.query(
    "UPDATE memberships SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2",
    [workspaceId, userId],
  );
  expect(await kept()).toEqual([false, false, false]);
});

test("[보안] the assistant finds the work its person asked of it, and no one else's", async () => {
  await running(assistant);
  const { world, askedFor } = assistant;
  const word = `find${randomUUID().slice(0, 8)}`;
  const theirs = async (dm: Awaited<ReturnType<typeof world.person>>) => {
    return (await askedFor(dm, word)).sessionId;
  };
  await theirs(await world.person({ linked: false }));
  const found = async () => {
    const told = await structured(assistant, "find_work", { words: [word] });
    return (told.works as { id: string }[]).map(({ id }) => id);
  };
  expect(await found()).toEqual([]);
  const own = await theirs(assistant.dm);
  expect(await found()).toEqual([own]);
});
