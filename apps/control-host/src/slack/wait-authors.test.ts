import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { SlackRateLimitedError } from "@werft-ai/chat-slack";
import type { SlackUser, WaitId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresWaitAuthorStore,
  createPostgresWaitReadStore,
  type Database,
  recordSlackPostAuthors,
  runWaitWakes,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { sendInput } from "@werft-ai/db/testing/sessions";
import {
  armedWait,
  checksSeen,
  endTurn,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitWorld,
} from "@werft-ai/db/testing/waits";
import { type TextAuthor, WAIT_AUTHOR_CHECKS } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { slackCarriedAuthors } from "../wiring/carried-authors.ts";
import { checkWaitAuthors } from "../wiring/chat-slack.ts";

/**
 * A wait whose session took a post when Slack did not say who its writer is:
 * the reconciler's pass leaves it to the Slack role's, which asks once more.
 */

const TEAM = "T0ACME";
const PLACE = { teamId: TEAM, channelId: "C0OPS", ts: "1790000000.000100" };
const { agentWaits, turns } = schema;

let client: PGlite;
let db: Database;
let world: WaitWorld;
/** What Slack says of each user now; one it says nothing of throws. */
let users: Record<string, Partial<SlackUser> | Error>;
let calls: string[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema: tables }) as unknown as Database;
  world = await waitWorld(db);
  users = {};
  calls = [];
}, 60_000);

afterEach(() => client.close());

const writer = (
  standing: "member" | "guest" | "external" | "unknown",
  id = "U0WRITER",
): TextAuthor => ({ kind: "slack_user", team_id: TEAM, id, standing });

/** The checks finished, for a session whose turn ran on posts by `authors`. */
async function happened(...authors: TextAuthor[]): Promise<WaitId> {
  await db
    .update(turns)
    .set({ attemptId: "attempt-1", textAuthors: authors })
    .where(eq(turns.sessionId, world.sessionId));
  const id = await armedWait(db, world);
  await finished(id);
  return id;
}

async function finished(id: WaitId): Promise<void> {
  await waitDue(db, id);
  const reads = createPostgresWaitReadStore(db);
  const [due] = await reads.claimDue({ limit: 1, leaseMs: 60_000 });
  if (due === undefined) throw new Error("the wait is not due");
  await reads.record(due, checksSeen());
}

const reconcile = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

/** The Slack role's step, on what Slack says now. */
const ask = () =>
  checkWaitAuthors({
    store: createPostgresWaitAuthorStore(db),
    ask: (agent, authors) =>
      slackCarriedAuthors({
        db,
        slack: {
          userInfo: async (_token, id) => {
            calls.push(id);
            const user = users[id] ?? new Error("Slack did not answer");
            if (user instanceof Error) throw user;
            return { id, team_id: TEAM, ...user };
          },
          botUserOf: async (_token, id) => {
            calls.push(id);
            return null;
          },
          channelSharing: async () => {
            throw new Error("Slack did not answer");
          },
        } as Parameters<typeof slackCarriedAuthors>[0]["slack"],
        botToken: async () => "a-token",
        authorsOf: async () => authors,
        logger: { warn: () => {} },
      })(agent, null),
    logger: { info: () => {}, warn: () => {} },
    limit: 10,
  });

/** Has the next question's time come. */
const askingTime = () =>
  db.execute(sql`UPDATE agent_waits SET author_check_at = now()
    WHERE author_check_at IS NOT NULL`);

async function stands(id: WaitId) {
  const [wait] = await db
    .select()
    .from(agentWaits)
    .where(eq(agentWaits.id, id));
  return wait?.endReason ?? wait?.state;
}

const authorsKept = async () =>
  (await turnsOf(db, world.sessionId))[0]?.textAuthors;

