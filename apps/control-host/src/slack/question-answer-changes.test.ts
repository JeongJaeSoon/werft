import { describe, expect, test } from "bun:test";
import {
  createPostgresConversationRoutes,
  createPostgresConversationTasks,
} from "@werft-ai/db";
import * as settings from "../testing/settings.ts";
import {
  BOT_USER,
  CHANNEL,
  MEMBER,
  slackAgentStage,
  TEAM,
} from "./test-support/agent-stage.ts";

// What changed in Slack between a reply that answers what the agent asked back
// and its turn: a post deleted, the thread muted, its work stopped. Over the
// Slack role's own handler and the real stores.

const { client, db, secretKey, agentInSlack } = slackAgentStage(settings);
type Agent = Awaited<ReturnType<typeof agentInSlack>>;

const REQUEST = "every morning at 10";
const QUESTION = "I can also tidy the old ones. Which repository?";
const at = (second: number) => `${second}.000100`;
const root = (second: number) => ({
  type: "app_mention",
  channel: CHANNEL,
  user: MEMBER,
  ts: at(second),
  text: `<@${BOT_USER}> ${REQUEST}`,
});
const mention = (second: number, over: Record<string, unknown> = {}) => ({
  ...root(second),
  ts: at(second + 5),
  thread_ts: at(second),
  text: `<@${BOT_USER}> acme/web`,
  ...over,
});
const answer = (second: number, text = "acme/web") =>
  mention(second, {
    text: `<@${BOT_USER}> ${text}`,
    answered: {
      posts: [
        { ts: at(second), own: false, text: REQUEST },
        { ts: at(second + 1), own: true, text: "Where?" },
        { ts: at(second + 2), own: false, text: "in the web one" },
        { ts: at(second + 3), own: true, text: QUESTION },
      ],
    },
  });

