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
import type { HandoffId, SessionId, UserId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  agentWorkReads,
  createPostgresSessionShareStore,
  type Database,
  memberTeams,
  receipts,
  sessions,
  turns,
} from "@werft-ai/db";
import { idOf, joinTeam, newTeam, person } from "@werft-ai/db/testing/people";
import { databasePolicy } from "@werft-ai/db/testing/policy";
import {
  ASK_GIVER_TOOL,
  createSessionShareService,
  READ_HANDOFFS_TOOL,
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
  handoffWorld,
  joinTeamOf,
  lookAgain,
  makeReceiverPrivate,
  passOf,
  receiverSessionOf,
  talkOf,
} from "../testing/handoffs.ts";

/**
 * What came back is told its giver only while everyone who reads the giver's
 * answers may see what it was made of: judged as it goes back, not only as
 * the work was done.
 */

const ANSWER = "It is 1,204.";
const KEPT = "What it wrote is not told here";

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
  await makeReceiverPrivate(db, world);
  await joinTeamOf(db, world, world.receiver.agentId, world.asker);
}, 60_000);

const pass = () => passOf(db, world.sessions).runOnce();

const share = (
  sessionId: SessionId,
  to: { scope: "private" } | { scope: "people"; user_ids: UserId[] },
) =>
  createSessionShareService({
    authorization: databasePolicy(db),
    store: createPostgresSessionShareStore(db),
  }).setShare(world.asker, sessionId, to);

/** Someone outside the agents reads the giver's session too. */
const showToAnother = async () =>
  share(world.giverSessionId, {
    scope: "people",
    user_ids: [idOf(await person(db, world.workspaceId, "member")) as UserId],
  });

/** Work that is being done, by calls with these connections. */
async function beingDone(
  ...accounts: ("user" | "agent" | "workspace")[]
): Promise<{ id: HandoffId; sessionId: SessionId }> {
  const id = await handIn(db, world);
  await endLastTurn(db, world.giverSessionId, "completed", {
    result: "Asked.",
  });
  await pass();
  const sessionId = await receiverSessionOf(db, id);
  for (const connection_owner of accounts) {
    await db.insert(receipts).values({
      id: randomUUID(),
      ownerId: world.workspaceId,
      operation: "call_mcp",
      targetRef: { session_id: sessionId },
      result: { tool: "list_issues", connection_owner },
    });
  }
  return { id, sessionId };
}

/** What the giver's last turn starts from. */
async function giverTold(): Promise<string> {
  const [last] = await db
    .select({ message: turns.message })
    .from(turns)
    .where(eq(turns.sessionId, world.giverSessionId))
    .orderBy(desc(turns.sequence))
    .limit(1);
  return last?.message ?? "";
}

async function answered({ sessionId }: { sessionId: SessionId }) {
  await endLastTurn(db, sessionId, "completed", { result: ANSWER });
  await pass();
  return giverTold();
}

const manage = (agentId: string, managingTeamId: string) =>
  db.update(agents).set({ managingTeamId }).where(eq(agents.id, agentId));

/** A team with none of the people of these tests in it. */
async function otherTeam(): Promise<string> {
  const owner = await person(db, world.workspaceId, "owner");
  const manager = await person(db, world.workspaceId, "member");
  const teamId = await newTeam(db, owner);
  await joinTeam(db, owner, teamId, manager, "manager");
  return teamId;
}

async function expectKept(
  { id }: { id: HandoffId },
  told: string | Promise<string>,
) {
  const words = await told;
  expect(words).toContain(KEPT);
  expect(words).toContain("It did the work.");
  expect(words).not.toContain(ANSWER);
  const read = await callTool(
    db,
    world,
    world.giverSessionId,
    READ_HANDOFFS_TOOL,
    { handoff_id: id },
  );
  expect(read.text).toContain(KEPT);
  expect(read.text).not.toContain(ANSWER);
  // The work's own record has it still, for those who may open that.
  expect((await talkOf(db, id)).map(({ body }) => body)).toContain(ANSWER);
  expect((await handoffRow(db, id)).endToldAt).not.toBeNull();
}

