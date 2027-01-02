// What a turn whose files are given to nobody asked people about its tools:
// none of it is left in what they read after, and none is hidden from who can
// still answer it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { REQUEST_STOP_REASONS } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresConsoleChanges,
  createPostgresPendingRequests,
  createPostgresSessionFleet,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresSlackHomePlaces,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { answerableRequest } from "../sessions/index.ts";
import {
  FIRST_TS,
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackReply,
  slackStart,
} from "../testing/slack-acceptance.ts";
import { promptCardOf } from "./slack-prompt-card.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;
let stage: SlackAcceptanceStage;
let sessionId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());

/** Rows laid down as they are, whatever they stand on. */
async function lay(statement: SQL) {
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(statement);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

// Two requests, and a turn the platform carried the second on in.
beforeEach(async () => {
  stage = await slackAcceptanceStage(db);
  const work = createPostgresSessionUnitOfWork(db);
  const made = await work.acceptInputAtomic(slackStart(stage));
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  sessionId = made.response.session_id;
  await work.appendInputAtomic(slackReply(stage, sessionId));
  await lay(sql`
    INSERT INTO turns (session_id, sequence, message, status, channel,
      asked_sequence, sources)
    SELECT session_id, 3, 'go on', 'completed', channel, 2,
      jsonb_build_object('direct', '[]'::jsonb, 'inherited', sources->'direct')
    FROM turns WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
});

const deleted = (ts: string) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: stage.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts,
    at: new Date(),
  });

const TOOL = { file_path: "/w/out/of-it.md", content: "KEPT" };
const QUESTION = {
  question_id: "q",
  prompt: "SAID in words?",
  multi_select: false,
  options: [],
  allow_free_text: true,
};

/** A request of the turn, still open or over, and its event. */
async function asked(
  turn: number,
  kind: "permission" | "question",
  over: "open" | "answered" | "stopped",
) {
  const [id, attempt] = [`r-${randomUUID()}`, randomUUID()];
  await lay(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at)
    SELECT ${attempt}, id, 'e', lease_epoch, execution_generation,
      auth_revision, 'running', now() + interval '1 hour'
    FROM sessions WHERE id = ${sessionId}::uuid`);
  await lay(sql`UPDATE turns SET attempt_id = ${attempt},
      status = ${over === "open" ? "running" : "completed"}
    WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  const payload =
    kind === "permission"
      ? { kind, tool: "Write", input: TOOL }
      : { kind, questions: [QUESTION] };
  const answer =
    kind === "permission"
      ? { kind, decision: "allow" }
      : { kind, answers: [{ question_id: "q", free_text: "yes" }] };
  const ended = over === "open" ? sql`NULL` : sql`now()`;
  await lay(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at, answer, answered_at, resolved_at,
      settled_at, settled_outcome, settled_reason)
    SELECT ${id}, session_id, id, ${attempt}, ${kind},
      ${JSON.stringify(payload)}::jsonb, 'h', now() + interval '1 hour',
      ${over === "answered" ? JSON.stringify(answer) : null}::jsonb,
      ${over === "answered" ? sql`now()` : sql`NULL`}, ${ended}, ${ended},
      ${over === "open" ? null : over === "answered" ? "answered" : "cancelled"},
      ${over === "stopped" ? REQUEST_STOP_REASONS[0] : null}
    FROM turns WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  await lay(sql`
    INSERT INTO events (session_id, turn_id, type, payload)
    SELECT session_id, id, 'question', ${JSON.stringify({
      request_id: id,
      tool_use_id: `c-${id}`,
      kind,
      ...(kind === "permission" ? { tool: "Write", input: TOOL } : {}),
      ...(kind === "question" ? { input: { questions: [QUESTION] } } : {}),
    })}::jsonb
    FROM turns WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  return id;
}

/** The session does work handed on for a message none of its turns names. */
const HANDED_FOR = "1792800000.000900";
const handedOn = () =>
  lay(sql`
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, conversation_id, giver_topic_id, giver_turn_id,
      giver_source_ts, send_key, asked_by_user_id, person_wrote_at, state,
      receiver_session_id, opened_at)
    VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
      ${randomUUID()}::uuid, ${randomUUID()}::uuid,
      ${stage.conversationId}::uuid, ${stage.topicId}::uuid,
      ${randomUUID()}::uuid, ${HANDED_FOR}, 'k', ${stage.userId}::uuid, now(),
      'working', ${sessionId}::uuid, now())`);

/** What the Home tab's button opens. */
const atHome = async (requestId: string) =>
  JSON.stringify(
    await createPostgresSlackHomePlaces(db).askedOf({ sessionId, requestId }),
  );

const requests = () => createPostgresPendingRequests(db);
/** Everything people read of the session's requests that are over. */
const read = async (ids: readonly string[]) => {
  const owner = stage.workspaceId;
  const page = await createPostgresSessionReader(db).readEvents(
    owner,
    sessionId,
    { limit: 50, maxBytes: 1_000_000 },
  );
  return {
    events: JSON.stringify(page?.items),
    settled: JSON.stringify(await requests().listSettled(owner, sessionId)),
    stopped: JSON.stringify(
      await requests().listStopCancelled(owner, sessionId),
    ),
    shown: JSON.stringify(
      await Promise.all(
        ids.map((id) => requests().displayOf(owner, sessionId, id)),
      ),
    ),
    home: (await Promise.all(ids.map(atHome))).join(),
    cards: JSON.stringify(
      await Promise.all(
        ids.map((id) =>
          promptCardOf(db, {
            ownerId: owner,
            workspaceId: owner as never,
            teamId: SLACK_TEAM,
            dedupeKey: `prompt:${sessionId}:${id}`,
            body: {},
            sessionId,
          }),
        ),
      ),
    ),
  };
};

test.each([
  ["the message that started the session", FIRST_TS],
  ["the request an approval carried on", SECOND_TS],
])(
  "[보안] once %s is deleted, a tool's approval keeps none of its words, and a question stays",
  async (_, ts) => {
    const ids = [
      await asked(3, "permission", "answered"),
      await asked(3, "permission", "stopped"),
      await asked(3, "question", "answered"),
    ];
    const before = await read(ids);
    for (const said of Object.values(before)) expect(said).toContain("KEPT");
    for (const said of [before.events, before.settled, before.home]) {
      expect(said).toContain("SAID");
    }

    await deleted(ts);
    const after = await read(ids);
    for (const said of Object.values(after)) {
      expect(said).not.toContain("KEPT");
      expect(said).not.toContain("of-it.md");
    }
    for (const said of [after.events, after.settled, after.home]) {
      expect(said).toContain("SAID");
    }
    // Which tool it was, and how it ended.
    expect(after.events).toContain("Write");
    expect(JSON.parse(after.shown)[0]).toMatchObject({
      tool: "Write",
      state: "answered",
      decision: "allow",
      input: {},
    });
  },
);

test.each([
  ["the message that started the session", FIRST_TS],
  ["the turn's own message", SECOND_TS],
])(
  "[보안] what was typed on the web goes with %s, and of Slack is not listed",
  async (_, ts) => {
    const given = async (surface: "web" | "slack" | null) => {
      const id = await asked(3, "question", "answered");
      if (surface !== null) {
        await lay(sql`UPDATE pending_requests SET answer_surface = ${surface},
          answer_decision_id = ${randomUUID()} WHERE request_id = ${id}`);
      }
      return id;
    };
    const ids = [await given("web"), await given("slack"), await given(null)];
    const typed = async () => {
      const settled = await requests().listSettled(
        stage.workspaceId,
        sessionId,
      );
      return ids.map(
        (id) =>
          settled.find((one) => one.request.request_id === id)?.answers?.[0],
      );
    };
    const named = { question_id: "q", selected_option_ids: [], typed: true };
    expect(await typed()).toEqual([{ ...named, text: "yes" }, named, named]);
    await deleted(ts);
    expect(await typed()).toEqual([named, named, named]);
  },
);

test("[보안] of another request's turn, its approval stays as it was", async () => {
  const id = await asked(1, "permission", "answered");
  await deleted(SECOND_TS);
  const { events, settled, shown, home } = await read([id]);
  for (const said of [events, settled, shown, home]) {
    expect(said).toContain("KEPT");
  }
});

test("one still open in work handed on shows what it asks, until it is over", async () => {
  const id = await asked(3, "permission", "open");
  // No turn of this session names the message: its deletion stops nothing.
  await handedOn();
  const open = async () => ({
    listed: (await requests().listOpen(stage.workspaceId, sessionId))?.map(
      (request) => request.request_id,
    ),
    state: (await requests().displayOf(stage.workspaceId, sessionId, id))
      ?.state,
  });
  expect(await open()).toEqual({ listed: [id], state: "open" });
  await deleted(HANDED_FOR);
  // Hidden, the turn would wait for an answer nobody could give.
  expect(await open()).toEqual({ listed: [id], state: "open" });
  expect(
    JSON.stringify(
      await requests().displayOf(stage.workspaceId, sessionId, id),
    ),
  ).toContain("KEPT");
  expect(await atHome(id)).toContain("KEPT");
  await lay(sql`
    UPDATE pending_requests SET answer = '{"decision":"allow"}',
      answered_at = now(), resolved_at = now()
    WHERE request_id = ${id}`);
  const { shown, home } = await read([id]);
  expect(shown).not.toContain("KEPT");
  expect(home).not.toContain("KEPT");
  expect(home).toContain("Write");
});

test("one whose session takes no answer any more is open nowhere", async () => {
  const id = await asked(3, "permission", "open");
  const owner = stage.workspaceId;
  const viewer = {
    userId: stage.userId,
    apiKeyId: null,
    agentIds: [stage.agentId],
    privateChannels: [stage.conversationId],
  };
  const open = async () => {
    const [change] =
      (
        await createPostgresConsoleChanges(db).changesFor(
          owner,
          [sessionId],
          [viewer],
        )
      )[0] ?? [];
    const fleet = createPostgresSessionFleet(db);
    return {
      session: (await requests().listOpen(owner, sessionId))?.length,
      inbox: (await requests().listOpenAcross(owner, viewer, 10)).length,
      places: (await requests().openPlacesAcross?.(owner))?.length,
      fleet: (await fleet.openRequests(owner, {}, viewer, 10)).length,
      console: change?.open_request_ids.length,
      card: (await answerableRequest(db, sql`${id}`, sql`${sessionId}::uuid`))
        .length,
    };
  };
  const everywhere = (count: number) => ({
    session: count,
    inbox: count,
    places: count,
    fleet: count,
    console: count,
    card: count,
  });
  expect(await open()).toEqual(everywhere(1));
  await lay(sql`UPDATE sessions SET source_deleted_at = now()
    WHERE id = ${sessionId}::uuid`);
  expect(await open()).toEqual(everywhere(0));
  expect((await requests().displayOf(owner, sessionId, id))?.state).toBe(
    "closed",
  );
});

/** The receipt of a push refused in the turn, as it reads each time. */
async function receipt(turn: string | null) {
  const id = randomUUID();
  await lay(sql`
    INSERT INTO receipts (id, owner_id, operation, target_ref, status, result)
    VALUES (${id}::uuid, ${stage.workspaceId}, 'push', ${JSON.stringify({
      session_id: sessionId,
      turn_id: turn,
      request_id: null,
    })}::jsonb, 'failed',
      '{"refusal":"x","files":["src/of-it.ts:3"]}'::jsonb)`);
  return async () =>
    (await createPostgresSessionReader(db).getReceipt(stage.workspaceId, id))
      ?.result;
}

test("[보안] nor does that of work handed on for a deleted message", async () => {
  await handedOn();
  const [first, untold] = [await receipt("1"), await receipt(null)];
  const both = () => Promise.all([first(), untold()]);
  const whole = { refusal: "x", files: ["src/of-it.ts:3"] };
  expect(await both()).toEqual([whole, whole]);
  await deleted(HANDED_FOR);
  const bare = { refusal: "x", files: [] };
  expect(await both()).toEqual([bare, bare]);
});

test("[보안] the receipt of a refused push names no file of such a turn", async () => {
  const [first, third, untold] = [
    await receipt("1"),
    await receipt("3"),
    await receipt(null),
  ];
  const whole = { refusal: "x", files: ["src/of-it.ts:3"] };
  const all = () => Promise.all([first(), third(), untold()]);
  expect(await all()).toEqual([whole, whole, whole]);
  await deleted(SECOND_TS);
  const bare = { refusal: "x", files: [] };
  expect(await all()).toEqual([whole, bare, bare]);
  await deleted(FIRST_TS);
  expect(await all()).toEqual([bare, bare, bare]);
});