describe("a wait kept only by a writer Slack said nothing of", () => {
  test("goes on once Slack says they are a member, and the turn keeps that", async () => {
    const id = await happened(writer("unknown"));
    expect((await reconcile()).woken).toBe(0);
    expect(await stands(id)).toBe("waiting");

    await ask();
    expect((await reconcile()).woken).toBe(0);
    expect(await authorsKept()).toEqual([writer("unknown")]);

    users.U0WRITER = {};
    await askingTime();
    await ask();
    expect(await authorsKept()).toEqual([writer("member")]);
    expect((await reconcile()).woken).toBe(1);
    expect(await turnsOf(db, world.sessionId)).toHaveLength(2);
    expect(calls).toEqual(["U0WRITER", "U0WRITER"]);
  });

  test("waits for a person after the last question, asked no more than that", async () => {
    const id = await happened(writer("unknown"));
    for (let pass = 0; pass < WAIT_AUTHOR_CHECKS + 3; pass += 1) {
      await reconcile();
      await askingTime();
      await ask();
    }
    expect(calls).toHaveLength(WAIT_AUTHOR_CHECKS);
    expect(await stands(id)).toBe("needs_person");
    expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
  });

  test.each([
    ["guest", { is_restricted: true }],
    ["external", { team_id: "T0PARTNER" }],
  ] as const)("waits for a person when they are %s", async (kind, user) => {
    const id = await happened(writer("unknown"), writer("unknown", "U0SILENT"));
    users.U0WRITER = user;
    await reconcile();
    await ask();
    await reconcile();
    expect(await stands(id)).toBe("needs_person");
    expect(await authorsKept()).toEqual([
      writer(kind),
      writer("unknown", "U0SILENT"),
    ]);
  });

  test("a second question waits its time, and a 429's for all the agent's waits", async () => {
    await happened(writer("unknown"));
    await reconcile();
    await ask();
    await ask();
    expect(calls).toHaveLength(1);

    users.U0WRITER = new SlackRateLimitedError("users.info", 900);
    await askingTime();
    await ask();
    const left = await db.execute(sql`
      SELECT author_check_at > now() + interval '890 seconds' AS later
      FROM agent_waits`);
    expect((left as unknown as { rows: unknown[] }).rows).toEqual([
      { later: true },
    ]);
  });

  test("a question nobody asks leaves the wait to a person", async () => {
    const id = await happened(writer("unknown"));
    await reconcile();
    await db.execute(
      sql`UPDATE agent_waits SET author_check_at = now() - interval '11 minutes'`,
    );
    await reconcile();
    expect(await stands(id)).toBe("needs_person");
  });

  test("held by an emergency stop, it has Slack asked anew once a person has it go on", async () => {
    const id = await happened(writer("unknown"));
    await reconcile();
    for (let check = 0; check < WAIT_AUTHOR_CHECKS; check += 1) {
      await askingTime();
      await ask();
    }
    const { workspaceId, agentId, sessionId, asker } = world;
    const at = { principal: asker, workspaceId, agentId, reason: "a leak" };
    const stops = schema.createPostgresAgentEmergencyStopStore(db);
    await stops.stop(at);
    expect(await stands(id)).toBe("held");
    await stops.reenable(at);
    await sendInput(db, asker, sessionId, "go on");
    const last = (await turnsOf(db, sessionId)).at(-1);
    await endTurn(db, sessionId, last?.sequence ?? 0, "completed");
    expect((await reconcile()).waiting).toBe(1);

    await finished(id);
    users.U0WRITER = {};
    await reconcile();
    await ask();
    expect(await authorsKept()).toEqual([writer("member")]);
    expect((await reconcile()).woken).toBe(1);
  });

  test("a bot is asked about only while the channel of its post is known", async () => {
    const bot = { kind: "bot", team_id: TEAM, id: "B0CI" } as const;
    const id = await happened({ ...bot, standing: "unknown" });
    await reconcile();
    await ask();
    expect(calls).toEqual([]);
    expect(await authorsKept()).toEqual([{ ...bot, standing: "unknown" }]);

    await recordSlackPostAuthors(db, world.workspaceId, [
      { place: PLACE, writer: { kind: "bot", id: "B0CI" } },
    ]);
    const { teamId, channelId, ts } = PLACE;
    await db
      .update(turns)
      .set({
        sources: {
          direct: [{ team_id: teamId, channel_id: channelId, ts }],
          inherited: [],
        } as unknown as typeof turns.$inferInsert.sources,
      })
      .where(eq(turns.sessionId, world.sessionId));
    await reconcile();
    await ask();
    // Slack says nothing of its channel either: taken as shared.
    expect(calls).toEqual(["B0CI"]);
    expect(await authorsKept()).toEqual([{ ...bot, standing: "external" }]);
    await reconcile();
    expect(await stands(id)).toBe("needs_person");
  });
});

test.each(["guest", "external"] as const)(
  "what Slack says later of a writer taken as %s changes nothing of them, beside one unconfirmed",
  async (kind) => {
    const waitId = await happened(writer(kind, "U1"), writer("unknown"));
    const said = (id: string) =>
      ({ kind: "slack_user", teamId: TEAM, id, standing: "member" }) as const;
    await createPostgresWaitAuthorStore(db).settle(
      {
        waitId,
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        sessionId: world.sessionId,
        checks: 1,
      },
      [],
      [said("U1"), said("U0WRITER")],
    );
    expect(await authorsKept()).toEqual([writer(kind, "U1"), writer("member")]);
  },
);

test.each([
  ["a guest", [writer("guest")]],
  ["another organization's", [writer("external")]],
  ["nobody knows", [{ kind: "unknown", standing: "unknown" } as const]],
  [
    "a guest beside one unconfirmed",
    [writer("guest", "U1"), writer("unknown")],
  ],
])("a writer who is %s is never asked about again", async (_, authors) => {
  users = { U0WRITER: {}, U1: {} };
  const id = await happened(...authors);
  await reconcile();
  await ask();
  expect(calls).toEqual([]);
  expect(await stands(id)).toBe("needs_person");
  expect(await authorsKept()).toEqual(authors);
});
