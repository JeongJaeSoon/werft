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
  createPostgresAgentStore,
  createPostgresSessionPurge,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { webAddresses } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { claimLaunch, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { testBox } from "../testing/web-address-key.ts";
import type { WebAddressBox } from "./web-address-key.ts";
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
  const found = (source: WebAddressSource, text: string) =>
    db.transaction((tx) =>
      keepMetAddresses(
        tx,
        testBox,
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
      db.transaction((tx) =>
        keepGivenToTool(tx, testBox, place, givenDigests(input)),
      ),
    met: (address: string, box: WebAddressBox = testBox) =>
      sessionMetAddress(db, box, place, address),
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
  const work = createPostgresWorkerUnitOfWork(db, { secretKey: testBox });
  const committed = await work.commitEventsAtomic({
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
  });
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
  const { start: started } = createPostgresWebTaskDrafts(db, testBox);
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
  await keepSentAddresses(
    db,
    testBox,
    { sessionId, requesterId: theirs.userId },
    [A],
  );
  await engineWrote(sessionId, { type: "text", text: A });
  await keepAnsweredAddresses(db, testBox, turnId, A);
  expect(await kept(theirs.userId)).toEqual([]);
});

test("what goes into a session in no one's name, or another's, is not its person's words", async () => {
  const { sessionId, met } = await session();
  for (const requesterId of [null, (await world.person()).userId]) {
    await keepSentAddresses(db, testBox, { sessionId, requesterId }, [A]);
    expect(await met(A)).toBe(false);
  }
  await keepSentAddresses(db, testBox, { sessionId, requesterId: dm.userId }, [
    A,
  ]);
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
  const next = await session();
  await next.searched(A);
  expect(await next.met(A)).toBe(true);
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
  // A search answers with pages it knows, and not with what it is given.
  await one.searched(withValue);
  expect(await one.met(withValue)).toBe(true);
  // Another session put no value in; the host was the assistant's before.
  const next = await session();
  await next.answered(`${onHost} ${withValue}`);
  expect(await next.met(onHost)).toBe(false);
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
  await keepAnsweredAddresses(
    db,
    testBox,
    turnId,
    "see https://talk.example/a",
  );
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
  await keepAnsweredAddresses(db, testBox, turnId, `source: ${A}`);
  const next = await session();
  await next.answered(A);
  expect(await next.met(A)).toBe(true);
});

test("[보안] what is kept is no address, and is not the same for two people", async () => {
  const digests = async () => {
    const one = await session(`read ${A}`);
    await one.given({ note: "short", made: "https://made.example/x" });
    const rows = await db
      .select()
      .from(webAddresses)
      .where(eq(webAddresses.personId, dm.userId));
    const shown = JSON.stringify(rows, (_, value) =>
      typeof value === "bigint" ? String(value) : value,
    );
    expect(shown).not.toMatch(/(a|made)\.example/);
    return rows.flatMap(({ digest, beginnings }) => [
      Buffer.from(digest).toString("hex"),
      ...(beginnings ?? []).map(String),
    ]);
  };
  const first = await digests();
  dm = await world.person();
  const second = await digests();
  expect(first.length).toBeGreaterThan(1);
  expect(first.filter((digest) => second.includes(digest))).toEqual([]);
});

const MADE = "https://made.example/x?q=1";

/** The purge both the cleanup of unused sessions and a deletion end in. */
async function purge(sessionId: string) {
  await seedSessionCleanup(db, {
    sessionId,
    workspaceId: world.workspaceId,
    state: "purging",
  });
  return createPostgresSessionPurge(db, "disabled").rows(sessionId);
}

const deleteTalk = () =>
  deleteTopicContents(
    db,
    sql`SELECT id FROM conversation_topics
      WHERE conversation_id = ${dm.conversationId}::uuid`,
    [],
  );

const written = async () =>
  rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT * FROM written_web_addresses
      WHERE person_id = ${dm.userId}::uuid`),
  );

test("[보안] a session's and a talk's go when they are deleted, and of those the assistant wrote whose and a digest stay", async () => {
  const one = await session(`read ${A}`);
  await one.given({ note: MADE });
  const { turnId } = await dm.writeOnWeb("and?");
  await keepAnsweredAddresses(db, testBox, turnId, "see https://said.example/");
  const left = async () =>
    rowsOf<{ of_session: number; of_topic: number }>(
      await db.execute(sql`
        SELECT count(session_id)::int AS of_session,
          count(topic_id)::int AS of_topic
        FROM web_addresses WHERE person_id = ${dm.userId}::uuid`),
    )[0];
  expect(await left()).toEqual({ of_session: 3, of_topic: 3 });
  await purge(one.sessionId);
  expect(await left()).toEqual({ of_session: 0, of_topic: 3 });
  expect(await written()).toHaveLength(1);
  await deleteTalk();
  expect(await left()).toEqual({ of_session: 0, of_topic: 0 });
  const rows = await written();
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(Object.keys(row).sort()).toEqual([
      "beginnings",
      "digest",
      "person_id",
    ]);
  }
});

test("[보안] an address the assistant wrote in a deleted session or talk is met no more than before, by its person alone", async () => {
  const said = "https://said.example/x?q=1";
  const one = await session();
  await one.given({ note: MADE });
  const { turnId } = await dm.writeOnWeb("and?");
  await keepAnsweredAddresses(db, testBox, turnId, `see ${said}`);
  await purge(one.sessionId);
  await deleteTalk();
  for (const address of [MADE, said]) {
    const next = await session();
    await next.linked(address);
    expect(await next.met(address)).toBe(false);
    await next.answered(address);
    expect(await next.met(address)).toBe(false);
    // As with a live session's, a search finds it for itself.
    await next.searched(address);
    expect(await next.met(address)).toBe(true);
  }
  dm = await world.person();
  const others = await session();
  await others.answered(`${MADE} ${said}`);
  expect(await others.met(MADE)).toBe(true);
  expect(await others.met(said)).toBe(true);
});

const PART = "https://made.example/x";

test.each([
  ["the one that had met a part of it first", [true, false]],
  ["the other first", [false, true]],
])(
  "[보안] of an address two deleted sessions wrote, all that was the assistant's in one stays: %s",
  async (_, sessions) => {
    for (const metPart of sessions) {
      const one = await session();
      if (metPart) await one.searched(PART);
      await one.given({ note: MADE });
      await purge(one.sessionId);
    }
    const next = await session();
    await next.linked(PART);
    expect(await next.met(PART)).toBe(false);
  },
);

test("[보안] and so of one two answers of a deleted talk hold", async () => {
  for (const text of ["and?", `see ${PART}`]) {
    const { turnId } = await dm.writeOnWeb(text);
    await keepAnsweredAddresses(db, testBox, turnId, `see ${MADE}`);
  }
  await deleteTalk();
  const next = await session();
  await next.linked(PART);
  expect(await next.met(PART)).toBe(false);
});

test("[보안] what stays of deleted sessions goes with their person", async () => {
  const one = await session();
  await one.given({ note: MADE });
  await purge(one.sessionId);
  // Given to a person with no other row, which would hold the deletion back.
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO users (id, email, display_name)
    VALUES (${id}::uuid, ${`${id}@example.invalid`}, 'gone')`);
  const moved = await db.execute(sql`
    UPDATE written_web_addresses SET person_id = ${id}::uuid
    WHERE person_id = ${dm.userId}::uuid RETURNING digest`);
  expect(rowsOf(moved)).toHaveLength(1);
  await db.execute(sql`DELETE FROM users WHERE id = ${id}::uuid`);
  const left = await db.execute(sql`
    SELECT 1 FROM written_web_addresses WHERE person_id = ${id}::uuid`);
  expect(rowsOf(left)).toEqual([]);
});

