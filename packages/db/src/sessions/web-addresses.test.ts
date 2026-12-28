import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerEvent } from "@werft-ai/contracts";
import {
  givenDigests,
  webAddressDigests,
  webAddressesIn,
} from "@werft-ai/system/web-addresses";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { keepAnsweredAddresses } from "../conversations/assistant-words.ts";
import { deleteTopicContents } from "../conversations/topic-contents.ts";
import { createPostgresWebTaskDrafts } from "../conversations/web-task-drafts.ts";
import {
  createPostgresSessionPurge,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { webAddresses } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { claimLaunch, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  keepGivenToTool,
  keepMetAddresses,
  keepSentAddresses,
  sessionMetAddress,
  type WebAddressSource,
} from "./web-addresses.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let dm: Awaited<ReturnType<typeof world.person>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, "assistant");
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
  const found = (source: WebAddressSource, text: string) =>
    db.transaction((tx) =>
      keepMetAddresses(
        tx,
        place,
        source,
        [...webAddressesIn(text)].map(webAddressDigests),
      ),
    );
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
    searched: (text: string) => found("search", text),
    linked: (text: string) => found("page", text),
    answered: (text: string) => found("tool", text),
    given: (input: unknown) =>
      db.transaction((tx) => keepGivenToTool(tx, place, givenDigests(input))),
    met: (address: string) => sessionMetAddress(db, place, address),
  };
}

