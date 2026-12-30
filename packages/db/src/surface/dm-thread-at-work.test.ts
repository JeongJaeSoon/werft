import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationInputId,
  MoveDmMessageRequest,
  SessionId,
} from "@werft-ai/contracts";
import {
  type Caller,
  createDmMoves,
  createInterruptService,
  createSessionService,
  EMPTY_SOURCE_SET,
  messageOrigin,
  storedSourceSet,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresDmTalkReadStore } from "../conversations/dm-talk-reads.ts";
import {
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresTalkToldStore,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork, NOTHING_READ } from "../testing/dm-work.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { type Running, sessionAtWork } from "../testing/session-at-work.ts";
import { slackTask } from "../testing/slack-acceptance.ts";
import { sampleAppSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresDmMoveStore } from "./dm-moves.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import { judgedTurnsOf } from "./withheld-files.ts";

// The threads of a DM's talk with a worker on them: what its turns are handed,
// and what ends them, by its gateway.

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
let gateway: WorkerGateway;
let dm: Awaited<ReturnType<typeof world.person>>;
let owner: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
}, 60_000);

afterAll(() => client.close());

const writes = (options?: { linked: false }) => async () => {
  dm = await world.person(options);
  owner = work.effects(dm).caller;
};

const at = sessionAtWork(() => ({ db, gateway, owner }));

const authorization = {
  authorize: async () =>
    ({ outcome: "allow", reason_code: "allowed" }) as never,
};
const interrupts = () =>
  createInterruptService({
    authorization,
    store: createPostgresTurnInterrupts(db),
  });
const service = () =>
  createSessionService({
    place: { observe: async () => {} },
    authorization,
    inputs: createPostgresSessionUnitOfWork(db),
    controls: createPostgresSessionControl(db),
    reader: createPostgresSessionReader(db),
    catalog: sampleAppSessionCatalog(),
    limits: { storageLimitBytes: 1e15 },
  } as unknown as Parameters<typeof createSessionService>[0]);

const move = (
  messageId: ConversationInputId,
  from: string | null,
  to: MoveDmMessageRequest["to"],
) =>
  createDmMoves({
    authorization,
    store: createPostgresDmMoveStore(db),
    talks: createPostgresDmTalkReadStore(db),
    postTexts: { texts: async () => new Map() },
    sessions: {
      createSession: work.createSession,
      appendMessage: service().appendMessage,
    },
    stops: createPostgresSessionStops(db),
    interrupts: interrupts(),
    talkBefore: createPostgresTopicTurnContexts(db, async () => null)
      .talkBefore,
    talk: createPostgresTalkToldStore(db),
    channelReads: NOTHING_READ,
    carriedAuthors: async () => [],
    filesAgain: async () => [],
  } as unknown as Parameters<typeof createDmMoves>[0]).move(
    owner,
    {
      workspaceId: world.workspaceId,
      conversationId: dm.conversationId,
      agentId: world.agentId,
      userId: dm.userId,
      releaseId: world.releaseId,
    },
    messageId,
    { from_topic_id: from, to } as MoveDmMessageRequest,
  );

const claimed = async (sessionId: string) =>
  at.takesTurn(await at.nextWorker(sessionId));

const shownIn = async (sessionId: string) =>
  (
    await createPostgresSessionReader(db).listTurns(
      world.workspaceId,
      sessionId,
      { limit: 50 },
    )
  )?.items.map(({ message }) => message);

describe.each(["denied", "stopped"] as const)(
  "[보안] a message that took a thread's %s work on, and is taken out",
  (since) => {
    beforeEach(writes({ linked: false }));

    const rests = (sessionId: string) =>
      createPostgresDmMoveStore(db).rests(sessionId);

    /** The thread's work goes no further, until the message put in it now. */
    async function takenOn() {
      const { sessionId, topicId } = await work.askedFor(dm, "write the notes");
      const first = await claimed(sessionId);
      if (since === "denied") {
        await at.answers(first, await at.asks(first), "deny");
      } else {
        const key = randomUUID();
        const stopped = await createPostgresSessionStops(db).cancelQueued({
          principal: owner,
          sessionId: sessionId as SessionId,
          idempotencyKey: key,
        });
        expect(stopped).toMatchObject({ runningTurnId: first.turnId });
        await interrupts().interrupt(owner, sessionId, {
          idempotencyKey: key,
          body: { target_turn_id: first.turnId },
        });
      }
      await at.ends(first);
      expect(await rests(sessionId)).toBe(true);
      const { receipt, turnId } = await dm.writeOnWeb("rename the file");
      await dm.decided(turnId, "which?");
      const messageId = receipt.inputId;
      await move(messageId, null, { kind: "thread", topic_id: topicId });
      const taken = await at.takesTurn(first);
      expect(taken.message).toContain("rename the file");
      expect(await rests(sessionId)).toBe(false);
      return {
        taken,
        takesOut: () => move(messageId, topicId, { kind: "talk" }),
      };
    }

    /** It rests as the thread was told, until the person's next words. */
    async function restsUntilTold(worker: Running) {
      const { sessionId } = worker;
      expect(await rests(sessionId)).toBe(true);
      const undo = await at.takesTurn(worker);
      expect(undo.message).toContain("> rename the file");
      expect(undo.message).toContain(
        "Leave the rest of the work stopped until I write again.",
      );
      await at.noOneSends(sessionId, "checks finished");
      expect(await at.setAside(sessionId)).toEqual(["checks finished"]);
      await at.ends(undo);
      expect(await rests(sessionId)).toBe(true);
      expect(await at.handed(worker)).toBeNull();
      await work.saidInThread(dm, sessionId, "now go on");
      expect((await at.takesTurn(worker)).message).toContain("now go on");
      expect(await rests(sessionId)).toBe(false);
    }

    test.each(["interrupted", "interrupted_before_input"])(
      "at work, its turn ended as %s: the work rests",
      async (reason) => {
        const { taken, takesOut } = await takenOn();
        await takesOut();
        await at.ends(taken, reason);
        await restsUntilTold(taken);
      },
    );

    test("going on after a call of it was allowed: the work rests", async () => {
      const { taken, takesOut } = await takenOn();
      const request = await at.asks(taken);
      await at.parks(taken, request);
      await at.answers(taken, request, "allow");
      await at.goes["with no word"](taken);
      const next = await claimed(taken.sessionId);
      expect(await rests(taken.sessionId)).toBe(false);
      await takesOut();
      await at.ends(next);
      await restsUntilTold(next);
    });
  },
);

