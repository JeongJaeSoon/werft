// What is asked for in the channel work came from, of work a person moved to a
// code channel: it goes there while only people of the workspace are in the
// code channel, whichever way it was asked. The stores, the policy, the session
// service and the passes are the real ones; Slack and the engine are stand-ins.
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type RoutineLocalTime,
  type RoutineTimeZone,
  routineNoticeText,
  type SessionId,
  SLACK_NOTICE_MESSAGES,
  type TaskProposalId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_APP,
  FOLLOW_UP_TEAM,
  followUpThread,
} from "@werft-ai/db/testing/follow-ups";
import { idOf } from "@werft-ai/db/testing/people";
import { createConversationCalls } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { createMentionConversationTurns } from "../api/conversation-runtime.ts";
import {
  CODE,
  type CodeChannelHandoffs,
  codeChannelHandoffs,
  ORIGIN,
} from "../testing/code-channel-handoffs.ts";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import {
  threadWaitArmed,
  threadWaitChecksFinish,
} from "../testing/thread-wait-pass.ts";
import { MINUTE, SPAWN } from "../testing/woken-turns.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { wireChannelReads } from "../wiring/channel-reading.ts";
import { createSlackBotApi } from "../wiring/chat-slack.ts";
import { slackTaskProposalStarter } from "../wiring/slack-proposal-start.ts";
import { slackRoutineRuns } from "./routine-runs.ts";

type Origin = "public_channel" | "private_channel";
type Moved = { sessionId: SessionId; threadTs: string };

const WORDS = SLACK_NOTICE_MESSAGES.en;
const IN_CODE = ["U0ASKER", "U0BOT"];
const ROUTINE = "Monday numbers";
const DAY = 24 * 60 * MINUTE;

let c: CodeChannelHandoffs;
afterEach(() => c.close());