test("[보안] what stays of deleted sessions goes with the assistant, and nothing stays of those deleted after it", async () => {
  const [first, later] = [await session(), await session()];
  await first.given({ note: MADE });
  await later.given({ note: MADE });
  await purge(first.sessionId);
  const otherWorkspace = randomUUID();
  await db.execute(sql`
    INSERT INTO workspaces (id, slug, name)
    VALUES (${otherWorkspace}::uuid, ${`ws-${otherWorkspace}`}, 'other')`);
  const elsewhere = idOf(await person(db, otherWorkspace, "member"));
  await db.execute(sql`
    INSERT INTO written_web_addresses (person_id, digest, beginnings)
    SELECT ${elsewhere}::uuid, digest, beginnings FROM written_web_addresses
    WHERE person_id = ${dm.userId}::uuid`);
  const agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: world.workspaceId,
    managingTeamId: await fixtureTeam(db, world.workspaceId),
    slug: "other",
    name: "other",
    status: "active",
  });
  const owner = await person(db, world.workspaceId, "owner");
  const remove = async (id: string) =>
    (
      await createPostgresAgentStore(db).archive({
        principal: owner,
        workspaceId: world.workspaceId,
        agentId: id,
        deletedBy: idOf(owner),
      })
    ).outcome;
  const people = async () =>
    rowsOf<{ id: string }>(
      await db.execute(
        sql`SELECT person_id::text AS id FROM written_web_addresses`,
      ),
    ).map(({ id }) => id);

  expect(await remove(agentId)).toBe("archived");
  expect(await people()).toContain(dm.userId);
  expect(await remove(world.agentId)).toBe("archived");
  expect(await people()).toEqual([elsewhere]);
  await purge(later.sessionId);
  expect(await people()).toEqual([elsewhere]);
});
