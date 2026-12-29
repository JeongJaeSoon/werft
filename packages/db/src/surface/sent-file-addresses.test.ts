import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AttemptId, SessionId } from "@werft-ai/contracts";
import type { SentFilesTurn } from "@werft-ai/platform";
import { webAddressDigests } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionSentFiles, turns, webAddresses } from "../schema.ts";
import {
  assistantsPerson,
  createPostgresAssistantWebAddresses,
  sessionMetAddress,
} from "../sessions/web-addresses.ts";
import {
  callGateway,
  type NotesWorker,
  workingOnNotes,
} from "../testing/assistant-calls.ts";
import { testBox } from "../testing/web-address-key.ts";
import { createPostgresSentFiles } from "./slack-sent-files.ts";

const WRITTEN = "https://report.example/made-up";
const told = [webAddressDigests(WRITTEN)].map(({ exact, loose }) => ({
  exact,
  loose,
}));

let client: PGlite;
let db: Database;
let assistant: NotesWorker;
let agent: NotesWorker;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const gateway = callGateway(db);
  assistant = await workingOnNotes(db, gateway, "assistant");
  agent = await workingOnNotes(db, gateway, "agent");
}, 60_000);
afterAll(() => client.close());

const store = () => createPostgresSentFiles(db, testBox);

/** A file its session's turn picked, stored and yet to be checked. */
async function picked(from: NotesWorker) {
  const id = randomUUID();
  const turn: SentFilesTurn = {
    sessionId: from.sessionId as SessionId,
    attemptId: from.worker.scope.attempt_id as AttemptId,
    turn: Number(from.turnId),
  };
  await db.insert(sessionSentFiles).values({
    id,
    sessionId: turn.sessionId,
    turnSequence: turn.turn,
    attemptId: turn.attemptId,
    position: 0,
    path: `out/${id}.csv`,
    objectKey: id,
    sha256: id,
    bytes: 1,
  });
  const state = async () => {
    const [row] = await db
      .select({ state: sessionSentFiles.state, kept: sessionSentFiles.kept })
      .from(sessionSentFiles)
      .where(eq(sessionSentFiles.id, id));
    return row?.kept ?? row?.state;
  };
  return { turn, found: [{ id, found: "clear" as const }], state };
}

const kinds = async (from: NotesWorker) =>
  (
    await db
      .select({ kind: webAddresses.kind })
      .from(webAddresses)
      .where(eq(webAddresses.sessionId, from.sessionId))
  ).map(({ kind }) => kind);

test("[보안] a file of the assistant's goes out only once the addresses in it are told", async () => {
  const untold = await picked(assistant);
  await store().checked(untold.turn, untold.found);
  expect(await untold.state()).toBe("unchecked");

  const none = await picked(assistant);
  await store().checked(none.turn, none.found, []);
  expect(await none.state()).toBe("clear");
  expect(await kinds(assistant)).toEqual([]);

  const other = await picked(agent);
  await store().checked(other.turn, other.found);
  expect(await other.state()).toBe("clear");
});

test("[보안] and kept: a file whose addresses are not stays in the session", async () => {
  await client.exec(`
    CREATE FUNCTION no_addresses() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'not kept'; END $$;
    CREATE TRIGGER no_addresses BEFORE INSERT ON web_addresses
      FOR EACH ROW EXECUTE FUNCTION no_addresses();`);
  const { turn, found, state } = await picked(assistant);
  await expect(store().checked(turn, found, told)).rejects.toThrow();
  expect(await state()).toBe("picked");
  await client.exec("DROP TRIGGER no_addresses ON web_addresses");
  await store().checked(turn, found, told);
  expect(await state()).toBe("clear");
  expect(await kinds(assistant)).toEqual(["said"]);
});

test("[보안] an address the assistant wrote in a file is its own words when a tool answers with it", async () => {
  const personId = await assistantsPerson(db, assistant.sessionId);
  if (personId === null) throw new Error("no person");
  const other = "https://other.example/page";
  await createPostgresAssistantWebAddresses(db, testBox).keepFound({
    sessionId: assistant.sessionId,
    source: "tool",
    found: [WRITTEN, other].map(webAddressDigests),
  });
  const place = { personId, sessionId: assistant.sessionId };
  expect(await sessionMetAddress(db, testBox, place, WRITTEN)).toBe(false);
  expect(await sessionMetAddress(db, testBox, place, other)).toBe(true);
});

test("the worker is asked for the addresses in the assistant's files alone", async () => {
  for (const [from, notes] of [
    [assistant, true],
    [agent, false],
  ] as const) {
    const { turn } = await picked(from);
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.sessionId, from.sessionId));
    const { files, notesAddresses } = await store().unchecked(turn);
    expect([files.length, notesAddresses]).toEqual([1, notes]);
  }
});
