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
import type { HandoffId, SlackUserKind } from "@werft-ai/contracts";
import {
  agentHandoffs,
  createPostgresLinkedSlackAccountStore,
  createPostgresSessionShareStore,
  type Database,
  slackInstallations,
  turns,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { joinFixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { linkSlackAccount } from "@werft-ai/db/testing/linked-slack";
import { idOf, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  ANSWER_HANDOFF_TOOL,
  type Caller,
  createSessionShareService,
  storedStandingOf,
  UNKNOWN_AUTHOR,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  callTool,
  endLastTurn,
  type HandoffWorld,
  handIn,
  handoffRow,
  handoffSessions,
  handoffWorld,
  passOf,
  receiverSessionOf,
  storeOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * In whose name handed work goes on: that of the person who asked for it
 * first, as they are now. They alone answer what is asked back.
 */

let client: PGlite;
let db: Database;
let world: HandoffWorld;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client?.close();
});

beforeEach(async () => {
  world = await handoffWorld(db);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const giverSays = (result: string) =>
  endLastTurn(db, world.giverSessionId, "completed", { result });

const turnsIn = (sessionId: string) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

/** Its session asked, and the giver's turn that was told so is over. */
async function asked(state: "asking" | "held" = "asking") {
  const id = await handIn(db, world);
  await giverSays("I asked.");
  await pass();
  const sessionId = await receiverSessionOf(db, id);
  await ask(id, "Gross or net?");
  if (state === "held") {
    await db
      .update(agentHandoffs)
      .set({ state })
      .where(eq(agentHandoffs.id, id));
  }
  await pass();
  await giverSays("It asks: gross or net?");
  return { id, sessionId };
}

const NOT_THEIRS = '"code":"handoff_not_theirs"';
/** Only from the second time on that one conversation is told so. */
const TOLD = "was said here before";

async function ask(id: HandoffId, text: string) {
  const sessionId = await receiverSessionOf(db, id);
  await storeOf(db).ask(sessionId, { text, key: randomUUID() });
  await endLastTurn(db, sessionId, "completed", { result: "I asked." });
}

const writes = (caller: Caller, message = "Net, I think.") =>
  world.sessions.appendMessage(caller, world.giverSessionId, {
    idempotencyKey: randomUUID(),
    body: { message, mode: "enqueue" },
  });

const answers = (id: HandoffId, answer = "Net.") =>
  callTool(db, world, world.giverSessionId, ANSWER_HANDOFF_TOOL, {
    handoff_id: id,
    answer,
  });

/**
 * One signed in on the web who may write in the giver's session, and use both
 * agents. Not signed in, a turn of theirs would name no person at all.
 */
async function colleague(): Promise<Caller> {
  const one = await person(db, world.workspaceId, "member");
  await joinFixtureTeam(db, world.workspaceId, idOf(one));
  await createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(world.asker, world.giverSessionId, { scope: "workspace" });
  if (one.actor === undefined) throw new Error("a person with no actor");
  return {
    ...one,
    actor: { ...one.actor, webSessionId: randomUUID() as never },
  };
}

describe("[보안] what is asked back is answered by who asked for the work", () => {
  test.each(["asking", "held"] as const)(
    "%s: a turn of somebody else's sends nothing, and says once who is waited for",
    async (state) => {
      const other = await colleague();
      const { id, sessionId } = await asked(state);
      await writes(other);
      const first = await answers(id, "Net, says the colleague.");
      expect(first.isError).toBe(true);
      expect(first.text).toContain(NOT_THEIRS);
      expect(first.text).not.toContain(TOLD);
      await giverSays("I wait for the person who asked.");
      await writes(other, "Really, net.");
      const second = await answers(id, "Net, says the colleague.");
      expect(second.isError).toBe(true);
      expect(second.text).toContain(TOLD);
      await pass();
      expect((await talkOf(db, id)).map(({ kind }) => kind)).toEqual([
        "request",
        "question",
      ]);
      expect(await turnsIn(sessionId)).toHaveLength(1);
      expect((await handoffRow(db, id)).state).toBe(state);

      await giverSays("I wait.");
      await writes(world.asker, "Net.");
      expect(await answers(id)).toMatchObject({ isError: false });
      await pass();
      const [, answered] = await turnsIn(sessionId);
      expect(answered?.message).toContain("| Net.");
      expect(answered).toMatchObject({ requesterId: idOf(world.asker) });
    },
  );

  test("each question has its own word of who is waited for", async () => {
    const other = await colleague();
    const { id } = await asked();
    await writes(other);
    expect((await answers(id)).text).not.toContain(TOLD);
    await giverSays("I wait.");
    await writes(world.asker, "Net.");
    expect((await answers(id)).isError).toBe(false);
    await pass();
    await ask(id, "In euros?");
    await giverSays("Told.");
    await pass();
    await giverSays("It asks: in euros?");
    await writes(other, "Euros.");
    const refused = await answers(id, "Euros.");
    expect(refused.text).toContain(NOT_THEIRS);
    expect(refused.text).not.toContain(TOLD);
  });

  test("a turn of an API key sends nothing, whoever made the key", async () => {
    const { id, sessionId } = await asked();
    await writes(world.asker);
    const [last] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, world.giverSessionId))
      .orderBy(desc(turns.sequence))
      .limit(1);
    await db
      .update(turns)
      .set({
        requesterKind: "api_key",
        requesterId: randomUUID(),
        requesterAuth: null,
        actorId: null,
        sentByPerson: false,
        fromPersonMessage: false,
      })
      .where(eq(turns.id, last?.id ?? 0));
    expect((await answers(id)).isError).toBe(true);
    await pass();
    expect(await turnsIn(sessionId)).toHaveLength(1);
  });

  test("everyone who wrote in the giver's session is named as a writer of what it hands on", async () => {
    const other = await colleague();
    await giverSays("Go on.");
    await writes(other, "Leave out the north.");
    const read = async (id: HandoffId) =>
      (await talkOf(db, id))[0]?.textAuthors;
    const id = await handIn(db, world, {
      giver: {
        at: "session",
        sessionId: world.giverSessionId,
        turnSequence: 2,
      },
    });
    expect(await read(id)).toEqual(
      expect.arrayContaining([
        { kind: "user", id: idOf(world.asker) },
        { kind: "user", id: idOf(other) },
      ]),
    );
    await pass();
    const [turn] = await turnsIn(await receiverSessionOf(db, id));
    expect(turn?.textAuthors).toEqual(
      expect.arrayContaining([{ kind: "user", id: idOf(other) }]),
    );
  });
});

test("[보안] an answer names everyone who wrote in the giver's session as well", async () => {
  const other = await colleague();
  const { id, sessionId } = await asked();
  await writes(other, "Net, I think.");
  await giverSays("I wait.");
  await writes(world.asker, "Net.");
  expect(await answers(id)).toMatchObject({ isError: false });
  await pass();
  const [, answered] = await turnsIn(sessionId);
  expect(answered?.textAuthors).toEqual(
    expect.arrayContaining([
      { kind: "user", id: idOf(world.asker) },
      { kind: "user", id: idOf(other) },
    ]),
  );
});

test("[보안] a bot that asked in the giver's session is named with its team, and one of no known team is unknown", async () => {
  const installationId = randomUUID();
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: world.workspaceId,
    appId: `A${randomUUID().slice(0, 8)}`,
    teamId: "T0BOTS",
  });
  const authorsAfter = async (installation: string) => {
    await db
      .update(turns)
      .set({
        actorId: null,
        requesterKind: "slack_bot",
        requesterId: "U0BOT",
        requesterAuth: {
          method: "slack_bot",
          installation_id: installation,
          agent_id: world.giver.agentId,
        } as never,
      })
      .where(eq(turns.sessionId, world.giverSessionId));
    return (await talkOf(db, await handIn(db, world)))[0]?.textAuthors;
  };
  expect(await authorsAfter(installationId)).toEqual([
    { kind: "bot", team_id: "T0BOTS", id: "U0BOT", standing: "member" },
  ]);
  expect(await authorsAfter(randomUUID())).toEqual([UNKNOWN_AUTHOR]);
});