describe.each([
  "work the talk opens",
  "work the talk opens in Slack",
  "a message moved to a new thread",
])("[보안] %s is told the talk before it", (way) => {
  beforeEach(writes());

  const TOLD = "the code word is heron";

  /** Said in the talk, and answered. */
  async function said(text: string) {
    const written = await dm.writeOnWeb(text);
    await dm.decided(written.turnId, "noted");
    return written;
  }
  /** What was said there reaches the Slack DM too. */
  async function posted({ receipt, turnId }: Awaited<ReturnType<typeof said>>) {
    const { ts } = await dm.mirrored(receipt.inputId);
    expect(await world.replies.post(turnId)).toBe("enqueued");
    const answered = world.nextTs();
    await db.execute(sql`
      UPDATE slack_outbox SET status = 'sent', slack_ts = ${answered}
      WHERE conversation_turn_id = ${turnId}::uuid`);
    return { "the person's": ts, "the agent's": answered };
  }
  async function asked() {
    if (way === "work the talk opens") {
      return (await work.askedFor(dm, "look into it")).sessionId;
    }
    if (way === "work the talk opens in Slack") {
      const post = await dm.writeInSlack("look into it");
      const talk = await createPostgresTopicTurnContexts(
        db,
        async () => null,
      ).talkBefore(
        {
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          conversationId: dm.conversationId,
          topicId: post.topicId,
        },
        post.turnId,
      );
      if (talk === null) throw new Error("no talk before it");
      const direct = [...talk.posts];
      const sources = storedSourceSet({ ...EMPTY_SOURCE_SET, direct });
      if (sources === null) throw new Error("the talk is of no message");
      const { ts } = post;
      const { teamId: team_id, channelId: channel_id } = dm.place;
      const made = await work.createSession(owner, {
        channel: "slack",
        task: slackTask(),
        idempotencyKey: randomUUID(),
        body: { agent_release_id: world.releaseId, message: "look into it" },
        origin: messageOrigin(
          { team_id, channel_id, ts, thread_ts: null, permalink: null },
          {
            topic: { topicId: post.topicId, engagement: "mention" },
            sources: { direct: [], inherited: sources.direct },
            standings: [],
            talkBefore: { text: talk.text, direct: sources.direct },
          },
        ),
      } as Parameters<typeof work.createSession>[1]);
      return made.session_id;
    }
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.decided(turnId, "which?");
    const { topic_id } = await move(receipt.inputId, null, {
      kind: "new_thread",
    });
    const thread = (await work.threadsOf(dm)).find(
      (each) => each.topic_id === topic_id,
    );
    if (thread === undefined) throw new Error("no thread");
    return thread.session_id;
  }
  const deleted = (ts: string) =>
    createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId: world.workspaceId,
      ...dm.place,
      ts,
      at: new Date(),
    });
  const filesGo = async (sessionId: string) =>
    (await judgedTurnsOf(db, sessionId)).all;

  test("once, and its own message is shown without it", async () => {
    await posted(await said(TOLD));
    const sessionId = await asked();
    const later = await posted(await said("and lunch?"));
    await deleted(later["the person's"]);
    await deleted(later["the agent's"]);
    const first = await claimed(sessionId);
    expect(first.message).toContain("look into it");
    expect(first.message.split(TOLD)).toHaveLength(2);
    expect(await filesGo(sessionId)).toBeNull();
    expect(JSON.stringify(await shownIn(sessionId))).not.toContain(TOLD);
    await at.ends(first);
    await work.saidInThread(dm, sessionId, "and then?");
    expect((await at.takesTurn(first)).message).not.toContain(TOLD);
  });

  test("again by a worker that restores nothing of the one before", async () => {
    await said(TOLD);
    const sessionId = await asked();
    const first = await claimed(sessionId);
    await at.ends(first, "interrupted_before_input");
    await at.goes["with no word"](first);
    await work.saidInThread(dm, sessionId, "go on");
    expect((await claimed(sessionId)).message).toContain(TOLD);
  });

  test.each([
    "the person's",
    "the person's, posted since",
    "the agent's",
  ] as const)(
    "no more once a message of it, %s, is deleted, with the files made; the person's own request stays",
    async (which) => {
      const before = await said(TOLD);
      const late = which === "the person's, posted since";
      const early = late ? null : await posted(before);
      const sessionId = await asked();
      const posts = early ?? (await posted(before));
      expect(await filesGo(sessionId)).toBeNull();
      // The mark alone: what else a deletion does stops the session.
      await db.insert(schema.deletedSources).values({
        workspaceId: world.workspaceId,
        ...dm.place,
        ts: posts[late ? "the person's" : which],
        deletedAt: new Date(),
      });
      expect(await filesGo(sessionId)).toBe("session_request");
      expect(JSON.stringify(await shownIn(sessionId))).toContain(
        "look into it",
      );
      const { message } = await claimed(sessionId);
      expect(message).toContain("look into it");
      expect(message).not.toContain(TOLD);
    },
  );
});
