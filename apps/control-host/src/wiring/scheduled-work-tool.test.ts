import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { apiName } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { settledNotices } from "@werft-ai/db/testing/settle-notices";
import { setWaitBudget } from "@werft-ai/db/testing/waits";
import { StructuredLogger } from "@werft-ai/observability";
import {
  type ConversationToolTurn,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ProposalPressStage,
  proposalPressStage,
} from "../testing/proposal-press.ts";
import { wireAuthorization } from "./authorization.ts";
import { consoleCallerOf } from "./chat-slack.ts";
import { wireConsoleRoutines, wireRoutineCards } from "./console-routines.ts";
import { channelNamedIn, consoleScheduledWork } from "./scheduled-work.ts";
import { wireScheduledWorkTool } from "./scheduled-work-tool.ts";
import { slackHome } from "./slack-home.ts";
import { slackRoutineCardPresser } from "./slack-routine-card.ts";
import { slackRoutinePauser } from "./slack-routine-pause.ts";
import { slackStartChannels } from "./slack-start-channels.ts";

/**
 * Who stops an agent's work at set times: said in words, pressed in a thread
 * and pressed on the Home tab, over a real store and the policy both roles
 * assemble. Only Slack is a stand-in.
 */

const CHANNEL = "C0PRESS";
const DM_CHANNEL = "D0PRESS";
const TEAM = "T0PRESS";
const THREAD_TS = "1792700000.000500";
const logger = new StructuredLogger({ sinks: [] });
let client: PGlite;
let db: Database;
let stage: ProposalPressStage;
type Person = Awaited<ReturnType<ProposalPressStage["member"]>>;
type Who =
  | "maker"
  | "manager"
  | "team"
  | "admin"
  | "other"
  | "unlinked"
  | "guest";
let people: Record<Who, Person>;

/** Slack's own answer on who a person is, to whichever call asks. */
const slackUser = (id: string) => ({
  id,
  team_id: TEAM,
  is_restricted: id === people.guest.slackUserId,
});
const secrets = () => ({ get: async () => randomUUID() }) as never;

/** `guests`: who Slack says is in every channel. */
function wired(guests: "absent" | "present" | "unknown" = "absent") {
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
    sharing: { sharingOf: async () => "internal" as const },
    guestsIn: async () => guests,
    consoleOrigin: "https://console.example",
    followUps: "on" as const,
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
  const routineCards = wireRoutineCards(
    db,
    wireConsoleRoutines({
      ...slack,
      threads: { find: async () => "found" },
      channelSharing: { sharingOf: async () => "internal" },
      channelGuests: { guestsIn: async () => "absent" } as never,
      slackBindings: {} as never,
      appStore: {
        findForAgent: async () => ({ id: stage.slackAppId }) as never,
      },
      catalog: {} as never,
    }),
  );
  return {
    cardPresser: slackRoutineCardPresser({
      ...slack,
      routineCards,
      botTokenOf: async () => randomUUID(),
    }),
    home: slackHome({
      ...deps,
      // No session is stopped here.
      sessions: {} as never,
      githubOAuth: { client: async () => null },
    }),
    pauser: slackRoutinePauser(slack),
    /** The channel a person names, as Slack says of it; null: it does not answer. */
    named: (person: Person | null, isPrivate: boolean | null, name = "press") =>
      channelNamedIn({
        ...deps,
        startChannels: slackStartChannels({
          api: {
            channelNamed: async () => {
              if (isPrivate === null) throw new Error("no answer");
              return { name: "press", isPrivate };
            },
          } as never,
          appStore: {
            findForAgent: async () => ({ id: stage.slackAppId }),
          } as never,
          secrets,
          members: channelMembers,
          logger,
        }),
        channelIdOf: async (_agent, asked) =>
          asked === "press" ? CHANNEL : asked === "left" ? "C0LEFT" : null,
      })(stage, person?.userId ?? null, name),
    routines: consoleScheduledWork(deps),
    toolFor: (turn: ConversationToolTurn, followUps: "on" | "record") =>
      wireScheduledWorkTool({
        ...slack,
        followUps,
        routineCards,
        store: {
          admit: async () => ({ outcome: "admitted", turn }),
          askersOf: schema.createPostgresConversationReadToolStore(db).askersOf,
          keepUpdatesTold: async () => true,
          markInternalRead: async () => true,
          markNotesRead: async () => {},
        },
        door: {} as never,
        sharingOf: async () => "internal",
        timeZoneOf: async () => null,
        appStore: {
          findForAgent: async () =>
            ({ id: stage.slackAppId, appId: stage.appId }) as never,
        },
        channelIdOf: async () => CHANNEL,
      }),
  };
}

