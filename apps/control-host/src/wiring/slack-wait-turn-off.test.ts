import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { UserId, WaitId } from "@werft-ai/contracts";
import {
  createPostgresConversationStore,
  createPostgresPullRequests,
  createPostgresWaitListStore,
  createPostgresWaitReadStore,
  type Database,
  runWaitWakes,
} from "@werft-ai/db";
import { agents, sessionOutcomes } from "@werft-ai/db/schema";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpThread,
  followUpTurn,
} from "@werft-ai/db/testing/follow-ups";
import { fixtureSessionThread } from "@werft-ai/db/testing/session-thread";
import {
  armedWait,
  checksSeen,
  endTurn,
  WAIT_SESSION_BUDGET,
  type WaitWorld,
  waitWorld,
} from "@werft-ai/db/testing/waits";
import {
  AuthorizationUndecidedError,
  type LinkedSubject,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackWaitTurner } from "./slack-wait-turn-off.ts";

type Deps = Parameters<typeof slackWaitTurner>[0];

let client: PGlite;
let db: Database;
let world: WaitWorld;
let waitId: WaitId;
let presser: LinkedSubject;
let allowed: string[];
let unread: string | undefined;

beforeEach(async () => {
  allowed = ["session.submit", "session.read"];
  unread = undefined;
  client = await migratedPGlite();
  db = drizzle(client) as unknown as Database;
  world = await waitWorld(db);
  // The session's thread is in C1 of T1.
  await fixtureSessionThread(db, world.sessionId);
  waitId = await armedWait(db, world);
  presser = linked(world.asker.actor?.userId as UserId);
}, 60_000);

afterEach(async () => {
  await client.close();
});

const linked = (userId: string) =>
  ({
    status: "linked",
    workspaceId: world.workspaceId,
    userId,
    role: "member",
    linkedAccount: { id: crypto.randomUUID(), revision: 1 },
  }) as unknown as LinkedSubject;

const turner = () =>
  slackWaitTurner({
    db,
    secrets: () => ({ get: async () => "a-token" }) as never,
    botApi: {
      userInfo: async (_token: string, id: string) => ({ id, team_id: "T1" }),
    },
    // What an agent's manager does is never decided for in Slack.
    authorization: {
      authorize: async ({ action }: { action: string }) => {
        if (action === unread) {
          throw new AuthorizationUndecidedError(new Error("No policy"));
        }
        return {
          outcome: allowed.includes(action) ? "allow" : "deny",
          reason_code: "ok",
          effective_scopes: [],
        };
      },
    },
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        installationId: crypto.randomUUID(),
      }),
    },
    channelMembers: { membership: async () => "member" },
    links: { resolveLinkedSubject: async () => presser },
    bindings: {
      resolveSlackChannel: async () => null,
      findPendingApproval: async () => null,
      findLiveSlackChannel: async () => null,
    },
    consoleOrigin: "https://console.example",
  } as unknown as Deps);

const press = (
  over: Partial<Parameters<ReturnType<typeof turner>["turnOff"]>[0]> = {},
  turn: "turnOff" | "turnOn" = "turnOff",
) =>
  turner()[turn]({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    slackAppId: "app",
    appId: "A1",
    teamId: "T1",
    slackUserId: "U1",
    channelId: "C1",
    messageTs: "1700000000.000100",
    waitId,
    ...over,
  });

const stateOf = async () =>
  (await createPostgresWaitListStore(db).find(world.workspaceId, waitId))
    ?.state;

test("a press from another channel, team, workspace or agent's app does not reach the wait", async () => {
  for (const elsewhere of [
    { channelId: "C2" },
    { teamId: "T2" },
    { workspaceId: crypto.randomUUID() },
    { agentId: crypto.randomUUID() },
    { waitId: crypto.randomUUID() as WaitId },
  ]) {
    expect(await press(elsewhere)).toBe("unavailable");
    expect(await stateOf()).toBe("waiting");
  }
});

test("the person who asked turns it off once, from its own channel", async () => {
  expect(await press()).toBe("turned_off");
  expect(await stateOf()).toBe("ended");
  expect(await press()).toBe("already_ended");
});

