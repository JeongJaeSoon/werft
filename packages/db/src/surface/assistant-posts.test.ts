import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { webAddressDigests } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { webAddresses } from "../schema.ts";
import {
  keepMetAddresses,
  sessionMetAddress,
} from "../sessions/web-addresses.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { testBox } from "../testing/web-address-key.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

const CONSOLE = "https://werft.example";
const posts = (secretKey: typeof testBox | null = testBox) =>
  createPostgresSlackOutboxStore(db, { secretKey, consoleOrigin: CONSOLE });
const inBlocks = (text: string) => ({
  text: "",
  blocks: [{ type: "section", text: { type: "mrkdwn", text } }],
});

async function working(kind: "assistant" | "agent") {
  const world = await dmTalkWorld(db, { kind });
  const dm = await world.person();
  const work = dmWork(db, world);
  const { sessionId } = await work.askedFor(dm, "look into it");
  const { turnId } = await dm.writeOnWeb("and?");
  const kept = async () =>
    (
      await db
        .select({ kind: webAddresses.kind })
        .from(webAddresses)
        .where(eq(webAddresses.personId, dm.userId))
    ).map((row) => row.kind);
  /** Whether a session of the person's meets it as a tool answers with it. */
  const answered = async (address: string) => {
    const next = await work.askedFor(dm, "go on");
    const place = {
      personId: dm.userId as string,
      sessionId: next.sessionId,
    };
    await keepMetAddresses(db, testBox, place, "tool", [
      webAddressDigests(address),
    ]);
    return sessionMetAddress(db, testBox, place, address);
  };
  return { sessionId, turnId, kept, answered };
}

test("[보안] what a post of the assistant's shows is its own words, in its text or its blocks, of a session or of the talk", async () => {
  const { sessionId, turnId, answered } = await working("assistant");
  const { keepWords } = posts();
  const [one, two] = ["https://one.example/x", "https://two.example/x"];
  await keepWords(
    { sessionId, conversationTurnId: null },
    { text: `see <${one}|${one}>`, blocks: [] },
  );
  await keepWords(
    { sessionId: null, conversationTurnId: turnId },
    inBlocks(`<${two}|${two}>`),
  );
  expect(await answered(one)).toBe(false);
  expect(await answered(two)).toBe(false);
  expect(await answered("https://three.example/x")).toBe(true);
});

test("the console's own links are Werft's words", async () => {
  const { sessionId, kept } = await working("assistant");
  await posts().keepWords(
    { sessionId, conversationTurnId: null },
    inBlocks(`<${CONSOLE}/sessions/1|Open>`),
  );
  expect(await kept()).toEqual([]);
});

test("a post of any other agent's keeps none, and needs no key", async () => {
  const { sessionId, turnId, kept } = await working("agent");
  const post = inBlocks("https://one.example/x");
  const { keepWords } = posts(null);
  await keepWords({ sessionId, conversationTurnId: null }, post);
  await keepWords({ sessionId: null, conversationTurnId: turnId }, post);
  await keepWords({ sessionId: null, conversationTurnId: null }, post);
  expect(await kept()).toEqual([]);
});

test("[보안] without the key to keep it by, a post of the assistant's fails", async () => {
  const { sessionId } = await working("assistant");
  await expect(
    posts(null).keepWords(
      { sessionId, conversationTurnId: null },
      inBlocks("https://one.example/x"),
    ),
  ).rejects.toThrow("the key for web addresses did not open");
});
