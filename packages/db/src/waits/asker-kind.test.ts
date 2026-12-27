import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SlackUserKind, WaitId } from "@werft-ai/contracts";
import { guestUse } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresWaitReadStore, runWaitWakes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { requesterSlackKindOf, requesterStands } from "../sessions/index.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { allowGuests, linkSlackAccount } from "../testing/linked-slack.ts";
import { idOf } from "../testing/people.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimLaunch, sampleAppCatalog } from "../testing/sessions.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import {
  armedWait,
  checksSeen,
  endTurn,
  turnsOf,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitDue,
  waitWorld,
} from "../testing/waits.ts";
import { getWait } from "./wait-store.ts";

/**
 * A wait lasts for days. The person who asked for it in Slack is judged as
 * what they are to its team when the agent is woken and when the turn is
 * handed out, never as more than they were when they asked.
 */

const {
  linkedAccounts,
  memberships,
  queueMessages,
  sessions,
  slackInstallations,
  slackPeopleKinds,
  turns,
  workspaces,
} = schema;

const ASKER = "U0ASKER";
const HOUR = 3_600_000;

type Known = SlackUserKind | "never told";

let client: PGlite;
let db: Database;
let world: WaitWorld;
let installationId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await waitWorld(db);
  await db.delete(queueMessages);
  await fixtureSessionThread(db, world.sessionId);
  const [install] = await db.select().from(slackInstallations);
  if (install === undefined) throw new Error("no install");
  installationId = install.id;
  await setRole("member");
  // Open, so the workspace's own setting is what decides here.
  guestUse.open = true;
}, 60_000);

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

const setRole = (role: "member" | "admin") =>
  db
    .update(memberships)
    .set({ role })
    .where(
      and(
        eq(memberships.workspaceId, world.workspaceId),
        eq(memberships.userId, idOf(world.asker)),
      ),
    );

const admitGuests = (on: boolean) => allowGuests(db, world.workspaceId, on);

/** Slack's word on the asker, by the install `at` it. */
const slackSays = (
  kind: SlackUserKind,
  { at = installationId, ago = 0 } = {},
) => {
  const seenAt = new Date(Date.now() - ago);
  return db
    .insert(slackPeopleKinds)
    .values({ installationId: at, slackUserId: ASKER, kind, seenAt })
    .onConflictDoUpdate({
      target: [slackPeopleKinds.installationId, slackPeopleKinds.slackUserId],
      set: { kind, seenAt },
    });
};

/** Another app's install in a Slack team. */
async function otherInstall(workspaceId: string, teamId = "T1") {
  const id = randomUUID();
  await db.insert(slackInstallations).values({
    id,
    workspaceId,
    appId: `A${id.slice(0, 8).toUpperCase()}`,
    teamId,
    status: "verified",
    botUserId: "UBOT2",
    verifiedAt: new Date(),
  });
  return id;
}

const uninstall = () =>
  db
    .update(slackInstallations)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(slackInstallations.id, installationId));

/** A wait on checks that finished, armed by a Slack turn of the asker's. */
async function happened(askedAs: Known): Promise<WaitId> {
  const id = randomUUID();
  await db.insert(linkedAccounts).values({
    id,
    workspaceId: world.workspaceId,
    userId: idOf(world.asker),
    provider: "slack",
    externalTenant: "T1",
    externalUserId: ASKER,
    verifiedVia: "slack_oidc",
    verifiedAt: new Date(),
  });
  await db.update(turns).set({
    requesterAuth: {
      method: "slack_link",
      installation_id: installationId,
      linked_account_id: id,
      linked_account_revision: 1,
      ...(askedAs === "never told" ? {} : { slack_user_kind: askedAs }),
    } as never,
  });
  return checksFinished();
}

/** A wait of the session's first turn, on checks that finished. */
async function checksFinished(): Promise<WaitId> {
  const wait = await armedWait(db, world);
  await waitDue(db, wait);
  const [due] = await claimDue();
  if (due === undefined) throw new Error("the wait was not claimed");
  await createPostgresWaitReadStore(db).record(due, checksSeen());
  return wait;
}