test("turned off while a turn it woke runs, the press hears that the work goes on", async () => {
  const reads = createPostgresWaitReadStore(db);
  const [due] = await reads.claimDue({ limit: 1, leaseMs: 60_000 });
  if (due === undefined) throw new Error("the wait is not due");
  await reads.record(due, checksSeen(["unit"]));
  await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
  await endTurn(db, world.sessionId, 2, "running");
  expect(await press()).toBe("turned_off_at_work");
  expect(await press()).toBe("already_ended");
});

test("one armed in a thread is turned off there by the person who asked, while they may write there: no one views a conversation from Slack", async () => {
  const { id: conversationId } = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    kind: "channel",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
  });
  const place = { ...world, conversationId };
  const sourceTs = "1700000000.000200";
  const topicId = await followUpThread(db, place, sourceTs);
  const armedTurnId = await followUpTurn(db, place, topicId);
  waitId = await armedWait(db, world, {
    place: { topicId, armedTurnId, sourceTs },
  });
  const there = { teamId: FOLLOW_UP_TEAM, channelId: FOLLOW_UP_CHANNEL };
  expect(await press()).toBe("unavailable");
  allowed = [];
  expect(await press(there)).toBe("refused");
  expect(await stateOf()).toBe("waiting");
  allowed = ["session.submit"];
  const asker = presser;
  presser = linked(crypto.randomUUID());
  expect(await press(there)).toBe("refused");
  presser = asker;
  expect(await press(there)).toBe("turned_off");
  expect(await stateOf()).toBe("ended");
});

describe("[Turn on], once the replies on the session's pull request are off", () => {
  const on = () => press({}, "turnOn");

  beforeEach(async () => {
    await createPostgresPullRequests(db).savePullRequest({
      ownerId: world.workspaceId,
      sessionId: world.sessionId,
      actor: world.asker as never,
      repositoryId: "acme/api",
      number: 7,
      url: "https://github.com/acme/api/pull/7",
      title: "Retry failed payments",
      head: "fix/7",
      base: "main",
      created: true,
      githubRepositoryId: 77,
      follow: true,
    });
    waitId = await armedWait(db, world, {
      target: {
        kind: "pr_review",
        repositoryId: "acme/api",
        pullRequestNumber: 7,
      },
      followsReviews: true,
    });
    expect(await on()).toBe("not_off");
    expect(await press()).toBe("turned_off");
  });

  test("the person who asked turns them on once, from its own channel", async () => {
    expect(await press({ channelId: "C2" }, "turnOn")).toBe("unavailable");
    expect(await on()).toBe("turned_on");
    expect(await on()).toBe("not_off");
  });

  test("does not turn them on while they cannot be, and says so", async () => {
    await db.update(agents).set({ status: "paused" });
    expect(await on()).toBe("not_now");
    await db.update(agents).set({ status: "active" });
    expect(await on()).toBe("turned_on");
  });

  test("does nothing once the pull request is merged", async () => {
    await db.update(sessionOutcomes).set({ state: "merged" });
    expect(await on()).toBe("not_off");
  });

  test("anyone else there does not, nor an account with no link", async () => {
    const asker = presser;
    presser = linked(crypto.randomUUID());
    expect(await on()).toBe("refused");
    presser = { status: "unlinked" } as LinkedSubject;
    expect(await on()).toBe("unlinked");
    presser = asker;
    expect(await on()).toBe("turned_on");
  });
});

test("anyone else there does not, nor an account with no link", async () => {
  presser = linked(crypto.randomUUID());
  expect(await press()).toBe("refused");
  allowed.push("conversation_turn.read");
  expect(await press()).toBe("refused");
  presser = { status: "unlinked" } as LinkedSubject;
  expect(await press()).toBe("unlinked");
  expect(await stateOf()).toBe("waiting");
});

test("a policy that cannot be read is a failure, not a refusal of the presser", async () => {
  unread = "session.read";
  await expect(press()).rejects.toBeInstanceOf(AuthorizationUndecidedError);
  expect(await stateOf()).toBe("waiting");
});
