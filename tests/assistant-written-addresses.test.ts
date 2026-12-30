// [Security] Whichever way what the assistant wrote reaches somebody, joined,
// converted for Slack or cut to its length, a tool that hands it back brings
// no address the assistant may go on to read.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { answerParts } from "../apps/worker/src/event-size.ts";
import { markdownToSlackMrkdwn } from "../packages/adapters/chat/slack/src/slack-mrkdwn.ts";
import { slackOutboxText } from "../packages/adapters/chat/slack/src/slack-outbox-render.ts";
import { createV1EventCodec } from "../packages/adapters/runtimes/codec-kit/src/v1-event-codec.ts";
import {
  type ConversationDecision,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
  finalReplyText,
  type WorkerEvent,
} from "../packages/contracts/src/index.ts";
import { keepAnsweredAddresses } from "../packages/db/src/conversations/assistant-words.ts";
import { createPostgresConversationReadToolStore } from "../packages/db/src/conversations/conversation-read-tools.ts";
import { createPostgresWorkerUnitOfWork } from "../packages/db/src/index.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  keepMetAddresses,
  sessionMetAddress,
} from "../packages/db/src/sessions/web-addresses.ts";
import { dmTalkWorld } from "../packages/db/src/testing/dm-talk.ts";
import { dmWork } from "../packages/db/src/testing/dm-work.ts";
import { testWorkerGateway } from "../packages/db/src/testing/gateway.ts";
import { claimLaunch } from "../packages/db/src/testing/sessions.ts";
import { testSessionCatalog } from "../packages/db/src/testing/spec-pins.ts";
import * as keys from "../packages/db/src/testing/web-address-key.ts";
import {
  webAddressDigests,
  webAddressesIn,
} from "../packages/system/src/web-addresses.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

const box = keys.testBox;
const codec = createV1EventCodec({
  kind: "claude" as never,
  unknownSession: "x",
  describeToolCall: () => ({}) as never,
});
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

async function session() {
  const { sessionId } = await work.askedFor(dm, "look into it");
  const place = { personId: dm.userId as string, sessionId };
  return {
    sessionId,
    toolAnswered: (text: string) =>
      db.transaction((tx) =>
        keepMetAddresses(
          tx,
          box,
          place,
          "tool",
          [...webAddressesIn(text)].map(webAddressDigests),
        ),
      ),
    met: (address: string) => sessionMetAddress(db, box, place, address),
  };
}
const partsOf = (text: string) =>
  answerParts(
    {
      event: "assistant",
      data: {
        type: "assistant",
        message: { content: [{ type: "text", text }] },
      },
      source_sequence: 1,
      occurred_at: new Date().toISOString(),
    } as WorkerEvent,
    64 * 1024 * 0.75,
    codec,
  ).map((e, i) => ({ ...e, source_sequence: i + 1 })) as WorkerEvent[];