const claimDue = () =>
  createPostgresWaitReadStore(db).claimDue({ limit: 10, leaseMs: 120_000 });

const wake = () =>
  runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });

const endOf = async (id: WaitId) =>
  (await getWait(db, world.workspaceId, id))?.endReason;

async function wokenTurn() {
  const turn = (await turnsOf(db, world.sessionId)).at(-1);
  if (turn === undefined || turn.sequence === 1) throw new Error("none woken");
  return turn;
}

/** What the workspace MCP and the memory read of whom the turn carries on. */
const turnKind = async () =>
  requesterSlackKindOf((await wokenTurn()).requesterAuth);

/** The worker takes the session's next turn. */
async function handOut() {
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]));
  const { worker } = await claimLaunch(db, gateway, world.sessionId);
  return (await gateway.nextInput(worker.principal, worker.scope)).input;
}

type Case = {
  as: Known;
  now: Known;
  guests: "on" | "off";
  who?: "an admin" | "no install left";
  is: SlackUserKind | "unknown" | "gone";
};

/** Asked as `as`, and is `now` when the wait or its turn is judged. */
const CASES: Case[] = [
  { as: "member", now: "guest", guests: "off", is: "gone" },
  { as: "member", now: "guest", guests: "on", is: "guest" },
  { as: "member", now: "external", guests: "on", is: "gone" },
  { as: "guest", now: "external", guests: "on", is: "gone" },
  { as: "guest", now: "member", guests: "on", is: "guest" },
  { as: "guest", now: "member", guests: "off", is: "gone" },
  { as: "guest", now: "never told", guests: "on", is: "guest" },
  { as: "member", now: "member", guests: "off", is: "member" },
  { as: "member", now: "never told", guests: "off", is: "member" },
  { as: "never told", now: "member", guests: "off", is: "member" },
  { as: "never told", now: "never told", guests: "off", is: "gone" },
  { as: "never told", now: "never told", guests: "on", is: "unknown" },
];
const EXEMPT: Case[] = (["an admin", "no install left"] as const).flatMap(
  (who): Case[] => [
    {
      as: "never told",
      now: "never told",
      guests: "off",
      who,
      is: "member",
    },
    { as: "member", now: "guest", guests: "off", who, is: "gone" },
  ],
);

async function becomes({ now, guests, who }: Case) {
  if (now !== "never told") await slackSays(now);
  await admitGuests(guests === "on");
  if (who === "an admin") await setRole("admin");
  if (who === "no install left") await uninstall();
}

const named = [...CASES, ...EXEMPT].map(
  (one) =>
    [
      `${one.as}, then ${one.now}, guests ${one.guests}${one.who ? `, ${one.who}` : ""}: ${one.is}`,
      one,
    ] as const,
);

describe("when what was waited for happens", () => {
  test.each(named)("%s", async (_, one) => {
    // Read while guests may ask, so only the wake is left to judge them.
    await admitGuests(true);
    const id = await happened(one.as);
    await becomes(one);
    const { woken } = await wake();
    if (one.is === "gone") {
      expect(woken).toBe(0);
      expect(await endOf(id)).toBe("asker_gone");
      return;
    }
    if (one.is !== "member") {
      // They may ask, and only by writing: nothing carries on for them.
      expect(woken).toBe(0);
      expect(await endOf(id)).toBe("needs_person");
      return;
    }
    expect(woken).toBe(1);
    expect(await turnKind()).toBe(one.is);
    expect(await handOut()).not.toBeNull();
    expect(await turnKind()).toBe(one.is);
  });
});

describe("when the woken turn is handed out", () => {
  // Woken while they were a member; one who was not by then is told instead.
  const woken = named.filter(([, { as }]) => as === "member");
  test.each(woken)("%s", async (_, one) => {
    await admitGuests(true);
    const id = await happened(one.as);
    expect((await wake()).woken).toBe(1);
    await becomes(one);
    const input = await handOut();
    if (one.is !== "gone") {
      expect(input).not.toBeNull();
      expect(await turnKind()).toBe(one.is);
      // The turn that armed the wait keeps what they asked as.
      const [armed] = await turnsOf(db, world.sessionId);
      expect(requesterSlackKindOf(armed?.requesterAuth)).toBe("member");
      return;
    }
    expect(input).toBeNull();
    expect((await wokenTurn()).status).toBe("cancelled");
    await wake();
    expect(await endOf(id)).toBe("asker_gone");
  });
});

