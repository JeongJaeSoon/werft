import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { StructuredLogger } from "@werft-ai/observability";
import { type ConversationToolTurn, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { wireAuthorization } from "./authorization.ts";
import { consoleCallerOf } from "./chat-slack.ts";
import { consoleScheduledWork } from "./scheduled-work.ts";
import { wireScheduledWorkTool } from "./scheduled-work-tool.ts";
import { slackHome } from "./slack-home.ts";
import {
  slackRoutinePauser,
  slackRoutineResumedLines,
} from "./slack-routine-pause.ts";

/**
 * Who stops an agent's work at set times: said in words, pressed in a thread
 * and pressed on the Home tab, over a real store and the policy both roles
 * assemble. Only Slack is a stand-in.
 */

const CHANNEL = "C0PRESS";
const TEAM = "T0PRESS";
const THREAD_TS = "1792700000.000500";
const logger = new StructuredLogger({ sinks: [] });
let client: PGlite;
let db: Database;
let stage: ProposalPressStage;
type Person = Awaited<ReturnType<ProposalPressStage["member"]>>;
type Who = "maker" | "team" | "admin" | "other" | "unlinked" | "guest";
let people: Record<Who, Person>;

/** Slack's own answer on who a person is, to whichever call asks. */
const slackUser = (id: string) => ({
  id,
  team_id: TEAM,
  is_restricted: id === people.guest.slackUserId,
});
const secrets = () => ({ get: async () => randomUUID() }) as never;

function wired(resumed?: (routineId: string) => Promise<void>) {
  const { authorization, channelMembers } = wireAuthorization({
    db,
    apiUrl: "https://slack.example/api",
    fetch: Object.assign(
      async (input: unknown, init?: { body?: unknown }) => {
        const asked = new URLSearchParams(
          String(init?.body ?? new URL(String(input)).search),
        );
        return Response.json({
          ok: true,
          user: slackUser(String(asked.get("user"))),
        });
      },
      { preconnect: () => {} },
    ) as typeof fetch,
    appStore: schema.createPostgresSlackAppStore(
      db,
      SecretKey.fromHex(
        Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
        "TEST_KEY",
      ),
    ),
    secrets,
    logger,
  });
  const deps = {
    db,
    authorization,
    channelMembers,
    startChannels: {
      named: async ({ viewerUserId }: { viewerUserId: string | null }) => ({
        name: viewerUserId === null ? null : `seen-by-${viewerUserId}`,
        is_private: true,
      }),
      botName: async () => null,
    },
    logger,
    consoleOrigin: "https://console.example",
    followUps: "on" as const,
    resumed,
  };
  const slack = {
    ...deps,
    secrets,
    botApi: {
      userInfo: async (_token: string, id: string) => slackUser(id),
    } as never,
    agents: schema.createPostgresAgentIdentityStore(db),
    links: schema.createPostgresLinkedAccountStore(db),
    bindings: schema.createPostgresSurfaceBindingStore(db),
  };
  return {
    home: slackHome({
      ...deps,
      // No session is stopped here.
      sessions: {} as never,
      githubOAuth: { client: async () => null },
    }),
    pauser: slackRoutinePauser(slack),
    routines: consoleScheduledWork(deps),
    toolFor: (turn: ConversationToolTurn, followUps: "on" | "record") =>
      wireScheduledWorkTool({
        ...slack,
        followUps,
        store: {
          admit: async () => ({ outcome: "admitted", turn }),
          markInternalRead: async () => true,
        },
        door: {} as never,
        sharingOf: async () => "internal",
        timeZoneOf: async () => null,
        appStore: {
          findForAgent: async () =>
            ({ id: stage.slackAppId, appId: stage.appId }) as never,
        },
      }),
  };
}

/** What the person says to the agent in a thread of the public channel. */
async function said(
  person: Person,
  args: { action: "list" } | { action: "stop" | "resume"; id: string },
  followUps: "on" | "record" = "on",
  /** Said to it in a direct message instead. */
  dm = false,
) {
  await client.query(
    "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
    [stage.turnId, JSON.stringify({ slackUserId: person.slackUserId })],
  );
  const linked = person !== people.unlinked && person !== people.guest;
  const turn: ConversationToolTurn = {
    turnId: stage.turnId,
    workspaceId: stage.workspaceId,
    agentId: stage.agentId,
    conversationId: stage.conversationId,
    topicId: stage.topicId,
    requester: linked
      ? { kind: "user", id: person.userId }
      : { kind: "slack_user", id: person.slackUserId },
    installationId: stage.installationId,
    place: dm
      ? { kind: "dm", personUserId: person.userId }
      : {
          kind: "channel",
          teamId: TEAM,
          channelId: CHANNEL,
          private: false,
        },
    thread: { teamId: TEAM, channelId: CHANNEL, ts: THREAD_TS },
  };
  return wired()
    .toolFor(turn, followUps)
    .call({
      runtimeId: randomUUID() as never,
      turnId: stage.turnId,
      leaseId: randomUUID() as never,
      args,
    });
}

const at = (person: Person) => ({
  workspaceId: stage.workspaceId,
  agentId: stage.agentId,
  slackAppId: stage.slackAppId,
  appId: stage.appId,
  teamId: TEAM,
  slackUserId: person.slackUserId,
});
const press = (person: Person, id: string, channelId = CHANNEL) => ({
  ...at(person),
  channelId,
  threadTs: THREAD_TS,
  messageTs: "1792700000.000600",
  routineId: id,
});

async function routine(state: "on" | "paused" = "on", name = "Weekly report") {
  const id = randomUUID();
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id, name,
       instructions, schedule, time_zone, installation_id, channel_id, state,
       paused_reason, next_run_at)
     VALUES ($1, $2, $3, $4, $5, 'what it is told', '{"kind":"daily","time":"09:00"}',
       'UTC', $6, $7, $8, CASE WHEN $8 = 'paused' THEN 'person' END,
       now() + interval '1 day')`,
    [
      id,
      stage.workspaceId,
      stage.agentId,
      people.maker.userId,
      name,
      stage.installationId,
      CHANNEL,
      state,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return id;
}

let threads = 0;
async function lookBack(note = "See how the release went") {
  const id = randomUUID();
  threads += 1;
  // A thread has one open look back.
  const topic = await schema
    .createPostgresConversationStore(db)
    .findOrCreateThreadTopic(stage.conversationId, {
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: `${1792600000 + threads}.000300`,
    });
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
       conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
       source_ts, due_at, note, state)
     VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, '1792800000.000200',
       '2027-01-05T10:00:00Z', $8, 'pending')`,
    [
      id,
      stage.workspaceId,
      stage.agentId,
      stage.conversationId,
      topic.id,
      stage.turnId,
      people.maker.userId,
      note,
    ],
  );
  await client.exec("SET session_replication_role = DEFAULT");
  return id;
}