async function says(sessionId: string, text: string) {
  const gateway = testWorkerGateway(db, testSessionCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const s = worker.scope;
  const parts = partsOf(text);
  const neutral = (e: WorkerEvent) => {
    const {
      type: _t,
      message: _m,
      ...rest
    } = codec.withNeutralFields(e as never).data as Record<string, unknown>;
    return rest;
  };
  const uow = createPostgresWorkerUnitOfWork(db, { secretKey: box });
  const done = await uow.commitEventsAtomic({
    fence: {
      sessionId,
      attemptId: s.attempt_id,
      leaseEpoch: s.lease_epoch,
      executionGeneration: s.execution_generation,
      authRevision: s.auth_revision,
    },
    turnId: null,
    now: new Date(),
    events: parts,
    neutral,
  } as never);
  expect(done.outcome).toBe("ok");
  const joined = finalReplyText(
    parts.map((e) => ({ payload: codec.withNeutralFields(e as never).data })),
  );
  return { slack: markdownToSlackMrkdwn(joined) };
}
const words = "contract-ends-in-march";

test.each([
  ["whole", `see https://a.example/${words}`],
  ["heading", `# https:**/**/a.example/${words}`],
  ["heading, path", `# see https://a.example/contract-**ends**-in-march`],
  ["table", `| a | b |\n| --- | --- |\n| https:**/**/a.example/${words} | x |`],
  ["bold", `https:**/**/a.example/${words}`],
  ["strike", `https:~~/~~/a.example/${words}`],
  ["escape", `https:\\/\\/a.example/${words}`],
  ["code", `https:\`/\`/a.example/${words}`],
  ["entity", `https:&#47;/a.example/${words}`],
])(
  "[보안] an address said as a %s is the assistant's as Slack shows it",
  async (_, text) => {
    const { slack } = await says((await session()).sessionId, text);
    const next = await session();
    await next.toolAnswered(slack);
    expect(await next.met(`https://a.example/${words}`)).toBe(false);
  },
);

test("[보안] and so in the talk's own answer", async () => {
  const { turnId } = await dm.writeOnWeb("and?");
  const answer = `# https:**/**/a.example/${words}`;
  await db.transaction((tx) => keepAnsweredAddresses(tx, box, turnId, answer));
  const next = await session();
  await next.toolAnswered(markdownToSlackMrkdwn(answer));
  expect(await next.met(`https://a.example/${words}`)).toBe(false);
});

const hidden = `https://a.example/${words}`;

test.each([
  { tool: "reply", body: `see ${hidden}`, reason: "asked" },
  {
    tool: "spawn_task",
    goal: `read ${hidden}`,
    done_when: "it is read",
    reason: "asked",
  },
] as ConversationDecision[])(
  "[보안] and in what a turn of the talk decides on: $tool",
  async (decision) => {
    const { turnId } = await dm.writeOnWeb("and?");
    const holder = {
      leaseId: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
      runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
    };
    await db.execute(sql`
      UPDATE conversation_turn_queue SET state = 'leased', turn_nonce = NULL,
        turn_ciphertext = NULL, lease_id = ${holder.leaseId}::uuid,
        runtime_id = ${holder.runtimeId}::uuid,
        lease_expires_at = now() + interval '150 seconds'
      WHERE turn_id = ${turnId}::uuid`);
    const recorded = await createPostgresConversationReadToolStore(
      db,
      box,
    ).recordDecision({ turnId, ...holder, decision });
    expect(recorded.outcome).toBe("recorded");
    const next = await session();
    await next.toolAnswered(hidden);
    expect(await next.met(hidden)).toBe(false);
  },
);

test("[보안] and in a long answer stored in parts, one of which ends within an address", async () => {
  const urls = Array.from(
    { length: 400 },
    (_, i) => `https://h${i}.example/${words}`,
  );
  const second = (text: string) =>
    finalReplyText(
      partsOf(text)
        .slice(1, 2)
        .map((e) => ({ payload: codec.withNeutralFields(e as never).data })),
    );
  const text = Array.from(
    { length: 60 },
    (_, pad) =>
      `${"가나다라마바사 ".repeat(1_450)}${".".repeat(pad)} ${urls.join(" ")}`,
  ).find((one) => second(one).startsWith("ps://"));
  if (text === undefined) throw new Error("no part ends within an address");
  const { slack } = await says((await session()).sessionId, text);
  const next = await session();
  await next.toolAnswered(slack);
  const open: string[] = [];
  for (const url of urls) if (await next.met(url)) open.push(url);
  expect(open).toEqual([]);
});

test("[보안] and as the outbox posts it", async () => {
  const text = `# https:**/**/a.example/${words}`;
  await says((await session()).sessionId, text);
  const posted = slackOutboxText({ text } as never);
  const next = await session();
  await next.toolAnswered(posted);
  expect(await next.met(`https://a.example/${words}`)).toBe(false);
});

test("[보안] and cut at what a Slack message holds", async () => {
  const urls = Array.from(
    { length: 1_000 },
    (_, i) => `https://a.example/${i}/${words}`,
  );
  const text = urls.join(" ").slice(0, 45_000);
  await says((await session()).sessionId, text);
  const posted = slackOutboxText({ text } as never);
  const next = await session();
  await next.toolAnswered(posted);
  const open: string[] = [];
  for (const url of webAddressesIn(posted))
    if (await next.met(url)) open.push(url);
  expect(open).toEqual([]);
});

const URL_ = `https://a.example/${words}`;
test.each([
  ["a Markdown link to itself", `[${URL_}](${URL_})`],
  ["a word right after", `${URL_}(edited)`],
  ["a link right after", `[x](${URL_})[b](https://b.example/)`],
  ["a field right after", `text=${URL_};ts=1735.01`],
  ["a comma and a field", `${URL_},1735.01,U1`],
])(
  "[보안] an address said is the assistant's when it is handed back with %s",
  async (_, answer) => {
    await says((await session()).sessionId, `see ${URL_}`);
    const next = await session();
    await next.toolAnswered(answer);
    const open: string[] = [];
    for (const one of webAddressesIn(answer))
      if (one.includes(words) && (await next.met(one))) open.push(one);
    expect(open).toEqual([]);
  },
);

test("[보안] what goes on from an address said, or is a part of it, is the assistant's; another path of a host met is not", async () => {
  const open = await session();
  await open.toolAnswered("https://met.example/pull/9");
  await says(
    open.sessionId,
    "see https://made.example/pull/123?a=1 and https://met.example/pull/12",
  );
  const next = await session();
  const asked = {
    "https://made.example/pull/123?a=1&b=2": false,
    "https://made.example/pull/123?a=1/more": false,
    "https://made.example/pull/123": false,
    "https://made.example/": false,
    "https://made.example/pull/124": true,
    "https://made.example.org/pull/123": true,
    "https://met.example/": true,
    "https://met.example/pull/9": true,
    "https://met.example/pull/12": false,
    "https://met.example/pull/2": true,
  };
  await next.toolAnswered(Object.keys(asked).join(" "));
  const met: Record<string, boolean> = {};
  for (const address of Object.keys(asked))
    met[address] = await next.met(address);
  expect(met).toEqual(asked);
});

test.each([")", "]", ".", "/", "*", "&", "%", "가"])(
  "a long run of %s after an address is stored in no time, whichever agent wrote it",
  async (one) => {
    const { sessionId } = await session();
    const from = performance.now();
    await says(sessionId, `https://a.example/${one.repeat(20_000)}`);
    expect(performance.now() - from).toBeLessThan(5_000);
  },
);