describe("a turn that another agent's words began, when it is handed out", () => {
  /** The woken turn as one the asker's own request began, `via` an agent or not. */
  async function begunFor(askedAs: Known, via: boolean) {
    await admitGuests(true);
    await happened("member");
    await wake();
    const [first, last] = await turnsOf(db, world.sessionId);
    const { slack_user_kind: _, ...auth } = first?.requesterAuth as Record<
      string,
      unknown
    >;
    await db
      .update(turns)
      .set({
        requesterKind: "user",
        requesterId: idOf(world.asker),
        requesterAuth: {
          ...auth,
          ...(askedAs === "never told" ? {} : { slack_user_kind: askedAs }),
          ...(via ? { via: [{ agent_id: world.agentId }] } : {}),
        } as never,
      })
      .where(eq(turns.id, last?.id ?? 0));
  }

  test.each<Case>([
    { as: "member", now: "member", guests: "off", is: "member" },
    { as: "member", now: "guest", guests: "on", is: "guest" },
    { as: "member", now: "guest", guests: "off", is: "gone" },
    { as: "member", now: "external", guests: "on", is: "gone" },
    { as: "guest", now: "member", guests: "on", is: "guest" },
    { as: "never told", now: "member", guests: "off", is: "member" },
  ])(
    "[보안] asked for by a $as, now a $now, guests $guests: $is",
    async (one) => {
      await begunFor(one.as, true);
      await becomes(one);
      const input = await handOut();
      if (one.is === "gone") {
        expect(input).toBeNull();
        expect((await wokenTurn()).status).toBe("cancelled");
        return;
      }
      expect(input).not.toBeNull();
      expect(await turnKind()).toBe(one.is);
      expect((await wokenTurn()).requesterAuth).toMatchObject({
        via: [{ agent_id: world.agentId }],
      });
    },
  );

  test("one the person's own message began keeps what they were when they wrote", async () => {
    await begunFor("member", false);
    await slackSays("guest");
    expect(await handOut()).not.toBeNull();
    expect(await turnKind()).toBe("member");
  });
});

test.each(["guest", "external", "member"] as const)(
  "[보안] a woken turn of a session told of other channels, its asker %s by the time it is handed out",
  async (now) => {
    await admitGuests(true);
    await db.update(sessions).set({ closedToGuests: true });
    await happened("member");
    expect((await wake()).woken).toBe(1);
    await slackSays(now);
    const input = await handOut();
    expect(input === null).toBe(now !== "member");
    expect((await wokenTurn()).status === "cancelled").toBe(now !== "member");
  },
);

test("a guest's wait is not read any more once guests may not ask", async () => {
  await admitGuests(true);
  const id = await happened("member");
  await wake();
  await endTurn(db, world.sessionId, 2, "completed");
  await wake();
  const again = await armedWait(db, world);
  await waitDue(db, again);
  await slackSays("guest");
  await admitGuests(false);
  expect(await claimDue()).toEqual([]);
  expect(await endOf(again)).toBe("asker_gone");
  expect(await endOf(id)).toBe("done");
});

test("a woken turn a person stopped is not waited on for one who is a guest by then", async () => {
  const id = await happened("member");
  await wake();
  await slackSays("guest");
  await endTurn(db, world.sessionId, 2, "interrupted");
  await wake();
  expect(await endOf(id)).toBe("asker_gone");
});