/** Work of a thread, its first turn answered, moved to a code channel. */
async function movedWork(origin: Origin): Promise<Moved> {
  c = await codeChannelHandoffs(await migratedPGlite(), origin);
  const { sessionId, threadTs } = await c.begun();
  if (origin === "private_channel") {
    // As a session begun in one is: its members' alone.
    await c.sql(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
       SELECT id, owner_id, workspace_id, 'private_channel'
       FROM sessions WHERE id = $1`,
      sessionId,
    );
  }
  await c.ends(sessionId, "I will look.");
  await c.pass();
  await c.moved(sessionId);
  await c.pass();
  return { sessionId, threadTs };
}

const topicOf = (threadTs: string) =>
  followUpThread(c.w.db, c.w.world, threadTs);

/** The person calls the agent in another thread of the channel. */
async function mentioned(origin: Origin): Promise<string> {
  const { w } = c;
  const threadTs = w.nextTs();
  const started = await createMentionConversationTurns({
    calls: createConversationCalls({
      store: schema.createPostgresConversationCalls(w.db, {
        mentionCarried: schema.takeMentionCarried,
      }),
      catalog: w.catalog,
    }),
    queue: schema.createPostgresConversationTurnQueue(w.db, w.secretKey),
    agents: schema.createPostgresAgentStore(w.db),
    catalog: w.catalog,
    runtimeKinds: ["claude_agent_sdk"],
    slackGrant: async () => null,
    statuses: schema.createPostgresMentionTurnStatuses(w.db),
  }).start(
    {
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      conversationId: w.world.conversationId,
      topicId: await topicOf(threadTs),
      installationId: w.place.installationId,
      message: { teamId: FOLLOW_UP_TEAM, channelId: ORIGIN, ts: threadTs },
      requesterUserId: w.person.userId,
      text: "Add the fourth quarter to it.",
      written: [],
      surfaceSubject: {
        slackUserId: w.person.slackUserId,
        subject: {
          principal: {
            kind: "installation",
            id: w.place.installationId,
            owner_id: w.world.workspaceId,
            workspace_id: w.world.workspaceId,
            scopes: ["sessions:read", "sessions:write"],
          },
          actor_user_id: w.person.userId,
          linked_account: { id: w.person.linkId, revision: 1 },
          surface: {
            kind: "slack",
            binding_id: w.place.bindingId,
            channel_kind: origin,
            slack_user_kind: "member",
            ceiling: {
              actions: ["session.read", "session.submit"],
              disclosure: "full",
            },
            agent_id: w.world.agentId,
            channel_id: ORIGIN,
          },
        },
      },
    },
    async () => {},
  );
  if (started.outcome !== "queued") throw new Error(started.outcome);
  return threadTs;
}

const effect = async (turnId: string) =>
  (
    await c.sql<{ task_effect: string }>(
      "SELECT task_effect FROM conversation_turns WHERE id = $1",
      turnId,
    )
  )[0]?.task_effect;

/** One way something is asked of the work, and what came of it. */
type Way = {
  /** Up to the last step before the work is given it. */
  asks(work: Moved, origin: Origin): Promise<() => Promise<string | undefined>>;
  kept: string;
  /** The same where Slack did not say who is there, when that is another. */
  unsaid?: string;
  /** What is said of it when it is kept: to the person alone, or in the thread. */
  alone: string[];
  inThread: string[];
};

const WAYS: Record<string, Way> = {
  "a mention in another thread": {
    async asks({ sessionId }, origin) {
      await mentioned(origin);
      return async () => {
        const { turnId } = await c.w.runNext({
          tool: "route_to_task",
          task_id: sessionId,
          reason: "it is the same work",
        });
        await c.w.endings();
        return effect(turnId);
      };
    },
    kept: "refused",
    alone: [WORDS.codeChannelInputHeld],
    inThread: [],
  },
  "a wait that is over": {
    async asks({ threadTs }) {
      await threadWaitArmed(c.w, { topicId: await topicOf(threadTs) });
      expect(await threadWaitChecksFinish(c.w)).toMatchObject({ queued: 1 });
      return found;
    },
    kept: "refused",
    alone: [],
    inThread: [WORDS.codeChannelWokenHeld],
  },
  "a reminder that is due": {
    async asks({ threadTs }) {
      const { id } = await followUpSet(c.w, {
        topicId: await topicOf(threadTs),
      });
      await followUpComesDue(c.w, id);
      await followUpPass(c.w);
      return found;
    },
    kept: "refused",
    alone: [],
    inThread: [WORDS.codeChannelWokenHeld],
  },
  "work handed to another agent that came back": {
    async asks({ threadTs }) {
      const { turnId } = await c.w.askedTurn(await topicOf(threadTs));
      await c.h.within(turnId, (held) => c.h.handOff(held, c.receiver));
      await c.w.answered(turnId);
      await c.h.apiPass();
      const [given] = await c.h.given();
      if (given === undefined) throw new Error("nothing was handed on");
      await c.h.done(given.id);
      await c.h.apiPass();
      await c.h.wakes();
      return found;
    },
    kept: "refused",
    alone: [],
    inThread: [WORDS.codeChannelWokenHeld],
  },
  "a proposal's [Start]": {
    async asks({ threadTs }) {
      const start = await proposed(threadTs);
      return async () => {
        await start();
        return (await proposalNow())?.state;
      };
    },
    kept: "open",
    alone: [WORDS.codeChannelInputHeld],
    inThread: [],
  },
  "a routine's run": {
    async asks({ threadTs }) {
      const pass = await routineDue(threadTs);
      return async () => {
        await pass();
        return (await runsNow())[0]?.state;
      };
    },
    kept: "failed",
    unsaid: "skipped",
    alone: [],
    inThread: [
      routineNoticeText("en", {
        kind: "code_channel_held",
        name: ROUTINE,
        again: true,
      }),
    ],
  },
};

/** The woken turn finds work to do. */
async function found() {
  const { turnId } = await c.w.runNext(SPAWN);
  await c.w.endings();
  return effect(turnId);
}

/** A proposal open in the thread, made from the message its work is of. */
async function proposed(threadTs: string) {
  const { w } = c;
  const { workspaceId, agentId, conversationId } = w.world;
  const topicId = await topicOf(threadTs);
  const { turnId } = await w.askedTurn(topicId);
  // No one asked for it: the agent offered it on its own.
  await c.sql(
    "UPDATE conversation_turns SET requester_kind = 'agent', requester_id = $2 WHERE id = $1",
    turnId,
    agentId,
  );
  await w.answered(turnId);
  const proposalId = randomUUID() as TaskProposalId;
  const store = schema.createPostgresTaskProposalStore(w.db);
  const opened = await store.openAtomic({
    proposalId,
    workspaceId,
    agentId,
    conversationId,
    topicId,
    turnId,
    sourceTs: threadTs,
    draft: {
      goal: "add the fourth quarter",
      doneWhen: "it is in the sheet",
      repository: null,
    },
    openForMs: DAY,
    skip: () => null,
  });
  if (opened.outcome !== "opened") throw new Error(opened.outcome);
  const { sessions, ...reads } = c.slackDeps;
  const access = wireAuthorization(reads);
  const [app] = await c.sql<{ id: string }>("SELECT id FROM slack_apps");
  const starter = slackTaskProposalStarter({
    db: w.db,
    secrets: reads.secrets,
    botApi: createSlackBotApi({ apiUrl: reads.apiUrl, fetch: reads.fetch }),
    authorization: access.authorization,
    agents: schema.createPostgresAgentIdentityStore(w.db),
    links: schema.createPostgresLinkedAccountStore(w.db),
    bindings: schema.createPostgresSurfaceBindingStore(w.db),
    sessions,
    catalog: w.catalog,
    outbox: schema.createPostgresSlackOutboxStore(w.db),
    consoleOrigin: null,
    lookAroundTargets: async () => "unchecked",
    channelReads: wireChannelReads({ ...reads, access }, w.secretKey),
    logger: w.logger,
  });
  return () =>
    starter.start({
      proposalId,
      agentId,
      workspaceId,
      appId: FOLLOW_UP_APP,
      slackAppId: app?.id ?? "",
      teamId: FOLLOW_UP_TEAM,
      slackUserId: w.person.slackUserId,
      channelId: ORIGIN,
      threadTs,
      messageTs: threadTs,
    });
}

const proposalNow = async () =>
  (await c.sql<{ state: string }>("SELECT state FROM task_proposals"))[0];
const runsNow = () =>
  c.sql<{ state: string; reason: string | null }>(
    "SELECT state, reason FROM routine_runs ORDER BY scheduled_at",
  );

/** A daily routine of the thread whose time has come, its first line up. */
async function routineDue(threadTs: string) {
  const pass = await routineMade(threadTs);
  expect(await pass()).toMatchObject({ opened: 1, started: 0, failed: 0 });
  await c.pass();
  return pass;
}

/** The routine, and the role's pass over it. */
async function routineMade(threadTs: string) {
  const { w } = c;
  await schema.createPostgresRoutineStore(w.db).create({
    id: randomUUID(),
    workspaceId: w.world.workspaceId,
    agentId: w.world.agentId,
    createdByUserId: w.person.userId,
    name: ROUTINE,
    instructions: "Bring the numbers up to date.",
    schedule: {
      kind: "daily",
      // Half a day away: no scheduled time falls between the two.
      time: new Date(Date.now() + DAY / 2)
        .toISOString()
        .slice(11, 16) as RoutineLocalTime,
    },
    timeZone: "UTC" as RoutineTimeZone,
    installationId: w.place.installationId,
    channelId: ORIGIN,
    threadTs,
    talk: null,
    runTokenMax: null,
    kind: "task",
    sources: null,
    nextRunAt: Date.now() - 1_000,
  });
  return () =>
    slackRoutineRuns({
      db: w.db,
      pool: { connect: () => Promise.reject(new Error("not asked")) },
      environment: {
        EXECUTION_SLOT_LIMIT: "10",
        SESSION_COST_LIMIT_USD: "25",
        STORAGE_LIMIT_BYTES: "1073741824",
      },
      logger: w.logger,
      secretKey: w.secretKey,
      catalog: w.catalog as never,
      outbox: schema.createPostgresSlackOutboxStore(w.db),
      claimMs: MINUTE,
      slackApiUrl: c.slackDeps.apiUrl,
      fetch: c.slackDeps.fetch,
    })({ limit: 10, deadline: Date.now() + 30_000 });
}

const turnsOf = async (sessionId: SessionId) =>
  (await c.sql("SELECT 1 FROM turns WHERE session_id = $1", sessionId)).length;

/** The last step taken: what the work, the person and the channels got. */
async function outcomeOf(work: Moved, step: () => Promise<string | undefined>) {
  // What was said before it is posted by then.
  await c.pass();
  const before = await turnsOf(work.sessionId);
  const alone = c.w.toldAlone.length;
  const came = await step();
  const posts = await c.pass();
  return {
    came,
    taken: (await turnsOf(work.sessionId)) - before,
    sessions: await c.sql(
      "SELECT id FROM session_links WHERE closed_at IS NULL",
    ),
    alone: c.w.toldAlone.slice(alone),
    posts,
  };
}

const NOBODY_ELSE = () => c.membersNow(CODE, IN_CODE);
const OUTSIDE = {
  "a guest is in the code channel": () =>
    c.membersNow(CODE, [...IN_CODE, "U0GUEST"]),
  "someone of another organization is in the code channel": () =>
    c.membersNow(CODE, [...IN_CODE, "U0PARTNER"]),
  "Slack does not say who is in the code channel": async () => {
    await c.membersNow(CODE, IN_CODE);
    c.slack.silentOn = [CODE];
  },
};

const GUEST = "a guest is in the code channel";
const SILENT = "Slack does not say who is in the code channel";

/**
 * Who else is there when `way` asks. Who keeps work from being given out is
 * one rule's answer, tested where it is made (slack-code-channel-gate.test.ts);
 * here every way meets a guest, and each place that asks the rule (a
 * conversation's turn, a proposal's press, a routine's pass) meets no answer.
 */
const whoElse = (way: string, origin: Origin): (keyof typeof OUTSIDE)[] => {
  if (origin === "private_channel") return [GUEST];
  if (way === "a mention in another thread") {
    return Object.keys(OUTSIDE) as (keyof typeof OUTSIDE)[];
  }
  return way === "a proposal's [Start]" || way === "a routine's run"
    ? [GUEST, SILENT]
    : [GUEST];
};

describe.each(["public_channel", "private_channel"] as const)(
  "work of a %s in a code channel",
  (origin) => {
    // A private channel's routine sees that channel alone: below.
    const ways = Object.keys(WAYS).filter(
      (name) => origin === "public_channel" || name !== "a routine's run",
    );
    describe.each(ways)("asked for by %s", (name) => {
      const way = WAYS[name] as Way;

      test("is given it while only the workspace's people are there", async () => {
        const work = await movedWork(origin);
        const step = await way.asks(work, origin);
        await NOBODY_ELSE();
        const out = await outcomeOf(work, step);
        expect(out.taken).toBe(1);
        expect(out.came).not.toBe(way.kept);
        expect(out.alone).toEqual([]);
      });

      test.each(whoElse(name, origin))(
        "is not given it when %s",
        async (who) => {
          const work = await movedWork(origin);
          const step = await way.asks(work, origin);
          await OUTSIDE[who]();
          const out = await outcomeOf(work, step);
          expect(out.came).toBe((who === SILENT && way.unsaid) || way.kept);
          expect(out.taken).toBe(0);
          expect(out.sessions).toHaveLength(1);
          expect(out.alone).toEqual(
            way.alone.map((text) => ({
              channelId: ORIGIN,
              userId: "U0ASKER",
              text,
            })),
          );
          expect(out.posts.filter(({ channel }) => channel === CODE)).toEqual(
            [],
          );
          const said = out.posts.filter(({ edits }) => edits === null);
          expect(said.map(({ text }) => text)).toEqual(way.inThread);
          expect(
            said.every(
              ({ channel, thread }) =>
                channel === ORIGIN && thread === work.threadTs,
            ),
          ).toBe(true);
        },
      );
    });

    test("a proposal kept from it starts at a later press, once the guest left", async () => {
      const work = await movedWork(origin);
      const press = await proposed(work.threadTs);
      await OUTSIDE["a guest is in the code channel"]();
      await press();
      expect(await proposalNow()).toEqual({ state: "open" });
      await NOBODY_ELSE();
      const out = await outcomeOf(work, async () => {
        await press();
        return (await proposalNow())?.state;
      });
      expect(out).toMatchObject({ came: "started", taken: 1 });
    });
  },
);

const bindingOf = async (channel: string) => {
  const [row] = await c.sql<{ id: string }>(
    "SELECT id FROM surface_bindings WHERE external_surface_id = $1",
    channel,
  );
  return row?.id ?? "";
};
const stopBy = () => ({
  principal: c.w.admin,
  workspaceId: c.w.world.workspaceId,
  agentId: c.w.world.agentId,
  reason: "a drill",
});
const channelStop = (channel: string) => ({
  stop: async () =>
    schema
      .createPostgresSurfaceBindingStore(c.w.db)
      .emergencyStop({ ...stopBy(), bindingId: await bindingOf(channel) }),
  turnOn: async () =>
    schema
      .createPostgresSurfaceBindingStore(c.w.db)
      .endEmergencyStop({ ...stopBy(), bindingId: await bindingOf(channel) }),
});
const STOPS = {
  channel: channelStop(ORIGIN),
  "code channel": channelStop(CODE),
  agent: {
    stop: () =>
      schema.createPostgresAgentEmergencyStopStore(c.w.db).stop(stopBy()),
    turnOn: () =>
      schema.createPostgresAgentEmergencyStopStore(c.w.db).reenable(stopBy()),
  },
  workspace: {
    stop: () =>
      schema
        .createPostgresWorkspaceEmergencyStopStore(c.w.db)
        .stop({ ...stopBy(), actorUserId: idOf(c.w.admin) }),
    turnOn: () =>
      schema
        .createPostgresWorkspaceEmergencyStopStore(c.w.db)
        .reenable({ ...stopBy(), actorUserId: idOf(c.w.admin) }),
  },
};

const STOPPED = Object.keys(STOPS) as (keyof typeof STOPS)[];

// Every way meets every stop once, half of them before the stop and half
// after it. That each stop ends every kind of post at both times is
// emergency-stop-posts.test.ts.
describe.each(STOPPED)(
  "[보안] with a guest in the code channel and an emergency stop of the %s",
  (whose) => {
    const { stop, turnOn } = STOPS[whose];
    const half = (rest: number) =>
      Object.keys(WAYS).filter(
        (_, at) => (at + STOPPED.indexOf(whose)) % 2 === rest,
      );
    /** The new posts of a pass, the stop's own line aside. */
    const newPosts = async () =>
      (await c.pass()).filter(
        ({ kind, edits }) => edits === null && kind !== "emergency_stop_notice",
      );

    test.each(half(0))(
      "%s says nothing in either place, nor once the stop is over",
      async (name) => {
        const work = await movedWork("public_channel");
        const step = await (WAYS[name] as Way).asks(work, "public_channel");
        await OUTSIDE["a guest is in the code channel"]();
        await c.pass();
        const before = await turnsOf(work.sessionId);
        // Its line is written, and the stop comes before it goes.
        await step();
        expect((await stop()).outcome).toBe("stopped");
        expect(await newPosts()).toEqual([]);
        expect(["ended", "reenabled"]).toContain((await turnOn()).outcome);
        expect(await newPosts()).toEqual([]);
        expect(await turnsOf(work.sessionId)).toBe(before);
      },
    );

    test.each(half(1))(
      "%s says nothing in either place when it comes to the work after the stop",
      async (name) => {
        const work = await movedWork("public_channel");
        const step = await (WAYS[name] as Way).asks(work, "public_channel");
        await OUTSIDE["a guest is in the code channel"]();
        await c.pass();
        const before = await turnsOf(work.sessionId);
        expect((await stop()).outcome).toBe("stopped");
        // The stop may have left no turn to run.
        await step().catch((error) => {
          expect(String(error)).toContain("no turn is in line");
        });
        expect(await newPosts()).toEqual([]);
        expect(["ended", "reenabled"]).toContain((await turnOn()).outcome);
        expect(await newPosts()).toEqual([]);
        expect(await turnsOf(work.sessionId)).toBe(before);
      },
    );
  },
);

test("[보안] the line that work goes on in a code channel ends with a stop there", async () => {
  const lineOf = async (stopped: boolean) => {
    const work = await movedWork("public_channel");
    const step = await (WAYS["a mention in another thread"] as Way).asks(
      work,
      "public_channel",
    );
    await NOBODY_ELSE();
    await step();
    if (stopped) await STOPS["code channel"].stop();
    const texts = (await c.pass()).map(({ text }) => text);
    return texts.includes(WORDS.codeChannelRouted);
  };
  expect(await lineOf(false)).toBe(true);
  await c.close();
  expect(await lineOf(true)).toBe(false);
});

test("[보안] a stop of another channel leaves the line on work of a code channel to go", async () => {
  const work = await movedWork("public_channel");
  const step = await (WAYS["a wait that is over"] as Way).asks(
    work,
    "public_channel",
  );
  await OUTSIDE["a guest is in the code channel"]();
  await step();
  await c.sql(
    `INSERT INTO surface_bindings SELECT (jsonb_populate_record(b,
       jsonb_build_object('id', gen_random_uuid(),
         'external_surface_id', 'C0OTHER'))).*
     FROM surface_bindings b WHERE external_surface_id = $1`,
    ORIGIN,
  );
  expect((await channelStop("C0OTHER").stop()).outcome).toBe("stopped");
  expect((await c.pass()).map(({ text }) => text)).toContain(
    WORDS.codeChannelWokenHeld,
  );
});

test("a routine whose run was kept from it stays on for its next time", async () => {
  const { threadTs } = await movedWork("public_channel");
  const pass = await routineDue(threadTs);
  await OUTSIDE["a guest is in the code channel"]();
  expect(await pass()).toMatchObject({ failed: 1 });
  expect(await runsNow()).toEqual([{ state: "failed", reason: "failed" }]);
  const [routine] = await c.sql(
    "SELECT state, consecutive_misses, next_run_at > now() AS to_come FROM routines",
  );
  expect(routine).toEqual({
    state: "on",
    consecutive_misses: 1,
    to_come: true,
  });
});

test("a private channel's routine is given no work of a code channel, whoever is there", async () => {
  const work = await movedWork("private_channel");
  const pass = await routineMade(work.threadTs);
  await NOBODY_ELSE();
  const out = await outcomeOf(work, async () => {
    await pass();
    return (await runsNow())[0]?.state;
  });
  expect(out).toMatchObject({ came: "skipped", taken: 0, posts: [] });
  expect(await runsNow()).toEqual([
    { state: "skipped", reason: "place_unreachable" },
  ]);
});
