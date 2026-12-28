import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerGateway } from "@werft-ai/platform";
import { givenDigests } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { webAddresses } from "../schema.ts";
import {
  callGateway,
  callsOut,
  callTool,
  type NotesWorker,
  workingOnNotes,
} from "../testing/assistant-calls.ts";

const NOTE = "https://note.example/b";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let assistant: NotesWorker;
let agent: NotesWorker;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
  assistant = await workingOnNotes(db, gateway, "assistant");
  agent = await workingOnNotes(db, gateway, "agent");
}, 60_000);
afterAll(() => client.close());

const call = (from: NotesWorker, over: Parameters<typeof callTool>[2] = {}) =>
  callTool(gateway, from, over);
const calls = (from: NotesWorker) => callsOut(db, from);
const kept = (from: NotesWorker) =>
  db
    .select({ kind: webAddresses.kind })
    .from(webAddresses)
    .where(eq(webAddresses.sessionId, from.sessionId));

test("[보안] the assistant's call goes out only once it says what goes in", async () => {
  expect(await call(assistant)).toBe("tool_input_required");
  expect([await calls(assistant), await kept(assistant)]).toEqual([0, []]);
  expect(await call(agent)).toBe("granted");
  expect(await kept(agent)).toEqual([]);
});

test("a proxy that cannot say it is told to be upgraded, for the assistant alone", async () => {
  for (const tool of ["look", "keep"]) {
    expect(await call(assistant, { toolInput: false, tool })).toContain(
      "upgrade the proxy",
    );
  }
  const old = { toolInput: false, tool: "keep" };
  expect(await call(agent, old)).toBe("granted");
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
  expect(await call(assistant, { regrant: true })).toBe("granted, noted");
  expect(await call(agent, { given })).toBe("granted");
  expect(await kept(agent)).toEqual([]);
});