describe("whose word on them counts", () => {
  test("the latest of the workspace's installs in their team, and of two at once the one that allows less", async () => {
    const other = await otherInstall(world.workspaceId);
    await admitGuests(true);
    await happened("member");
    await slackSays("guest", { ago: HOUR });
    await slackSays("member", { at: other });
    await wake();
    expect(await turnKind()).toBe("member");
    const at = new Date();
    await db.update(slackPeopleKinds).set({ seenAt: at });
    await handOut();
    expect(await turnKind()).toBe("guest");
  });

  test("not another workspace's, another team's, or one on somebody else", async () => {
    const id = randomUUID();
    await db.insert(workspaces).values({ id, slug: id, name: "Other" });
    await slackSays("external", { at: await otherInstall(id) });
    await slackSays("external", {
      at: await otherInstall(world.workspaceId, "T2"),
    });
    await db.insert(slackPeopleKinds).values({
      installationId,
      slackUserId: "U0OTHER",
      kind: "external",
      seenAt: new Date(),
    });
    await happened("member");
    expect((await wake()).woken).toBe(1);
    expect(await turnKind()).toBe("member");
  });

  test("an install left in another workspace or team tells nothing of one never told", async () => {
    const id = randomUUID();
    await db.insert(workspaces).values({ id, slug: id, name: "Other" });
    await otherInstall(id);
    await otherInstall(world.workspaceId, "T2");
    await admitGuests(true);
    await happened("never told");
    await uninstall();
    await wake();
    expect(await turnKind()).toBe("member");
  });

  test("an admin of another workspace is no admin here", async () => {
    const id = randomUUID();
    await db.insert(workspaces).values({ id, slug: id, name: "Other" });
    await db.insert(memberships).values({
      workspaceId: id,
      userId: idOf(world.asker),
      role: "admin",
    });
    await admitGuests(true);
    const wait = await happened("never told");
    await wake();
    expect(await endOf(wait)).toBe("needs_person");
  });
});

describe("one who asked on the console, by the Slack account they linked", () => {
  const links = (kind: SlackUserKind) =>
    linkSlackAccount(db, {
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      userId: idOf(world.asker),
      kind,
    });

  beforeEach(async () => {
    guestUse.open = false;
    await admitGuests(true);
  });

  test.each(["guest", "external"] as const)(
    "%s: the turn that armed the wait was theirs, so none is woken",
    async (kind) => {
      const id = await checksFinished();
      await links(kind);
      expect((await wake()).woken).toBe(0);
      expect(await endOf(id)).toBe("asker_gone");
      expect(await turnsOf(db, world.sessionId)).toHaveLength(1);
    },
  );

  test.each(["guest", "external"] as const)(
    "%s once the turn was woken: it ends unrun, though the agent is its requester",
    async (kind) => {
      const id = await checksFinished();
      expect((await wake()).woken).toBe(1);
      expect((await wokenTurn()).requesterKind).toBe("agent");
      await links(kind);
      expect(await handOut()).toBeNull();
      expect((await wokenTurn()).status).toBe("cancelled");
      await wake();
      expect(await endOf(id)).toBe("asker_gone");
    },
  );

  test("member: the turn is woken and handed out as theirs", async () => {
    await links("member");
    await checksFinished();
    expect((await wake()).woken).toBe(1);
    expect(await handOut()).not.toBeNull();
    expect((await wokenTurn()).requesterAuth).toMatchObject({
      root: { requester_kind: "user", requester_id: idOf(world.asker) },
    });
  });
});

test("a turn whose first asker is not named is held to the guest setting by how they asked", async () => {
  guestUse.open = false;
  const [session] = await db.select().from(schema.sessions);
  if (session === undefined) throw new Error("no session");
  const stands = (slack_user_kind: SlackUserKind) =>
    requesterStands(
      db,
      session,
      {
        actorId: null,
        requesterKind: "agent",
        requesterId: world.agentId,
        requesterAuth: {
          method: "wait",
          wait_id: randomUUID(),
          root: {
            requester_kind: null,
            requester_id: null,
            requester_auth: {
              method: "slack_link",
              installation_id: installationId,
              linked_account_id: randomUUID(),
              linked_account_revision: 1,
              slack_user_kind,
            },
            via: [],
          },
        } as never,
      },
      { routineOn: async () => false },
    );
  expect(await stands("guest")).toBe(false);
  expect(await stands("external")).toBe(false);
  expect(await stands("member")).toBe(true);
});