describe("[보안] the person who asked is judged as Slack knows them now", () => {
  /** The sessions as they are where guests may not use agents. */
  const strict = () => {
    const accounts = createPostgresLinkedSlackAccountStore(db);
    return handoffSessions(db, {
      authorization: databasePolicy(db, {
        slackGuests: { enabled: async () => false },
        linkedSlack: {
          kindOf: async ({ workspaceId, userId }) =>
            storedStandingOf(await accounts.accountsOf(workspaceId, userId)),
        },
      }),
    });
  };
  const become = (kind: SlackUserKind) =>
    linkSlackAccount(db, {
      workspaceId: world.workspaceId,
      agentId: world.giver.agentId,
      userId: idOf(world.asker),
      kind,
    });

  beforeEach(() => {
    world = { ...world, sessions: strict() };
  });

  describe.each(["guest", "external"] as const)("%s", (kind) => {
    test("nothing starts for them", async () => {
      const id = await handIn(db, world);
      await become(kind);
      await pass();
      expect(await handoffRow(db, id)).toMatchObject({
        state: "ended",
        receiverSessionId: null,
      });
    });

    test("their answer starts nothing", async () => {
      const { id, sessionId } = await asked();
      await writes(world.asker, "Net.");
      expect((await answers(id)).isError).toBe(false);
      await become(kind);
      await pass();
      expect((await handoffRow(db, id)).state).toBe("ended");
      expect(await turnsIn(sessionId)).toHaveLength(1);
    });

    test("no turn takes what came back", async () => {
      const id = await handIn(db, world);
      await giverSays("I asked.");
      await pass();
      await endLastTurn(db, await receiverSessionOf(db, id), "completed", {
        result: "1,204.",
      });
      await become(kind);
      await pass();
      expect(await turnsIn(world.giverSessionId)).toHaveLength(1);
    });
  });
});