const markDeleted = (a: Agent, ts: string, reason = "slack_deleted") =>
  client().query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, reason)
     SELECT workspace_id, $2, $3, $4, now(), $5 FROM agents WHERE id = $1`,
    [a.agentId, TEAM, CHANNEL, ts, reason],
  );
/**
 * Marks the post after the handler first read the marks: with the decision it
 * records in between.
 */
const markLate = (ts: string) =>
  client().exec(`
    CREATE FUNCTION mark_late() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, reason)
      VALUES (NEW.workspace_id, '${TEAM}', '${CHANNEL}', '${ts}', now(), 'slack_deleted')
      ON CONFLICT DO NOTHING;
      RETURN NEW;
    END $$;
    CREATE TRIGGER mark_late AFTER INSERT ON authz_decisions
      FOR EACH ROW EXECUTE FUNCTION mark_late();`);
/** The pass after the wait a put-off post is given. */
async function looksAgain(a: Agent) {
  await client().query(
    "UPDATE slack_inbound_events SET next_attempt_at = now() WHERE status = 'received'",
  );
  return a.pass();
}
/** What the turn of the post at `ts` was given, and what its task is told. */
async function given(ts: string) {
  const { rows } = await client().query<{ id: string; ts: string }>(
    `SELECT t.id FROM conversation_turns t JOIN conversation_engagements e
       ON e.conversation_turn_id = t.id AND e.kind = 'mention' WHERE e.ts = $1`,
    [ts],
  );
  const id = rows[0]?.id as never;
  if (id === undefined) return null;
  await client().query(
    "UPDATE conversation_turn_queue SET input_kept_until = now() + interval '1 hour' WHERE turn_id = $1",
    [id],
  );
  return {
    asked: await createPostgresConversationTasks(db(), secretKey).request(id),
    handed: await createPostgresConversationRoutes(db(), secretKey).requestText(
      id,
    ),
  };
}
const waiting = async () =>
  (
    await client().query(
      "SELECT payload -> 'event' ->> 'ts' AS ts FROM slack_inbound_events WHERE status <> 'processed'",
    )
  ).rows;

describe("the words of an answer's turn", () => {
  test("a task is given its writer's posts, oldest first, and the agent's questions apart; work it is handed to, theirs alone", async () => {
    const a = await agentInSlack();
    await a.takes(answer(200));
    const text = `${REQUEST}\n\nin the web one\n\nacme/web`;
    expect(await given(at(205))).toEqual({
      asked: { text, askedBack: `Where?\n\n${QUESTION}` },
      handed: text,
    });
  });

  test("a mention's are all its writer's", async () => {
    const a = await agentInSlack();
    await a.takes(
      mention(200, { text: `<@${BOT_USER}> You asked back:\n> x` }),
    );
    const text = "You asked back:\n> x";
    expect(await given(at(205))).toEqual({ asked: { text }, handed: text });
  });
});

describe("a post an answer goes on, deleted before its turn", () => {
  const LEFT: [string, string, string][] = [
    [at(200), "in the web one\n\nacme/web", `Where?\n\n${QUESTION}`],
    [at(201), `${REQUEST}\n\nin the web one\n\nacme/web`, QUESTION],
    [at(202), `${REQUEST}\n\nacme/web`, `Where?\n\n${QUESTION}`],
    [at(203), `${REQUEST}\n\nin the web one\n\nacme/web`, "Where?"],
  ];
  test.each(
    LEFT.flatMap(([ts, text, askedBack]) =>
      ["slack_deleted", "admin_deleted"].map(
        (reason) => [ts, reason, text, askedBack] as const,
      ),
    ),
  )(
    "%s %s: the turn goes on without it",
    async (ts, reason, text, askedBack) => {
      const a = await agentInSlack();
      await markDeleted(a, ts, reason);
      await a.takes(answer(200));
      expect((await given(at(205)))?.asked).toEqual({
        text,
        askedBack,
      });
      expect(await waiting()).toEqual([]);
    },
  );

  test("all of them: the answer alone is the turn's", async () => {
    const a = await agentInSlack();
    for (const second of [200, 201, 202, 203]) await markDeleted(a, at(second));
    await a.takes(answer(200));
    expect((await given(at(205)))?.asked).toEqual({ text: "acme/web" });
  });

  test.each([200, 201])(
    "the post at %d as the turn is written: left out at the next look, and the thread's next mention is taken",
    async (second) => {
      const a = await agentInSlack();
      await a.comes(answer(200));
      await markLate(at(second));
      expect(await a.pass()).toMatchObject({ claimed: 1, processed: 0 });
      expect(await given(at(205))).toBeNull();
      expect(await looksAgain(a)).toMatchObject({ claimed: 1, processed: 1 });
      expect(JSON.stringify(await given(at(205)))).not.toContain(
        second === 200 ? REQUEST : "Where?",
      );
      await a.takes(mention(200, { ts: at(260) }));
      expect(await given(at(260))).not.toBeNull();
      expect(await waiting()).toEqual([]);
    },
  );

  test("an emoji on it asks nothing any more, and the thread's next mention is taken", async () => {
    const a = await agentInSlack();
    await markDeleted(a, at(200));
    await a.takes(
      mention(200, {
        reacted: {
          ask: "take",
          ts: at(200),
          threaded: true,
          user: MEMBER,
          text: REQUEST,
        },
      }),
      mention(200, { ts: at(260) }),
    );
    expect(await given(at(205))).toBeNull();
    expect(await given(at(260))).not.toBeNull();
  });
});

describe("an answer with no mention", () => {
  const conversationMuted = async () =>
    (
      await client().query(
        "SELECT muted_at IS NOT NULL AS muted FROM conversation_topics",
      )
    ).rows;
  const linkMuted = async () =>
    (await client().query("SELECT muted FROM session_links")).rows;
  const lastMessage = async () =>
    (
      await client().query<{ message: string }>(
        "SELECT message FROM turns ORDER BY sequence DESC LIMIT 1",
      )
    ).rows[0]?.message;
  /** Work opened in the thread at `second`, as before the rollout. */
  const withWork = async (a: Agent, second: number) => {
    const rollout = (value: string) =>
      client().query("UPDATE agents SET conversation_rollout = $1", [value]);
    await rollout("off");
    await a.takes(root(second));
    await rollout("on");
  };

  test("in a conversation muted since makes no turn, says nothing and leaves it muted, where a mention unmutes it", async () => {
    const a = await agentInSlack();
    await a.takes(root(200));
    await client().query("UPDATE conversation_topics SET muted_at = now()");
    await a.takes(answer(200));
    expect(await conversationMuted()).toEqual([{ muted: true }]);
    expect(await given(at(205))).toBeNull();
    expect(await a.sent()).toEqual([]);
    await a.takes(mention(200, { ts: at(260) }));
    expect(await conversationMuted()).toEqual([{ muted: false }]);
  });

  test("in the thread of muted work makes no turn, says nothing and leaves it muted", async () => {
    const a = await agentInSlack();
    await withWork(a, 200);
    await client().query("UPDATE session_links SET muted = true");
    const [before, told] = [await a.turns(), await a.sent()];
    await a.takes(answer(200));
    expect(await linkMuted()).toEqual([{ muted: true }]);
    const { rows } = await client().query(
      "SELECT count(*)::int AS n FROM turns",
    );
    expect(rows).toEqual([{ n: 1 }]);
    expect(await a.turns()).toBe(before);
    expect(await a.sent()).toEqual(told);
  });

  test("goes to work its thread was bound to since, in its writer's words alone", async () => {
    const a = await agentInSlack();
    await withWork(a, 200);
    await a.takes(answer(200));
    expect(await lastMessage()).toBe(
      `${REQUEST}\n\nin the web one\n\nacme/web`,
    );
  });

  test("goes to that work without a post deleted as its turn is written", async () => {
    const a = await agentInSlack();
    await withWork(a, 200);
    await a.comes(answer(200));
    await markLate(at(202));
    expect(await a.pass()).toMatchObject({ claimed: 1, processed: 0 });
    expect(await looksAgain(a)).toMatchObject({ claimed: 1, processed: 1 });
    expect(await lastMessage()).toBe(`${REQUEST}\n\nacme/web`);
  });

  test("waits for that work to close unsaid, where a mention is told so", async () => {
    const a = await agentInSlack();
    await withWork(a, 200);
    await client().query("UPDATE sessions SET admission_state = 'closing'");
    const told = await a.sent();
    await a.comes(answer(200));
    expect(await a.pass()).toMatchObject({ claimed: 1, processed: 0 });
    expect(await a.sent()).toEqual(told);
    await client().query("DELETE FROM slack_inbound_events");
    await a.comes(mention(200, { ts: at(260) }));
    expect(await a.pass()).toMatchObject({ claimed: 1, processed: 0 });
    expect((await a.sent()).length).toBe(told.length + 1);
  });

  test("resumes no stopped work", async () => {
    const a = await agentInSlack();
    await withWork(a, 200);
    await client().query("UPDATE sessions SET admission_state = 'stopped'");
    // The thread is told of the stop, as of any reply: whoever calls the agent
    // is told alone, when the work is not theirs to resume.
    await a.takes(answer(200));
    expect((await a.sent()).at(-1)).toMatchObject({ to: null });
    const { rows } = await client().query(
      "SELECT admission_state, (SELECT count(*)::int FROM turns) AS turns FROM sessions",
    );
    expect(rows).toEqual([{ admission_state: "stopped", turns: 1 }]);
  });

  test("is no command", async () => {
    const a = await agentInSlack();
    await a.takes(root(200), answer(200, "!mute"));
    expect(await conversationMuted()).toEqual([{ muted: false }]);
    expect((await given(at(205)))?.handed).toEndWith("\n\n!mute");
  });

  test("opens no work once the rollout is lowered", async () => {
    const a = await agentInSlack();
    await client().query("UPDATE agents SET conversation_rollout = 'off'");
    await a.takes(answer(200));
    expect(await a.turns()).toBe(0);
    await a.takes(mention(300));
    expect(await a.turns()).toBe(1);
  });
});
