import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { webAddressesIn } from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { deleteTopicContents } from "../conversations/topic-contents.ts";
import { createPostgresWebTaskDrafts } from "../conversations/web-task-drafts.ts";
import { createPostgresSessionPurge } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { webAddresses } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { sendInput } from "../testing/sessions.ts";
import { testBox } from "../testing/web-address-key.ts";
import type { WebAddressBox } from "./web-address-key.ts";
import {
  createPostgresAssistantWebAddresses,
  keepAnsweredAddresses,
  keepSentAddresses,
  webAddressKindOf,
} from "./web-addresses.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let dm: Awaited<ReturnType<typeof world.person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  work = dmWork(db, world);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  dm = await world.person();
});

/** A session of the person's, by the real start. */
async function session(asked = "look into it") {
  const { sessionId, topicId } = await work.askedFor(dm, asked);
  const place = { personId: dm.userId as string, sessionId };
  const { keepFound } = createPostgresAssistantWebAddresses(db, testBox);
  const found = (kind: "met" | "ask", text: string) =>
    keepFound({
      sessionId,
      met: [],
      ask: [],
      [kind]: [...webAddressesIn(text)],
    });
  const { caller } = work.effects(dm);
  return {
    sessionId,
    topicId,
    /** Written in the session itself, signed in on the web. */
    wrote: (text: string) =>
      sendInput(
        db,
        {
          ...caller,
          actor: { ...caller.actor, webSessionId: randomUUID() },
        } as unknown as Parameters<typeof sendInput>[1],
        sessionId,
        text,
      ),
    searched: (text: string) => found("met", text),
    answered: (text: string) => found("ask", text),
    came: (address: string, box: WebAddressBox = testBox) =>
      webAddressKindOf(db, box, place, address),
  };
}

const A = "https://a.example/page?id=1";

test("an address the person wrote is met, wherever they wrote it", async () => {
  const one = await session(`read ${A} for me`);
  expect(await one.came(A)).toBe("met");
  await one.wrote("and b.example/more too");
  expect(await one.came("https://b.example/more")).toBe("met");
  const { turnId } = await dm.writeOnWeb("go on with https://c.example/");
  await dm.askedForWork(turnId, one.sessionId);
  expect(await one.came("https://c.example/")).toBe("met");
});

test("one in a drafted task is met once its person starts the text they were shown", async () => {
  const B = "https://b.example/list";
  const one = await session();
  const { turnId } = await dm.writeOnWeb("then do that");
  await dm.askedForWork(turnId);
  await db.insert(schema.webTaskDrafts).values({
    turnId,
    body: `read ${A} and ${B}`,
    sources: { direct: [], inherited: [] },
  });
  expect(await one.came(A)).toBeNull();
  const start = {
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    conversationId: dm.conversationId,
    requesterUserId: dm.userId,
    turnId,
    draft: `read ${A} and ${B}`,
    text: `read ${A}`,
  };
  const { start: started } = createPostgresWebTaskDrafts(db, testBox);
  expect(await started({ ...start, draft: B })).toBe("conflict");
  expect(await one.came(A)).toBeNull();
  expect(await started(start)).toBe("started");
  expect(await one.came(A)).toBe("met");
  // Taken out before they started it.
  expect(await one.came(B)).toBeNull();
});

test("only the very address is met, and only by its own person's session", async () => {
  const one = await session(`read ${A}`);
  for (const near of [
    `${A}&more=1`,
    "https://a.example/page?id=2",
    "https://a.example/Page?id=1",
    "https://a.example/page",
  ]) {
    expect([near, await one.came(near)]).toEqual([near, null]);
  }
  dm = await world.person();
  expect(await (await session()).came(A)).toBeNull();
});

test("what one session found is not met in the person's next", async () => {
  const one = await session();
  await one.searched(A);
  expect(await one.came(A)).toBe("met");
  expect(await (await session()).came(A)).toBeNull();
});

test("no other agent's session or talk keeps an address", async () => {
  const other = await dmTalkWorld(db);
  const theirs = await other.person();
  const { turnId } = await theirs.writeOnWeb(`read ${A}`);
  await theirs.askedForWork(turnId);
  const opened = dmWork(db, other);
  await opened.effects(theirs).spawn(turnId);
  const [thread] = await opened.threadsOf(theirs);
  const sessionId = thread?.session_id as string;
  await opened.saidInThread(theirs, sessionId, A);
  await keepSentAddresses(
    db,
    testBox,
    { sessionId, requesterId: theirs.userId },
    [A],
  );
  await keepAnsweredAddresses(
    db,
    testBox,
    sessionId,
    { actor_user_id: theirs.userId },
    { answers: [{ free_text: A }] },
  );
  const { keepFound } = createPostgresAssistantWebAddresses(db, testBox);
  await keepFound({ sessionId, met: [A], ask: [A] });
  expect(await kept(theirs.userId)).toEqual([]);
});