type Place = "channel" | "dm" | "web";

/** The turn of what the person wrote to the agent there. */
async function turnOf(
  person: Person,
  place: Place = "channel",
): Promise<ConversationToolTurn> {
  await client.query(
    "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
    [
      stage.turnId,
      place === "web"
        ? null
        : JSON.stringify({ slackUserId: person.slackUserId }),
    ],
  );
  const linked = person !== people.unlinked && person !== people.guest;
  const dm = place !== "channel";
  return {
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
      ? {
          kind: "dm",
          personUserId: person.userId,
          ...(place === "dm" && {
            channel: { teamId: TEAM, channelId: DM_CHANNEL },
          }),
        }
      : {
          kind: "channel",
          teamId: TEAM,
          channelId: CHANNEL,
          private: false,
        },
    // A DM's own talk is in no thread.
    thread: dm ? null : { teamId: TEAM, channelId: CHANNEL, ts: THREAD_TS },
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
  const turn = await turnOf(person, dm ? "dm" : "channel");
  return wired()
    .toolFor(turn, followUps)
    .call({
      runtimeId: randomUUID() as never,
      turnId: stage.turnId,
      leaseId: randomUUID() as never,
      args,
    });
}

/** The same as a turn that carries the tool whole asks it. */
async function used(
  person: Person,
  args: Record<string, unknown>,
  place?: Place,
) {
  const turn = await turnOf(person, place);
  const { content, isError } = await wired()
    .toolFor(turn, "on")
    .tool.call(args, { turn });
  const answer = JSON.parse(content[0]?.text ?? "null");
  return isError ? { refused: (answer.error ?? answer).code } : answer.state;
}

const cardsOf = async (routineId: string) =>
  (
    await client.query<{ act: string; pressed: boolean }>(
      "SELECT act, decided_at IS NOT NULL AS pressed FROM routine_cards WHERE routine_id = $1",
      [routineId],
    )
  ).rows;

const at = (person: Person) => ({
  workspaceId: stage.workspaceId,
  agentId: stage.agentId,
  slackAppId: stage.slackAppId,
  appId: stage.appId,
  teamId: TEAM,
  slackUserId: person.slackUserId,
  channelId: CHANNEL,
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
       '2099-01-05T10:00:00Z', $8, 'pending')`,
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
  db = drizzle(client, { schema: tables }) as unknown as Database;
  stage = await proposalPressStage(db);
  people = {
    maker: await stage.member(),
    manager: await stage.member(),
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
  // `other` is not on the agent's managing team.
  await client.query(
    "DELETE FROM member_team_members WHERE user_id NOT IN ($1, $2)",
    [people.team.userId, people.manager.userId],
  );
  await client.query(
    "UPDATE member_team_members SET role = 'manager' WHERE user_id = $1",
    [people.manager.userId],
  );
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
  await setWaitBudget(db, stage as never, 50);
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

describe("a button pressed away from the routine's channel", () => {
  test("works for a person confirmed as they press, and reaches nothing for anyone else", async () => {
    const { pauser } = wired();
    const id = await routine();
    for (const [who, answer] of [
      ["unlinked", "unlinked"],
      ["guest", "refused"],
    ] as const) {
      for (const act of ["pause", "resume"] as const) {
        expect(await pauser[act](press(people[who], id, "D0ELSE"))).toBe(
          answer,
        );
        // Of a routine there is none of, nothing about its presser is said.
        expect(
          await pauser[act](press(people[who], randomUUID(), "D0ELSE")),
        ).toBe("over");
      }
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

describe("[보안] what each person may ask of a routine in words", () => {
  const REFUSED = { refused: "schedule_not_theirs" };
  const UNLINKED = { refused: "account_not_linked" };
  const edits = { changes: { name: "Morning notes" } };
  // One list holds what fits: the rest of the file reads its own.
  afterAll(async () => {
    await client.exec(
      `SET session_replication_role = replica; DELETE FROM routine_cards;
       DELETE FROM routines; SET session_replication_role = DEFAULT`,
    );
  });

  test.each([
    ["admin", "card_shown", "started"],
    ["manager", "card_shown", "started"],
    ["team", REFUSED, REFUSED],
    ["other", REFUSED, REFUSED],
    ["unlinked", UNLINKED, UNLINKED],
    ["guest", REFUSED, REFUSED],
  ] as const)(
    "%s: a change and turning back on, %p; one run now, %p",
    async (who, card, run) => {
      const person = people[who];
      const [on, paused] = [await routine(), await routine("paused")];
      expect(
        await used(person, { action: "change", id: on, ...edits }),
      ).toEqual(card);
      expect(await used(person, { action: "resume", id: paused })).toEqual(
        card,
      );
      expect(await stateOf("routines", paused)).toBe("paused");
      const up = card === "card_shown";
      expect(await cardsOf(on)).toEqual(
        up ? [{ act: "change", pressed: false }] : [],
      );
      expect(await cardsOf(paused)).toEqual(
        up ? [{ act: "resume", pressed: false }] : [],
      );
      const ran = await routine();
      expect(await used(person, { action: "run_now", id: ran })).toEqual(run);
      const { rows } = await client.query(
        "SELECT 1 FROM routine_runs WHERE routine_id = $1",
        [ran],
      );
      expect(rows).toHaveLength(run === "started" ? 1 : 0);
    },
    30_000,
  );

  test("a card is pressed as whoever presses it, not as who asked for it: nobody else's press changes the routine, and it stays up", async () => {
    const id = await routine();
    await used(people.admin, { action: "change", id, ...edits });
    const { rows } = await client.query<{ id: string; version: number }>(
      "SELECT id, version FROM routine_cards WHERE routine_id = $1",
      [id],
    );
    const [card] = rows;
    if (card === undefined) throw new Error("no card");
    const pressAs = (who: Who, agentId = stage.agentId) =>
      wired().cardPresser.press({
        ...at(people[who]),
        agentId,
        cardId: card.id,
        version: card.version,
      });
    // Another agent's app never put it up.
    expect(await pressAs("manager", randomUUID())).toBe("gone");
    for (const [who, outcome] of [
      ["team", "no_right"],
      ["other", "no_right"],
      ["guest", "no_right"],
      ["unlinked", "unlinked"],
    ] as const) {
      expect([who, await pressAs(who)]).toEqual([who, outcome]);
    }
    expect(await cardsOf(id)).toEqual([{ act: "change", pressed: false }]);
    expect(await pressAs("manager")).toBe("done");
    expect(await pressAs("admin")).toBe("over");
    const saved = await client.query(
      "SELECT name, instructions_by_user_id FROM routines WHERE id = $1",
      [id],
    );
    expect(saved.rows).toEqual([
      { name: "Morning notes", instructions_by_user_id: people.manager.userId },
    ]);
  }, 30_000);

  test.each([
    [{ reason_code: "place_unreachable" }, { notOpened: "place_unreachable" }],
    [
      { reason_code: "unchanged", update_under_way: "session" },
      { notOpened: "update_session" },
    ],
    [
      { reason_code: apiName("no_agent_admin") },
      { notOpened: "no_agent_admin" },
    ],
    [{ reason_code: "source_unreadable" }, { notOpened: "packages_unread" }],
    // Nobody has heard that this channel is the workspace's own.
    [
      { reason_code: "budget_zero" },
      { notOpened: "budget_zero", budget: { message: "agentUnavailable" } },
    ],
    [{ reason_code: "something_new" }, "unavailable"],
    [undefined, "unavailable"],
  ])("no run opening for %p, its presser reads %p", async (details, told) => {
    const id = await routine();
    await used(people.admin, { action: "change", id, ...edits });
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM routine_cards WHERE routine_id = $1",
      [id],
    );
    const presser = slackRoutineCardPresser({
      db,
      routineCards: {
        press: async () => {
          throw new SessionServiceError(
            "AGENT_NOT_RUNNABLE",
            "no run opens",
            undefined,
            details,
          );
        },
      },
      botApi: {
        userInfo: async (_token: string, who: string) => slackUser(who),
      },
      links: schema.createPostgresLinkedAccountStore(db),
      bindings: schema.createPostgresSurfaceBindingStore(db),
      consoleOrigin: null,
      botTokenOf: async () => randomUUID(),
      logger,
    });
    expect(
      await presser.press({
        ...at(people.manager),
        cardId: String(rows[0]?.id),
        version: 1,
      }),
    ).toEqual(told as never);
  });

  test("on the web, where they are signed in, a person is who they are, in their own talk alone", async () => {
    const id = await routine();
    expect(
      await used(people.admin, { action: "change", id, ...edits }, "web"),
    ).toBe("card_shown");
    expect(await used(people.other, { action: "stop", id }, "web")).toEqual(
      REFUSED,
    );
    expect(await stateOf("routines", id)).toBe("on");
    const turn = await turnOf(people.admin, "web");
    const elsewhere = {
      ...turn,
      place: { kind: "dm" as const, personUserId: people.other.userId },
    };
    const answer = await wired()
      .toolFor(elsewhere, "on")
      .tool.call({ action: "list" }, { turn: elsewhere });
    expect(answer.isError).toBe(true);
  }, 30_000);
});

describe("[보안] a new routine asked for in a direct message", () => {
  const NEW = {
    action: "make",
    changes: {
      name: "Weekly check",
      instructions: "Say which pull requests wait.",
      schedule: { kind: "weekly", days: [1], time: "09:00" },
      time_zone: "Asia/Seoul",
    },
  };
  const madeOnes = async () =>
    (
      await client.query(
        `SELECT channel_id, thread_ts, state, created_by_user_id
         FROM routines WHERE name = 'Weekly check'`,
      )
    ).rows;
  const drafts = async () =>
    (
      await client.query<{ id: string; version: number }>(
        "SELECT id, version FROM routine_cards WHERE act = 'make'",
      )
    ).rows;

  test("makes nothing for the person alone, and for a channel only a draft, on once someone who may make it there presses", async () => {
    for (const place of ["dm", "web"] as const) {
      expect(await used(people.manager, NEW, place)).toBe("nothing_made");
    }
    const there = { ...NEW, channel: "press" };
    for (const [who, refused] of [
      ["other", "schedule_not_theirs"],
      ["unlinked", "account_not_linked"],
    ] as const) {
      expect(await used(people[who], there, "dm")).toEqual({ refused });
    }
    expect(await drafts()).toEqual([]);

    expect(await used(people.manager, there, "dm")).toBe("card_shown");
    const [draft, ...more] = await drafts();
    if (draft === undefined) throw new Error("no draft");
    expect(more).toEqual([]);
    const pressAs = (who: Who) =>
      wired().cardPresser.press({
        ...at(people[who]),
        cardId: draft.id,
        version: draft.version,
      });
    expect(await pressAs("other")).toBe("no_right_to_make");
    expect(await pressAs("guest")).toBe("no_right");
    expect(await madeOnes()).toEqual([]);
    expect(await pressAs("team")).toBe("done");
    expect(await madeOnes()).toEqual([
      {
        channel_id: CHANNEL,
        thread_ts: null,
        state: "on",
        created_by_user_id: people.team.userId,
      },
    ]);
  }, 30_000);

  test("names a channel the agent is in, and a private one only to who is in it", async () => {
    const there = { bindingId: expect.any(String), channelId: CHANNEL };
    const { named } = wired();
    expect(await named(people.maker, false)).toEqual(there);
    expect(await named(null, false)).toEqual(there);
    expect(await named(people.maker, false, "left")).toBeNull();
    expect(await named(people.maker, false, "nowhere")).toBeNull();

    // Slack does not say who is in it.
    expect(await named(people.maker, true)).toBeNull();
    try {
      await schema
        .createPostgresChannelMemberStore(db)
        .remember(
          stage.installationId,
          CHANNEL,
          [people.maker.slackUserId],
          new Date(),
        );
      expect(await named(people.maker, true)).toEqual(there);
      expect(await named(people.admin, true)).toBeNull();
      expect(await named(null, true)).toBeNull();

      // While Slack does not say what the channel is, who is in it may try
      // again; to anyone else it is as a name nobody uses.
      expect(await named(people.maker, null)).toBe("unavailable");
      for (const other of [people.admin, null]) {
        expect(await named(other, null)).toEqual(
          await named(other, null, "nowhere"),
        );
      }
    } finally {
      await client.query("DELETE FROM slack_channel_member_cache");
    }
    const bound = (membership: string | null, status = "ready") =>
      client.query(
        "UPDATE surface_bindings SET membership = $2, status = $3 WHERE agent_id = $1",
        [stage.agentId, membership, status],
      );
    try {
      await bound("joined");
      expect(await named(people.maker, false)).toEqual(there);
      await bound("awaiting_invite");
      expect(await named(people.maker, false)).toBeNull();
      await bound("joined", "failed");
      expect(await named(people.maker, false)).toBeNull();
    } finally {
      await bound(null);
    }
  }, 30_000);
});

describe("a routine no guest is to know of, turned back on from Slack", () => {
  test.each([
    ["present", true, "_unposted"],
    ["unknown", true, "_unposted"],
    ["absent", true, ""],
    ["present", false, ""],
  ] as const)(
    "with guests %s in its channel (told of an update: %s), tells its presser as the console does whether its runs are posted there",
    async (guests, told, suffix) => {
      const { pauser, home } = wired(guests);
      const paused = async () => {
        const id = await routine("paused");
        if (told) {
          await client.query(
            "UPDATE routines SET told_updates = '[]' WHERE id = $1",
            [id],
          );
        }
        return id;
      };
      expect(await pauser.resume(press(people.admin, await paused()))).toBe(
        `resumed${suffix}`,
      );
      const { userId } = people.admin;
      expect(
        await home.move(
          { kind: "confirmed", userId, role: "owner" },
          at(people.admin),
          { act: "routine_resume", id: await paused() },
        ),
      ).toBe(`moved${suffix}`);
    },
    30_000,
  );
});

describe("the line of a paused routine, once it is back on", () => {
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
  test.each(["thread", "home", "console"] as const)(
    "says so in place of its button, turned on from the %s",
    async (from) => {
      const id = await stoppedLine("1792700001.000100");
      expect(await settledNotices(db)).toEqual([]);
      const { pauser, home, routines } = wired();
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
      expect(await settledNotices(db)).toMatchObject([
        { tells: "schedule.routine_stopped", standing: "went_on" },
      ]);
      // A press that comes after finds nothing left to edit.
      expect(await pauser.resume(press(people.admin, id))).toBe("already_on");
      expect(await settledNotices(db)).toEqual([]);
    },
    30_000,
  );

  test("one whose edit Slack gave no answer to is on all the same, and is edited again", async () => {
    const id = await stoppedLine("1792700001.000300");
    const { pauser } = wired();
    expect(await pauser.resume(press(people.admin, id))).toBe("resumed");
    expect(await settledNotices(db, { lost: true })).toHaveLength(1);
    expect(await settledNotices(db)).toMatchObject([{ standing: "went_on" }]);
  }, 30_000);
});

describe("a look back", () => {
  test("ends at once for whoever asked for it, and the line says who turned off what, and when", async () => {
    await lines();
    const id = await lookBack();
    expect(await said(people.maker, { action: "stop", id })).toEqual({
      outcome: "stopped",
    });
    expect(await stateOf("conversation_follow_ups", id)).toBe("cancelled");
    const [line, ...more] = await lines();
    expect(more).toEqual([]);
    const text = String(line?.body.text);
    expect(text).toContain("turned off the reminder at <!date^");
    expect(text).toContain("See how the release went");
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

  test("turned off while its line cannot be written, it is off and its presser is told so", async () => {
    const id = await lookBack();
    await client.exec("ALTER TABLE slack_outbox RENAME TO slack_outbox_away");
    try {
      expect(await wired().pauser.stopLookBack(press(people.admin, id))).toBe(
        "stopped_untold",
      );
    } finally {
      await client.exec("ALTER TABLE slack_outbox_away RENAME TO slack_outbox");
    }
    expect(await stateOf("conversation_follow_ups", id)).toBe("cancelled");
    expect(await lines()).toEqual([]);
  }, 30_000);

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
      await lines();
      expect(await stop()).toEqual({ outcome: "stopped" });
      // Said in the DM's own talk, so Werft's line stands there too.
      expect(await lines()).toMatchObject([
        { thread_ts: "", body: { in_talk: true } },
      ]);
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