/** The worker's engine says `text` in the session, or gives a tool `input`. */
async function engineWrote(
  sessionId: string,
  content: { type: "text"; text: string } | { type: "tool_use"; input: object },
) {
  const gateway = testWorkerGateway(db, testSessionCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const { scope } = worker;
  const block =
    content.type === "text" ? content : { ...content, id: "t1", name: "Bash" };
  const committed = await createPostgresWorkerUnitOfWork(db).commitEventsAtomic(
    {
      fence: {
        sessionId,
        attemptId: scope.attempt_id,
        leaseEpoch: scope.lease_epoch,
        executionGeneration: scope.execution_generation,
        authRevision: scope.auth_revision,
      },
      turnId: null,
      now: new Date(),
      events: [
        {
          event: content.type === "text" ? "assistant" : "tool_use",
          data: { type: "assistant", message: { content: [block] } },
          source_sequence: 1,
          occurred_at: new Date().toISOString(),
        } as WorkerEvent,
      ],
      neutral: () =>
        content.type === "text"
          ? { text: content.text }
          : { tool_call: { id: "t1", name: "Bash", input: content.input } },
    },
  );
  expect(committed.outcome).toBe("ok");
}

const A = "https://a.example/page?id=1";

test("an address the person wrote is met, wherever they wrote it", async () => {
  const one = await session(`read ${A} for me`);
  expect(await one.met(A)).toBe(true);
  await one.wrote("and b.example/more too");
  expect(await one.met("https://b.example/more")).toBe(true);
  const { turnId } = await dm.writeOnWeb("go on with https://c.example/");
  await dm.askedForWork(turnId, one.sessionId);
  expect(await one.met("https://c.example/")).toBe(true);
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
  expect(await one.met(A)).toBe(false);
  const start = {
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    conversationId: dm.conversationId,
    requesterUserId: dm.userId,
    turnId,
    draft: `read ${A} and ${B}`,
    text: `read ${A}`,
  };
  const { start: started } = createPostgresWebTaskDrafts(db);
  expect(await started({ ...start, draft: B })).toBe("conflict");
  expect(await one.met(A)).toBe(false);
  expect(await started(start)).toBe("started");
  expect(await one.met(A)).toBe(true);
  // Taken out before they started it.
  expect(await one.met(B)).toBe(false);
});

test("only the very address is met, and only by its own person's session", async () => {
  const one = await session(`read ${A}`);
  for (const near of [
    `${A}&more=1`,
    "https://a.example/page?id=2",
    "https://a.example/Page?id=1",
    "https://a.example/page",
  ]) {
    expect([near, await one.met(near)]).toEqual([near, false]);
  }
  dm = await world.person();
  expect(await (await session()).met(A)).toBe(false);
});

test("what one session found is not met in the person's next", async () => {
  const one = await session();
  await one.searched(A);
  expect(await one.met(A)).toBe(true);
  expect(await (await session()).met(A)).toBe(false);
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
  await keepSentAddresses(db, { sessionId, requesterId: theirs.userId }, [A]);
  await engineWrote(sessionId, { type: "text", text: A });
  await keepAnsweredAddresses(db, turnId, A);
  expect(await kept(theirs.userId)).toEqual([]);
});

test("what goes into a session in no one's name, or another's, is not its person's words", async () => {
  const { sessionId, met } = await session();
  for (const requesterId of [null, (await world.person()).userId]) {
    await keepSentAddresses(db, { sessionId, requesterId }, [A]);
    expect(await met(A)).toBe(false);
  }
  await keepSentAddresses(db, { sessionId, requesterId: dm.userId }, [A]);
  expect(await met(A)).toBe(true);
});

const kept = (personId: string) =>
  db
    .select({ kind: webAddresses.kind })
    .from(webAddresses)
    .where(eq(webAddresses.personId, personId));

test.each([
  ["whole", { page: A }],
  ["inside a sentence", { text: `keep ${A} for later` }],
  ["without its scheme", { text: "keep a.example/page?id=1 for later" }],
  ["escaped", { text: "https://a.example/pag%65?id=1" }],
])(
  "an address the assistant put into a tool, %s, is not met when a tool gives it back",
  async (_, input) => {
    const one = await session();
    await one.given(input);
    await one.answered(A);
    expect(await one.met(A)).toBe(false);
    // Nor in the person's next session, nor as a link of a page.
    const next = await session();
    await next.answered(A);
    await next.linked(A);
    expect(await next.met(A)).toBe(false);
  },
);

test("nor is one a search gives back that its own input held", async () => {
  const one = await session();
  await one.given({ query: `about ${A}` });
  await one.searched(`${A} https://other.example/`);
  expect(await one.met(A)).toBe(false);
  expect(await one.met("https://other.example/")).toBe(true);
});

test("nor one on a host, or with a value behind its ?, that went into a tool of the session", async () => {
  const one = await session();
  await one.given({ host: "h.example", note: "Quarterly numbers" });
  const onHost = "https://h.example/any";
  const withValue = "https://v.example/?q=quarterly%20numbers";
  const neither = "https://n.example/quarterly";
  await one.answered(`${onHost} ${withValue} ${neither}`);
  expect(await one.met(onHost)).toBe(false);
  expect(await one.met(withValue)).toBe(false);
  expect(await one.met(neither)).toBe(true);
  // Another session put neither in.
  const next = await session();
  await next.answered(`${onHost} ${withValue}`);
  expect(await next.met(onHost)).toBe(true);
  expect(await next.met(withValue)).toBe(true);
});

test("nor one that went into a tool, or was said, inside another", async () => {
  const one = await session();
  const inside = (address: string) =>
    `https://go.example/?to=${encodeURIComponent(address)}`;
  await one.given({ note: inside(A) });
  await engineWrote(one.sessionId, {
    type: "text",
    text: inside("https://said.example/x"),
  });
  const next = await session();
  await next.answered(`${A} https://said.example/x https://other.example/`);
  expect(await next.met(A)).toBe(false);
  expect(await next.met("https://said.example/x")).toBe(false);
  expect(await next.met("https://other.example/")).toBe(true);
});

test("common words of a query close no address found by them", async () => {
  const one = await session();
  await one.given({ query: "docs" });
  await one.given({ query: "결제" });
  const found = ["https://docs.example/docs/pay", "https://pay.example/결제"];
  await one.searched(found.join(" "));
  await one.answered("https://wiki.example/docs");
  for (const address of [...found, "https://wiki.example/docs"]) {
    expect(await one.met(new URL(address).href)).toBe(true);
  }
});

test("an address met before stays met after it is put into a tool", async () => {
  const one = await session("read https://given.example/x?y=1");
  await one.searched(A);
  for (const address of [A, "https://given.example/x?y=1"]) {
    await one.given({ memo: `see ${address}` });
    await one.answered(address);
    expect(await one.met(address)).toBe(true);
  }
  // It was not of the assistant's making, so another session may meet it.
  const next = await session();
  await next.answered(A);
  expect(await next.met(A)).toBe(true);
});

test("one the person writes is met, though the assistant had put it into a tool", async () => {
  const one = await session();
  await one.given({ memo: A });
  await one.wrote(`read ${A}`);
  expect(await one.met(A)).toBe(true);
});

test("an address in what the assistant says is not met, there or when a tool gives it back", async () => {
  const one = await session();
  await engineWrote(one.sessionId, { type: "text", text: `see ${A}` });
  expect(await one.met(A)).toBe(false);
  const next = await session();
  await next.answered(A);
  expect(await next.met(A)).toBe(false);
});

test("nor one it wrote with a tool of the worker's own, or in the talk", async () => {
  const one = await session();
  await engineWrote(one.sessionId, {
    type: "tool_use",
    input: { command: `echo ${A} > note` },
  });
  const { turnId } = await dm.writeOnWeb("hello");
  await keepAnsweredAddresses(db, turnId, "see https://talk.example/a");
  const next = await session();
  await next.answered(`${A} https://talk.example/a`);
  expect(await next.met(A)).toBe(false);
  expect(await next.met("https://talk.example/a")).toBe(false);
});

test("a source an answer quotes may be met again in the next session", async () => {
  const one = await session();
  await one.searched(A);
  await engineWrote(one.sessionId, { type: "text", text: `source: ${A}` });
  const { turnId } = await dm.writeOnWeb("and?");
  await keepAnsweredAddresses(db, turnId, `source: ${A}`);
  const next = await session();
  await next.answered(A);
  expect(await next.met(A)).toBe(true);
});

test("[보안] what is kept is no address, and is not the same for two people", async () => {
  const digests = async () => {
    const one = await session(`read ${A}`);
    await one.given({ note: "short" });
    const rows = await db
      .select()
      .from(webAddresses)
      .where(eq(webAddresses.personId, dm.userId));
    expect(JSON.stringify(rows)).not.toContain("a.example");
    return rows.map((row) => Buffer.from(row.digest).toString("hex"));
  };
  const first = await digests();
  dm = await world.person();
  const second = await digests();
  expect(first.length).toBeGreaterThan(1);
  expect(first.filter((digest) => second.includes(digest))).toEqual([]);
});

test("[보안] a session's and a talk's go when they are deleted", async () => {
  const one = await session(`read ${A}`);
  await one.given({ note: "https://made.example/" });
  const left = async () =>
    rowsOf<{ of_session: number; of_topic: number }>(
      await db.execute(sql`
        SELECT count(session_id)::int AS of_session,
          count(topic_id)::int AS of_topic
        FROM web_addresses WHERE person_id = ${dm.userId}::uuid`),
    )[0];
  expect(await left()).toEqual({ of_session: 3, of_topic: 1 });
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