describe("[보안] an answer made with the agent's own account", () => {
  test("goes back where those who read it are the same", async () => {
    const told = await answered(await beingDone("agent"));
    expect(told).toContain(ANSWER);
    expect(told).not.toContain(KEPT);
  });

  test("is kept once the giver's session is shared wider meanwhile", async () => {
    const work = await beingDone("agent");
    await showToAnother();
    await expectKept(work, answered(work));
  });

  test("is kept once the agent's managing team changed meanwhile", async () => {
    const work = await beingDone("agent");
    await manage(world.receiver.agentId, await otherTeam());
    await expectKept(work, answered(work));
  });

  test("is kept where the team the giver's session was opened to is deleted", async () => {
    // Nobody is known to read such a session, so nobody is taken to.
    const work = await beingDone("agent");
    const [giver] = await db
      .select({ team: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, world.giver.agentId));
    await manage(world.giver.agentId, await otherTeam());
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, giver?.team as string));
    await expectKept(work, answered(work));
  });

  test("is kept where the readers change between its being read and told", async () => {
    const work = await beingDone("agent");
    await endLastTurn(db, work.sessionId, "completed", { result: ANSWER });
    const warnings: unknown[] = [];
    await passOf(db, world.sessions, warnings, {
      observe: async () => {
        await showToAnother();
      },
    }).runOnce();
    expect(await giverTold()).not.toContain(ANSWER);
    await lookAgain(db);
    await pass();
    await expectKept(work, giverTold());
  });
});

test("[보안] a question made with the account is kept from a session shared wider, and asks no answer", async () => {
  const { id, sessionId } = await beingDone("agent");
  await callTool(db, world, sessionId, ASK_GIVER_TOOL, {
    question: "Gross or net?",
  });
  await endLastTurn(db, sessionId, "completed", { result: "I asked." });
  await showToAnother();
  await pass();
  const told = await giverTold();
  expect(told).toContain(id);
  expect(told).toContain(KEPT);
  expect(told).not.toContain("Gross or net?");
});

describe("[보안] an answer made with the asker's own account", () => {
  test("goes back to them alone", async () => {
    await share(world.giverSessionId, { scope: "private" });
    expect(await answered(await beingDone("user"))).toContain(ANSWER);
  });

  test("is kept from a session its team reads too", async () => {
    const work = await beingDone("user");
    await expectKept(work, answered(work));
  });
});

test("an answer made with the workspace's connection alone goes back however wide the session is", async () => {
  const work = await beingDone("workspace");
  await showToAnother();
  expect(await answered(work)).toContain(ANSWER);
});

describe("[보안] an answer made of other work its person alone may see", () => {
  const told = async () => {
    const work = await beingDone();
    const { session_id: workId } = await world.sessions.createSession(
      world.asker,
      {
        idempotencyKey: randomUUID(),
        body: { agent_id: world.receiver.agentId, message: "Look at this." },
      },
    );
    await share(workId as SessionId, { scope: "private" });
    await db
      .insert(agentWorkReads)
      .values({ sessionId: work.sessionId, workId });
    return work;
  };

  test("goes back to them alone", async () => {
    await share(world.giverSessionId, { scope: "private" });
    expect(await answered(await told())).toContain(ANSWER);
  });

  test("is kept where who reads what comes back is not known", async () => {
    await share(world.giverSessionId, { scope: "private" });
    const work = await told();
    await db
      .update(sessions)
      .set({ handedFromSessionId: null })
      .where(eq(sessions.id, work.sessionId));
    await expectKept(work, answered(work));
  });

  test("is kept from a session its team reads too", async () => {
    const work = await told();
    await expectKept(work, answered(work));
  });
});
