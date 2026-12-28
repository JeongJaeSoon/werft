import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { givenDigests } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresAssistantWebAddresses,
  createPostgresWorkspaceMcpEgressStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  receipts,
  sessions,
  webAddresses,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";

const NOTE = "https://note.example/b";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let assistant: Awaited<ReturnType<typeof working>>;
let agent: typeof assistant;

/** A worker on a person's session, with one connected server it may call. */
async function working(kind: "assistant" | "agent") {
  const world = await dmTalkWorld(db, kind);
  const { workspaceId } = world;
  const serverId = randomUUID();
  const url = "https://notes.example.com/mcp";
  const readAt = new Date();
  await db.insert(workspaceMcpServers).values({
    toolsReadAt: readAt,
    toolsHintsReadAt: readAt,
    id: serverId,
    workspaceId,
    name: "notes",
    url,
    authKind: "none",
    network: "public",
    tools: [
      { name: "look", description: null },
      { name: "keep", description: null },
    ],
    toolsReadOnly: ["look"],
    toolDefault: "allow_all",
  });
  await db.insert(workspaceMcpConnections).values({
    serverId,
    subject: "workspace",
    state: "active",
    connectedAt: new Date(),
  });
  const dm = await world.person({ linked: false });
  const { sessionId } = await dmWork(db, world).askedFor(dm, "look into it");
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
    workspace_mcp: true,
    werft_mcp: true,
    permission_rules: true,
  });
  await db
    .update(sessions)
    .set({
      workspaceMcpStart: {
        servers: [
          {
            id: serverId,
            name: "notes",
            url,
            tools: ["mcp__notes__look", "mcp__notes__keep"],
          },
        ],
      },
    })
    .where(eq(sessions.id, sessionId));
  await gateway.nextInput(worker.principal, worker.scope);
  const access = claimed.runtime_config.mcp_servers?.[0]?.access;
  if (access === undefined) throw new Error("the claim names no server");
  return { sessionId, access };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, testSessionCatalog(), {
    workspaceMcp: {
      store: createPostgresWorkspaceMcpEgressStore(db),
      credentialFor: async () => ({ kind: "none" }),
      tools: async () => ({ refused: null, shared: false }),
    },
    werftMcp: { grantKey: async () => new Uint8Array(32), tools: [] },
    webAddresses: createPostgresAssistantWebAddresses(db),
  });
  assistant = await working("assistant");
  agent = await working("agent");
}, 60_000);
afterAll(() => client.close());

type Question = Parameters<WorkerGateway["authorizeMcpEgress"]>[0];

/** How the gateway answers one call of a tool, in a word or two. */
const call = (
  from: typeof assistant,
  over: Partial<Question> & { tool?: string } = {},
) => {
  const { tool = "look", ...rest } = over;
  return gateway
    .authorizeMcpEgress({
      ...from.access,
      server: "notes",
      rpc: { method: "tools/call", tool },
      regrant: false,
      registeredUpstream: true,
      ...rest,
    })
    .then(
      (grant) => (grant.notes_addresses ? "granted, noted" : "granted"),
      (error: { reasonCode?: string }) => error.reasonCode ?? String(error),
    );
};
const kept = (from: typeof assistant) =>
  db
    .select({ kind: webAddresses.kind })
    .from(webAddresses)
    .where(eq(webAddresses.sessionId, from.sessionId));
const calls = async (from: typeof assistant) => {
  const ofSession = sql`${receipts.targetRef} ->> 'session_id' = ${from.sessionId}`;
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(and(eq(receipts.operation, "call_mcp"), ofSession));
  return rows.length;
};

test("[보안] the assistant's call goes out only once it says what goes in", async () => {
  expect(await call(assistant)).toBe("tool_input_required");
  expect([await calls(assistant), await kept(assistant)]).toEqual([0, []]);
  expect(await call(agent)).toBe("granted");
  expect(await kept(agent)).toEqual([]);
});

test("[보안] and that is kept with the call, or the call does not go", async () => {
  const given = givenDigests({ text: `keep ${NOTE}` });
  await client.exec(`
    CREATE FUNCTION no_addresses() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'not kept'; END $$;
    CREATE TRIGGER no_addresses BEFORE INSERT ON web_addresses
      FOR EACH ROW EXECUTE FUNCTION no_addresses();`);
  const before = await calls(assistant);
  for (const server of ["notes", "werft"]) {
    expect(await call(assistant, { given, server })).toContain("Failed query");
  }
  expect(await calls(assistant)).toBe(before);
  await client.exec("DROP TRIGGER no_addresses ON web_addresses");
  expect(await call(assistant, { given })).toBe("granted, noted");
  expect(await calls(assistant)).toBe(before + 1);
  const kinds = (await kept(assistant)).map(({ kind }) => kind);
  expect(kinds.sort()).toEqual(["given", "host", "value"]);
});

test("[보안] a built-in tool's is kept too, but for the page reader's", async () => {
  const before = (await kept(assistant)).length;
  const werft = { server: "werft", tool: "send_files" };
  expect(await call(assistant, werft)).toBe("tool_input_required");
  const given = givenDigests({ comment: "https://file.example/c" });
  expect(await call(assistant, { ...werft, given })).toBe("granted");
  expect((await kept(assistant)).length).toBe(before + 3);
  const reader = { server: "werft", tool: "read_web_page" };
  expect(await call(assistant, reader)).toBe("granted");
});

test("only what a tool that reads answers with is told of, and only the assistant's", async () => {
  const given = givenDigests({});
  expect(await call(assistant, { given, tool: "keep" })).toBe("granted");
  expect(await call(assistant, { regrant: true })).toBe("granted, noted");
  expect(await call(agent, { given })).toBe("granted");
  expect(await kept(agent)).toEqual([]);
});