test("what goes into a session in no one's name, or another's, is not its person's words", async () => {
  const { sessionId, came } = await session();
  for (const requesterId of [null, (await world.person()).userId]) {
    await keepSentAddresses(db, testBox, { sessionId, requesterId }, [A]);
    expect(await came(A)).toBeNull();
  }
  await keepSentAddresses(db, testBox, { sessionId, requesterId: dm.userId }, [
    A,
  ]);
  expect(await came(A)).toBe("met");
});

const kept = (personId: string) =>
  db
    .select({ kind: webAddresses.kind })
    .from(webAddresses)
    .where(eq(webAddresses.personId, personId));

test("[보안] what is kept is no address, and is not the same for two people", async () => {
  const digests = async () => {
    const one = await session(`read ${A}`);
    await one.answered("https://told.example/x");
    const rows = await db
      .select()
      .from(webAddresses)
      .where(eq(webAddresses.personId, dm.userId));
    const shown = JSON.stringify(rows, (_, value) =>
      typeof value === "bigint" ? String(value) : value,
    );
    expect(shown).not.toMatch(/(a|told)\.example/);
    return rows.map(({ digest }) => Buffer.from(digest).toString("hex"));
  };
  const first = await digests();
  dm = await world.person();
  const second = await digests();
  expect(first.length).toBeGreaterThan(1);
  expect(first.filter((digest) => second.includes(digest))).toEqual([]);
});

test("one a connected tool gave is asked about, unless it is met too", async () => {
  const one = await session();
  await one.answered(A);
  expect(await one.came(A)).toBe("ask");
  expect(await one.came(`${A}&more=1`)).toBeNull();
  await one.answered(`${A} https://b.example/`);
  await one.searched(A);
  expect(await one.came(A)).toBe("met");
  expect(await one.came("https://b.example/")).toBe("ask");
  await one.wrote("read https://b.example/ then");
  expect(await one.came("https://b.example/")).toBe("met");
  await one.answered(A);
  expect(await one.came(A)).toBe("met");
});

test("what a person writes as the answer to a question is their words, and another's is not", async () => {
  const one = await session();
  const answer = { answers: [{ free_text: `this one: ${A}` }, {}] };
  const other = await world.person();
  for (const actor of [null, { actor_user_id: other.userId }]) {
    await keepAnsweredAddresses(db, testBox, one.sessionId, actor, answer);
    expect(await one.came(A)).toBeNull();
  }
  await keepAnsweredAddresses(
    db,
    testBox,
    one.sessionId,
    { actor_user_id: dm.userId },
    answer,
  );
  expect(await one.came(A)).toBe("met");
});

test("more addresses than a statement holds are all kept", async () => {
  const one = await session();
  const many = Array.from(
    { length: 5_000 },
    (_, i) => `https://a.example/${i}`,
  );
  await one.answered(many.join(" "));
  expect(await one.came("https://a.example/0")).toBe("ask");
  expect(await one.came("https://a.example/4999")).toBe("ask");
});

test("[보안] a session's and a talk's go when they are deleted", async () => {
  const one = await session(`read ${A}`);
  await one.answered("https://told.example/");
  const left = async () =>
    rowsOf<{ of_session: number; of_topic: number }>(
      await db.execute(sql`
        SELECT count(session_id)::int AS of_session,
          count(topic_id)::int AS of_topic
        FROM web_addresses WHERE person_id = ${dm.userId}::uuid`),
    )[0];
  expect(await left()).toEqual({ of_session: 1, of_topic: 1 });
  await seedSessionCleanup(db, {
    sessionId: one.sessionId,
    workspaceId: world.workspaceId,
    state: "purging",
  });
  await createPostgresSessionPurge(db, "disabled").rows(one.sessionId);
  expect(await left()).toEqual({ of_session: 0, of_topic: 1 });
  await deleteTopicContents(
    db,
    sql`SELECT id FROM conversation_topics
      WHERE conversation_id = ${dm.conversationId}::uuid`,
    [],
  );
  expect(await left()).toEqual({ of_session: 0, of_topic: 0 });
});