const stateOf = async (
  table: "routines" | "conversation_follow_ups",
  id: string,
) =>
  (
    await client.query<{ state: string }>(
      `SELECT state FROM ${table} WHERE id = $1`,
      [id],
    )
  ).rows[0]?.state;

/** Werft's lines in the thread since the last look, oldest first. */
const lines = async () =>
  (
    await client.query<{ body: Record<string, unknown>; thread_ts: string }>(
      `DELETE FROM slack_outbox WHERE kind = 'routine_notice'
       RETURNING body, thread_ts`,
    )
  ).rows;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  stage = await proposalPressStage(db);
  people = {
    maker: await stage.member(),
    team: await stage.member(),
    admin: await stage.member(),
    other: await stage.member(),
    unlinked: await stage.member(null),
    guest: await stage.member(null),
  };
  await client.query(
    "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
    [people.admin.userId],
  );
  // The agent's managing team is a team of its own, and `other` is not on it.
  await client.query("UPDATE member_teams SET holds_unassigned = false");
  await client.query("DELETE FROM member_team_members WHERE user_id <> $1", [
    people.team.userId,
  ]);
  await client.query(
    "UPDATE slack_installations SET status = 'verified', verified_at = now(), bot_user_id = 'U0BOT' WHERE id = $1",
    [stage.installationId],
  );
  await db.insert(schema.agentIdentities).values({
    id: randomUUID(),
    workspaceId: stage.workspaceId,
    agentId: stage.agentId,
    provider: "slack_bot",
    installationId: stage.installationId,
    externalPrincipalId: "U0BOT",
    credentialRef: `slack_app:${stage.slackAppId}/slack_bot_token`,
    status: "active",
  });
  await schema.createPostgresSlackPeopleKindStore(db).rememberRead(
    stage.installationId,
    Object.values(people).map((one) => ({
      slackUserId: one.slackUserId,
      kind: one === people.guest ? ("guest" as const) : ("member" as const),
    })),
    new Date(),
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

test("a list names a channel as the person who asks may see it, never by its id", async () => {
  await routine();
  for (const [who, name] of [
    ["maker", `#seen-by-${people.maker.userId}`],
    ["unlinked", null],
  ] as const) {
    const answer = await said(people[who], { action: "list" });
    if (answer.outcome !== "listed") throw new Error(answer.outcome);
    expect(answer.text).not.toContain(CHANNEL);
    expect(JSON.parse(answer.text).work[0].channel).toBe(name);
  }
}, 30_000);

describe("who stops a routine", () => {
  test.each([
    ["maker", true, null],
    ["team", true, null],
    ["admin", true, null],
    ["other", false, "no_right"],
    ["unlinked", false, "account_not_linked"],
    ["guest", false, "no_right"],
  ] as const)(
    "%s: %p, in words, by the button and on the Home tab alike",
    async (who, may, reason) => {
      const person = people[who];
      const { pauser, home } = wired();
      await lines();

      const inWords = await routine();
      expect(await said(person, { action: "stop", id: inWords })).toEqual(
        may
          ? { outcome: "stopped" }
          : { outcome: "refused", reason: reason as never },
      );
      expect(await stateOf("routines", inWords)).toBe(may ? "paused" : "on");
      expect(await lines()).toHaveLength(may ? 1 : 0);

      const pressed = await routine();
      expect(await pauser.pause(press(person, pressed))).toBe(
        may ? "paused" : "refused",
      );
      expect(await stateOf("routines", pressed)).toBe(may ? "paused" : "on");

      if (who === "unlinked" || who === "guest") return;
      const onTab = await routine();
      expect(
        await home.move(
          {
            kind: "confirmed",
            userId: person.userId,
            role: who === "admin" ? "owner" : "member",
          },
          at(person),
          { act: "routine_pause", id: onTab },
        ),
      ).toBe(may ? "moved" : "refused");
      expect(await stateOf("routines", onTab)).toBe(may ? "paused" : "on");
    },
    30_000,
  );

  test("the line says who stopped it, with the button that turns it back on", async () => {
    await lines();
    const id = await routine("on", "Weekly <!channel> report");
    await said(people.maker, { action: "stop", id });
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    expect(line?.thread_ts).toBe(THREAD_TS);
    expect(line?.body).toMatchObject({
      resume_routine_id: id,
      mention_user_ids: [people.maker.slackUserId],
      under_stop: "goes",
    });
    expect(String(line?.body.text)).toContain(`<@${people.maker.slackUserId}>`);
  }, 30_000);
});

describe("a routine of an agent with no managing team yet", () => {
  const holds = (held: boolean) =>
    client.query(
      `UPDATE member_teams SET holds_unassigned = $1
       WHERE id = (SELECT managing_team_id FROM agents WHERE id = $2)`,
      [held, stage.agentId],
    );
  const inTeam = (who: Who, role: "member" | "manager") =>
    client.query(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       SELECT $1, workspace_id, managing_team_id, $2, $3 FROM agents WHERE id = $4
       ON CONFLICT (team_id, user_id) WHERE removed_at IS NULL DO UPDATE SET role = excluded.role`,
      [randomUUID(), people[who].userId, role, stage.agentId],
    );
  const confirmed = (who: Who) =>
    ({
      kind: "confirmed",
      userId: people[who].userId,
      role: who === "admin" ? "owner" : "member",
    }) as const;
  const teamRole = async () =>
    (
      await client.query<{ role: "member" | "manager" }>(
        "SELECT role FROM member_team_members WHERE user_id = $1",
        [people.team.userId],
      )
    ).rows[0]?.role ?? "member";
  let before: "member" | "manager";

  beforeAll(async () => {
    before = await teamRole();
    await holds(true);
    await inTeam("maker", "member");
    await inTeam("team", "member");
  });
  afterAll(async () => {
    await holds(false);
    await inTeam("team", before);
    await client.query("DELETE FROM member_team_members WHERE user_id = $1", [
      people.maker.userId,
    ]);
  });

  /** What each way of stopping it answers, and whether it stopped. */
  async function stops(who: Who) {
    const { pauser, home } = wired();
    const told: unknown[] = [];
    const words = await routine();
    told.push(await said(people[who], { action: "stop", id: words }));
    const pressed = await routine();
    told.push(await pauser.pause(press(people[who], pressed)));
    const onTab = await routine();
    told.push(
      await home.move(confirmed(who), at(people[who]), {
        act: "routine_pause",
        id: onTab,
      }),
    );
    const states = [];
    for (const id of [words, pressed, onTab]) {
      states.push(await stateOf("routines", id));
    }
    return { told, states };
  }
  const STOPPED = {
    told: [{ outcome: "stopped" }, "paused", "moved"],
    states: ["paused", "paused", "paused"],
  };

  test("is not another member's to stop, in words, by the button or on the Home tab, and each says it waits for a managing team", async () => {
    expect(await stops("team")).toEqual({
      told: [
        { outcome: "refused", reason: "agent_unassigned" },
        "unassigned",
        "unassigned",
      ],
      states: ["on", "on", "on"],
    });
    // What is said of a routine is not said of another's look back.
    const id = await lookBack();
    expect(
      await wired().home.move(confirmed("team"), at(people.team), {
        act: "follow_up_stop",
        id,
      }),
    ).toBe("refused");
    expect(await stateOf("conversation_follow_ups", id)).toBe("pending");
  }, 30_000);

  test("is its maker's, an owner's and that team's manager's to stop", async () => {
    expect(await stops("maker")).toEqual(STOPPED);
    expect(await stops("admin")).toEqual(STOPPED);
    await inTeam("team", "manager");
    try {
      expect(await stops("team")).toEqual(STOPPED);
    } finally {
      await inTeam("team", "member");
    }
  }, 30_000);

  test("is not its maker's to turn back on until the agent has a managing team they are on", async () => {
    const { pauser, home } = wired();
    const id = await routine("paused");
    expect(await pauser.resume(press(people.maker, id))).toBe("unassigned");
    expect(
      await home.move(confirmed("maker"), at(people.maker), {
        act: "routine_resume",
        id,
      }),
    ).toBe("unassigned");
    expect(await stateOf("routines", id)).toBe("paused");
    await holds(false);
    try {
      expect(await pauser.resume(press(people.maker, id))).toBe("resumed");
      expect(await stops("team")).toEqual(STOPPED);
    } finally {
      await holds(true);
    }
  }, 30_000);
});

describe("a button pressed away from the routine's channel", () => {
  test("works for a person confirmed as they press, and reaches nothing for anyone else", async () => {
    const { pauser } = wired();
    const id = await routine();
    for (const who of ["unlinked", "guest"] as const) {
      expect(await pauser.pause(press(people[who], id, "D0ELSE"))).toBe(
        "unavailable",
      );
      expect(await pauser.resume(press(people[who], id, "D0ELSE"))).toBe(
        "unavailable",
      );
    }
    expect(await pauser.pause(press(people.other, id, "D0ELSE"))).toBe(
      "refused",
    );
    expect(await pauser.pause(press(people.maker, id, "D0ELSE"))).toBe(
      "paused",
    );
    expect(await pauser.resume(press(people.other, id, "D0ELSE"))).toBe(
      "refused",
    );
    // The team's member stops it, and only its managers turn it on again.
    expect(await pauser.resume(press(people.team, id, "D0ELSE"))).toBe(
      "refused",
    );
    expect(await pauser.resume(press(people.admin, id, "D0ELSE"))).toBe(
      "resumed",
    );
  }, 30_000);
});

describe("turning a routine back on in words", () => {
  test("turns nothing on: the line has the button, judged for whoever presses it", async () => {
    const { pauser } = wired();
    await lines();
    const id = await routine("paused");
    expect(await said(people.other, { action: "resume", id })).toEqual({
      outcome: "asked",
    });
    expect(await stateOf("routines", id)).toBe("paused");
    expect(await lines()).toMatchObject([{ body: { resume_routine_id: id } }]);
    expect(await pauser.resume(press(people.other, id))).toBe("refused");
    expect(await pauser.resume(press(people.team, id))).toBe("refused");
    expect(await pauser.resume(press(people.admin, id))).toBe("resumed");
  }, 30_000);
});

describe("the line of a paused routine, once it is back on", () => {
  const edits: { ts: string; text: string; blocks: unknown[] }[] = [];
  let fails = false;
  const resumed = slackRoutineResumedLines({
    get db() {
      return db;
    },
    secrets,
    botApi: {
      updateMessage: async (_token, input) => {
        if (fails) throw new Error("slack is down");
        edits.push(input as (typeof edits)[number]);
      },
    },
    logger,
    now: () => new Date("2026-12-27T01:00:00Z"),
  });
  /** A routine stopped in words, its line posted. */
  async function stoppedLine(ts: string) {
    await lines();
    const id = await routine();
    await said(people.maker, { action: "stop", id });
    await client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE body->>'resume_routine_id' = $1",
      [id, ts],
    );
    return id;
  }
  /** Edits made since the last look, once nothing more is under way. */
  const edited = async () => {
    await Bun.sleep(50);
    return edits.splice(0);
  };

  test.each(["thread", "home", "console"] as const)(
    "says so in place of its button, turned on from the %s",
    async (from) => {
      const id = await stoppedLine("1792700001.000100");
      const { pauser, home, routines } = wired(resumed);
      if (from === "thread") {
        expect(await pauser.resume(press(people.admin, id))).toBe("resumed");
      } else {
        const person = {
          kind: "confirmed",
          userId: people.admin.userId,
          role: "owner",
        } as const;
        if (from === "home") {
          expect(
            await home.move(person, at(people.admin), {
              act: "routine_resume",
              id,
            }),
          ).toBe("moved");
        } else {
          await routines.move(
            consoleCallerOf(person, stage.workspaceId),
            stage.agentId,
            { act: "routine_resume", id },
          );
        }
      }
      const [edit, ...more] = await edited();
      expect(more).toEqual([]);
      expect(edit?.ts).toBe("1792700001.000100");
      const drawn = JSON.stringify(edit?.blocks);
      expect(drawn).toContain("Weekly report");
      // Who stopped it stays; who turned it on is not named.
      expect(drawn).toContain(`<@${people.maker.slackUserId}>`);
      expect(drawn).not.toContain(people.admin.slackUserId);
      expect(drawn).toContain(
        `<!date^${Date.UTC(2026, 11, 27, 1) / 1000}^{time}|01:00 UTC>`,
      );
      expect(drawn).not.toContain('"actions"');
      // A press that comes after finds nothing left to edit.
      expect(await pauser.resume(press(people.admin, id))).toBe("already_on");
      expect(await edited()).toEqual([]);
    },
    30_000,
  );

  test("a routine that is not on keeps the button", async () => {
    const id = await stoppedLine("1792700001.000200");
    await resumed(id);
    expect(await edited()).toEqual([]);
  }, 30_000);

  test("one Slack did not take the edit of is on all the same, and a press of its button edits it", async () => {
    const id = await stoppedLine("1792700001.000300");
    const { pauser } = wired(resumed);
    fails = true;
    expect(await pauser.resume(press(people.admin, id))).toBe("resumed");
    expect(await edited()).toEqual([]);
    fails = false;
    expect(await pauser.resume(press(people.admin, id))).toBe("already_on");
    expect(await edited()).toHaveLength(1);
  }, 30_000);
});

describe("a look back", () => {
  test("ends at once for whoever asked for it, and the line says what it was and when", async () => {
    await lines();
    const id = await lookBack();
    expect(await said(people.maker, { action: "stop", id })).toEqual({
      outcome: "stopped",
    });
    expect(await stateOf("conversation_follow_ups", id)).toBe("cancelled");
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    const text = String(line?.body.text);
    expect(text).toContain("See how the release went");
    expect(text).toContain(String(Date.UTC(2027, 0, 5, 10) / 1000));
    expect(text).toContain(`<@${people.maker.slackUserId}>`);
    expect(line?.body).not.toHaveProperty("stop_follow_up_id");
  }, 30_000);

  test.each(["team", "admin"] as const)(
    "another person's gets a button from %s, and their press ends it with one line",
    async (who) => {
      const { pauser } = wired();
      await lines();
      const id = await lookBack();
      expect(await said(people[who], { action: "stop", id })).toEqual({
        outcome: "asked",
      });
      expect(await stateOf("conversation_follow_ups", id)).toBe("pending");
      const asked = await lines();
      expect(asked).toMatchObject([{ body: { stop_follow_up_id: id } }]);
      // It asks: an emergency stop ends it as any line of a turn.
      expect(asked[0]?.body).not.toHaveProperty("under_stop");

      for (const [other, answer] of [
        ["other", "refused"],
        ["guest", "refused"],
        ["unlinked", "unlinked"],
      ] as const) {
        expect(await pauser.stopLookBack(press(people[other], id))).toBe(
          answer,
        );
      }
      expect(await stateOf("conversation_follow_ups", id)).toBe("pending");
      expect(await lines()).toEqual([]);

      expect(await pauser.stopLookBack(press(people[who], id))).toBe("stopped");
      expect(await stateOf("conversation_follow_ups", id)).toBe("cancelled");
      expect(await lines()).toHaveLength(1);
      await pauser.stopLookBack(press(people[who], id));
      expect(await lines()).toEqual([]);
    },
    30_000,
  );

  test("another person's is refused to one who may not stop it, with no line", async () => {
    await lines();
    const id = await lookBack();
    for (const [who, reason] of [
      ["other", "no_right"],
      ["guest", "no_right"],
      ["unlinked", "account_not_linked"],
    ] as const) {
      expect(await said(people[who], { action: "stop", id })).toEqual({
        outcome: "refused",
        reason,
      });
    }
    expect(await stateOf("conversation_follow_ups", id)).toBe("pending");
    expect(await lines()).toEqual([]);
  }, 30_000);

  test("is stopped by its asker in words no more than by the button once the agent is not theirs to use, and they are told why", async () => {
    await lines();
    const id = await lookBack();
    const scope = (to: "private" | "workspace") =>
      client.query(
        `INSERT INTO agent_usage (workspace_id, agent_id, scope)
         VALUES ($1, $2, $3)
         ON CONFLICT (agent_id) DO UPDATE SET scope = excluded.scope`,
        [stage.workspaceId, stage.agentId, to],
      );
    await scope("private");
    try {
      expect(await said(people.maker, { action: "stop", id })).toEqual({
        outcome: "refused",
        reason: "out_of_sight",
      });
      expect(await wired().pauser.stopLookBack(press(people.maker, id))).toBe(
        "refused",
      );
      expect(await stateOf("conversation_follow_ups", id)).toBe("pending");
      expect(await lines()).toEqual([]);
    } finally {
      await scope("workspace");
    }
    expect(await said(people.maker, { action: "stop", id })).toEqual({
      outcome: "stopped",
    });
  }, 30_000);

  test("in a private channel is told in a direct message to who is in it; not to who left; and while Slack does not say, that some may be missing, and one is not stopped", async () => {
    const kind = (to: "private_channel" | "public_channel") =>
      client.query(
        "UPDATE surface_bindings SET surface_kind = $2 WHERE agent_id = $1",
        [stage.agentId, to],
      );
    const present = (members: Person[]) =>
      schema.createPostgresChannelMemberStore(db).remember(
        stage.installationId,
        CHANNEL,
        members.map(({ slackUserId }) => slackUserId),
        new Date(),
      );
    const told = async () => {
      const answer = await said(people.maker, { action: "list" }, "on", true);
      return answer.outcome === "listed" ? JSON.parse(answer.text) : answer;
    };
    const stop = () => said(people.maker, { action: "stop", id }, "on", true);
    const id = await lookBack("In private");
    await kind("private_channel");
    try {
      const unread = await told();
      expect(unread.may_be_missing).toBe(true);
      expect(JSON.stringify(unread)).not.toContain(id);
      // In the channel itself it is told, and who asked learns that Slack did
      // not say, not that it is out of their sight.
      expect(await said(people.maker, { action: "stop", id })).toEqual({
        outcome: "refused",
        reason: "unavailable",
      });
      expect(await stateOf("conversation_follow_ups", id)).toBe("pending");

      await present([people.admin]);
      const out = await told();
      expect(out).not.toHaveProperty("may_be_missing");
      expect(JSON.stringify(out)).not.toContain(id);
      expect(await stop()).toEqual({ outcome: "refused", reason: "not_found" });

      await client.query("DELETE FROM slack_channel_member_cache");
      await present([people.maker]);
      const within = await told();
      expect(within).not.toHaveProperty("may_be_missing");
      expect(JSON.stringify(within)).toContain(id);
      expect(await stop()).toEqual({ outcome: "stopped" });
    } finally {
      await kind("public_channel");
      await client.query("DELETE FROM slack_channel_member_cache");
    }
  }, 30_000);

  test("asked for by a Slack account linked to nobody is stopped in words by that account", async () => {
    const id = await lookBack();
    await client.query(
      "UPDATE conversation_follow_ups SET asked_by_kind = 'slack_user', asked_by_id = $2 WHERE id = $1",
      [id, people.unlinked.slackUserId],
    );
    expect(await said(people.unlinked, { action: "stop", id })).toEqual({
      outcome: "stopped",
    });
    expect(await stateOf("conversation_follow_ups", id)).toBe("cancelled");
  }, 30_000);

  test("tells no other turn or thread the note of a turn that read another channel", async () => {
    const { pauser } = wired();
    const note = "What the other channel said";
    const read = async (channelId: string) => {
      await client.query(
        "DELETE FROM conversation_turn_channel_reads WHERE turn_id = $1",
        [stage.turnId],
      );
      await client.query(
        `INSERT INTO conversation_turn_channel_reads
           (turn_id, team_id, channel_id, channel_name, method, posts)
         VALUES ($1, $2, $3, 'read', 'history', 1)`,
        [stage.turnId, TEAM, channelId],
      );
    };
    await lines();
    try {
      const pressed = await lookBack(note);
      const asked = await lookBack(note);
      const listed = async () =>
        JSON.stringify(await said(people.maker, { action: "list" }));
      await read(CHANNEL);
      expect(await listed()).toContain(note);

      await read("C0ELSE");
      expect(await listed()).toContain(asked);
      expect(await listed()).not.toContain(note);
      expect(await said(people.maker, { action: "stop", id: asked })).toEqual({
        outcome: "stopped",
      });
      expect(await pauser.stopLookBack(press(people.admin, pressed))).toBe(
        "stopped",
      );
      const texts = (await lines()).map(({ body }) => String(body.text));
      expect(texts).toHaveLength(2);
      expect(texts.join()).not.toContain(note);
    } finally {
      await client.query(
        "DELETE FROM conversation_turn_channel_reads WHERE turn_id = $1",
        [stage.turnId],
      );
    }
  }, 30_000);

  test("is neither told nor stopped in words until it wakes its agent", async () => {
    const id = await lookBack("Not told yet");
    const listed = await said(people.maker, { action: "list" }, "record");
    expect(JSON.stringify(listed)).not.toContain("Not told yet");
    expect(
      JSON.stringify(await said(people.maker, { action: "list" })),
    ).toContain("Not told yet");
    expect(await said(people.maker, { action: "stop", id }, "record")).toEqual({
      outcome: "refused",
      reason: "not_found",
    });
  }, 30_000);
});

test("a routine is told by its name and maker, not by what it is told to do", async () => {
  await routine("on", "Named routine");
  const listed = JSON.stringify(await said(people.other, { action: "list" }));
  expect(listed).toContain("Named routine");
  expect(listed).not.toContain("what it is told");
}, 30_000);
