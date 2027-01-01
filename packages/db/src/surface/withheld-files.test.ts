// Which of a session's files are given to nobody once a request was deleted in
// Slack, and that every read of them asks the same judgment.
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
import { BEFORE_INPUT_TURN_REASONS } from "@werft-ai/contracts";
import {
  type ChangedOutput,
  readSources,
  type SourceKey,
  storedSourceSet,
  type TurnRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createCheckpointHistorySource,
  createPostgresAchievementJudgments,
  createPostgresHandedFiles,
  createPostgresMessageFiles,
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createPostgresUsageReader,
  createWithheldFilesReader,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { filesOfInputs, untakenFilesOf } from "../sessions/message-files.ts";
import { rowsOf } from "../statement-rows.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import {
  FIRST_TS,
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackOriginAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  THIRD_TS,
} from "../testing/slack-acceptance.ts";
import {
  heldOutputs,
  outputWithheld,
  revisionsOfTurns,
  type SessionRequests,
  turnsOfDeleted,
} from "./file-origins.ts";
import {
  tellNotSaved,
  tellSaveCause,
  tellSavesFailing,
  tellTurnWaitsForSave,
} from "./model-cut-notices.ts";
import { sentFilesHeld } from "./sent-files-hold.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import {
  createPostgresSlackSourceMarkStore,
  purgeUnknownSlackSourceMarks,
} from "./slack-source-marks.ts";
import {
  judgedTurnsOf,
  saveBlockTold,
  withoutWithheldFiles,
} from "./withheld-files.ts";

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

/** Paths, each with what is in it after a "=", or nothing said of that. */
const outputs = (paths: readonly string[]): ChangedOutput[] =>
  paths.map((one) => {
    const [path = "", content] = one.split("=");
    return { path, sha256: content ?? null };
  });

/** The checkpoint of a turn, with the out/ paths it wrote. */
const checkpoint = (
  of: string,
  revision: number,
  turn: number | null,
  paths: readonly string[] | null,
) =>
  lay(sql`
    INSERT INTO checkpoints (session_id, revision, manifest_ref,
      manifest_sha256, turn_id, changed_outputs, changed_files, lines_added,
      lines_deleted)
    VALUES (${of}::uuid, ${revision}, 'm', ${"a".repeat(64)},
      (SELECT id FROM turns WHERE session_id = ${of}::uuid
        AND sequence = ${turn}),
      ${paths && JSON.stringify(outputs(paths))}::jsonb, 1, 2, 3)`);

const sent = (turn: number, path: string) => {
  const id = randomUUID();
  return lay(sql`
    INSERT INTO session_sent_files (id, session_id, turn_sequence, attempt_id,
      position, path, state, object_key, sha256, bytes)
    VALUES (${id}::uuid, ${sessionId}::uuid, ${turn}, 'a', 0, ${path},
      'clear', ${`k/${path}`}, ${"a".repeat(64)}, 3)`).then(() =>
    id.replaceAll("-", ""),
  );
};

const uploaded = async (of: { turn: number } | { input: string }) => {
  const id = randomUUID().replaceAll("-", "");
  await lay(sql`
    INSERT INTO message_files (id, workspace_id, user_id, name, bytes, sha256,
      session_id, turn_sequence, input_id, position)
    VALUES (${id}, ${stage.workspaceId}::uuid, ${stage.userId}::uuid,
      'given.csv', 3, ${"a".repeat(64)},
      ${"turn" in of ? sessionId : null}::uuid,
      ${"turn" in of ? of.turn : null}::int,
      ${"input" in of ? of.input : null}::uuid, 1)`);
  return id;
};

/** A file the checkpoint says it changed. */
const change = (
  revision: number,
  path: string,
  before?: string,
  of = sessionId,
) =>
  lay(sql`
    INSERT INTO checkpoint_file_changes (session_id, revision, position,
      path, previous_path, additions, deletions, "binary", untracked)
    VALUES (${of}::uuid, ${revision}, 0, ${path}, ${before ?? null}, 2, 3,
      false, false)`);

const deleted = (ts: string) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: stage.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts,
    at: new Date(),
  });

const withheld = (of = sessionId) =>
  createWithheldFilesReader(db).withheldFiles(of);

/** Of the paths, those still given, and the turns whose files are. */
async function given(of = sessionId) {
  const files = await withheld(of);
  return {
    paths: ["out/a.md", "out/b.md", "out/c.md", "out/both.md"].filter(
      (path) => files.output(path) === null,
    ),
    turns: [1, 2, 3].filter((turn) => files.turn(turn) === null),
  };
}
const EVERYTHING = {
  paths: ["out/a.md", "out/b.md", "out/c.md", "out/both.md"],
  turns: [1, 2, 3],
};
const NOTHING = { paths: [], turns: [] };

// Three requests in one thread, each with a file of its own; the second and
// the third wrote one together.
beforeEach(async () => {
  stage = await slackAcceptanceStage(db);
  const work = createPostgresSessionUnitOfWork(db);
  const made = await work.acceptInputAtomic(slackStart(stage));
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  sessionId = made.response.session_id;
  await work.appendInputAtomic(slackReply(stage, sessionId));
  await work.appendInputAtomic(
    slackReply(stage, sessionId, {
      idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${THIRD_TS}`,
      origin: slackOriginAt(THIRD_TS, {
        topic: { topicId: stage.topicId, engagement: "bound" },
      }),
      message: "and one more",
    }),
  );
  await checkpoint(sessionId, 0, 1, ["out/a.md"]);
  await checkpoint(sessionId, 1, 2, ["out/b.md", "out/both.md"]);
  await checkpoint(sessionId, 2, 3, ["out/c.md", "out/both.md"]);
});

describe("[보안] a deleted request takes its files from everyone", () => {
  test("the message that started the session takes them all", async () => {
    expect(await given()).toEqual(EVERYTHING);
    await deleted(FIRST_TS);
    expect(await given()).toEqual(NOTHING);
    expect((await withheld()).output("out/c.md")).toBe("session_request");
  });

  test("a later one takes its own and what it wrote with another, no more", async () => {
    await deleted(SECOND_TS);
    expect(await given()).toEqual({
      paths: ["out/a.md", "out/c.md"],
      turns: [1, 3],
    });
    expect((await withheld()).output("out/b.md")).toBe("later_request");
  });

  test("a turn whose request nobody knows goes with the one deleted before it", async () => {
    await lay(sql`
      UPDATE turns SET slack_message = NULL, sources = NULL, channel = NULL
      WHERE session_id = ${sessionId}::uuid AND sequence = 3`);
    expect(await given()).toEqual(EVERYTHING);
    await deleted(SECOND_TS);
    expect(await given()).toEqual({ paths: ["out/a.md"], turns: [1] });
  });

  test("a message a turn only read takes nothing; one it was asked by does", async () => {
    const [read, asked] = ["1792800000.000900", "1792800000.000950"];
    const at = (ts: string): SourceKey => ({
      inputId: null,
      place: { teamId: SLACK_TEAM, channelId: SLACK_CHANNEL, ts },
    });
    const stored = storedSourceSet({
      direct: [...readSources([at(read)]), at(asked)],
      inherited: [],
      overflow: false,
    });
    await lay(sql`UPDATE turns SET sources = ${JSON.stringify(stored)}::jsonb
      WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
    await deleted(read);
    expect(await given()).toEqual(EVERYTHING);
    await deleted(asked);
    expect(await given()).toEqual({
      paths: ["out/a.md", "out/c.md"],
      turns: [1, 3],
    });
  });

  // The turn's own place is the event of the emoji, or the answer to a
  // question the agent asked back; the message asked by is among its sources.
  test.each([
    ["an emoji was put on", "1792800000.000700"],
    ["the agent had asked back about", "1792800000.000750"],
  ])("the message %s takes what it asked for", async (_, own) => {
    const about = "1792800000.000650";
    const work = createPostgresSessionUnitOfWork(db);
    const at = {
      topic: { topicId: stage.topicId, engagement: "bound" as const },
      sources: {
        direct: [slackPlaceAt(own), slackPlaceAt(about)],
        inherited: [],
      },
      standings: [],
    };
    await work.appendInputAtomic(
      slackReply(stage, sessionId, {
        idempotencyKey: "about",
        origin: slackOriginAt(own, at),
      }),
    );
    await checkpoint(sessionId, 3, 4, ["out/d.md"]);
    await deleted(about);
    expect((await withheld()).output("out/d.md")).toBe("later_request");
    expect(await given()).toEqual(EVERYTHING);

    const other = await slackAcceptanceStage(db);
    const made = await work.acceptInputAtomic(
      slackStart(other, {
        origin: slackOriginAt(own, {
          ...at,
          topic: { topicId: other.topicId, engagement: "mention" },
        }),
      }),
    );
    if (made.outcome !== "accepted") throw new Error(made.outcome);
    const started = made.response.session_id;
    await checkpoint(started, 0, 1, ["out/a.md"]);
    expect((await withheld(started)).output("out/a.md")).toBeNull();
    stage = other;
    await deleted(about);
    expect((await withheld(started)).output("out/a.md")).toBe(
      "session_request",
    );
  });

  test.each([
    ["", false],
    [", and read again by its tools,", true],
  ])("a request known by the input alone%s takes its own", async (_, read) => {
    const [input, ts] = [randomUUID(), "1792800000.000950"];
    const direct = [{ input_id: input }];
    await lay(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, requester_kind, requester_id, slack_team_id, slack_channel_id,
        slack_ts, client_message_id, slack_mirror, body)
      VALUES (${input}::uuid, ${stage.workspaceId}::uuid,
        ${randomUUID()}::uuid, ${stage.topicId}::uuid, 950, 'user',
        ${stage.userId}, ${SLACK_TEAM}, ${SLACK_CHANNEL}, ${ts}, ${input},
        'pending', 'x')`);
    await lay(sql`
      UPDATE turns SET slack_message = NULL,
        sources = ${JSON.stringify({ direct, inherited: read ? direct : [] })}::jsonb
      WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
    await lay(sql`
      UPDATE conversation_inputs SET turn_id = (SELECT id FROM turns
        WHERE session_id = ${sessionId}::uuid AND sequence = 2)
      WHERE id = ${input}::uuid`);
    await lay(sql`
      INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
        deleted_at)
      VALUES (${stage.workspaceId}::uuid, ${SLACK_TEAM}, ${SLACK_CHANNEL},
        ${ts}, now())`);
    expect((await withheld()).output("out/b.md")).toBe("later_request");
  });

  test("what it made goes by any name, and what another then made of it stays", async () => {
    await lay(sql`DELETE FROM checkpoints
      WHERE session_id = ${sessionId}::uuid`);
    await checkpoint(sessionId, 0, 1, ["out/a.md=first"]);
    // The second copies the first's file, and writes one of its own.
    await checkpoint(sessionId, 1, 2, ["out/same.md=first", "out/b.md=second"]);
    // The third renames that, copies the first's, and writes one after it.
    await checkpoint(sessionId, 2, 3, [
      "out/renamed.md=second",
      "out/again.md=first",
      "out/c.md=third",
    ]);
    await deleted(SECOND_TS);
    const files = await withheld();
    const why = (name: string) => files.output(`out/${name}.md`);
    expect(["same", "b", "renamed"].map(why)).toEqual(
      Array(3).fill("later_request"),
    );
    expect(["a", "again", "c"].map(why)).toEqual([null, null, null]);
  });

  test("it stays withheld once the marks nothing knows are cleared away", async () => {
    await deleted(FIRST_TS);
    await purgeUnknownSlackSourceMarks(db, {
      limit: 100,
      dryRun: false,
      retentionMs: -60_000,
    });
    expect(await given()).toEqual(NOTHING);
  });

  test("files of before the paths were kept go by the revision that wrote them", async () => {
    await lay(sql`UPDATE checkpoints SET changed_outputs = NULL
      WHERE session_id = ${sessionId}::uuid`);
    await deleted(SECOND_TS);
    const files = await withheld();
    const at = (revision: number) => ({
      key: `p/${sessionId}/checkpoints/${String(revision).padStart(10, "0")}/o/x`,
    });
    expect(files.output("out/a.md", at(0))).toBeNull();
    expect(files.output("out/b.md", at(1))).toBe("later_request");
    // Written since: it may hold what the deleted request made.
    expect(files.output("out/c.md", at(2))).toBe("later_request");
    expect(files.output("out/a.md")).toBe("later_request");
  });

  test("what another changed of its file and then renamed is of it, and what one of before the paths were kept may hold", async () => {
    await lay(sql`DELETE FROM checkpoints
      WHERE session_id = ${sessionId}::uuid`);
    await checkpoint(sessionId, 0, 1, []);
    await checkpoint(sessionId, 1, 2, ["out/b.md=1"]);
    await checkpoint(sessionId, 2, 3, ["out/b.md=2"]);
    await checkpoint(sessionId, 3, 3, ["out/renamed.md=2"]);
    await deleted(SECOND_TS);
    expect((await withheld()).output("out/renamed.md")).toBe("later_request");
    const of = { turn: 3 };
    expect((await withheld()).output("out/other.md", of)).toBeNull();
    await lay(sql`UPDATE checkpoints SET changed_outputs = NULL
      WHERE session_id = ${sessionId}::uuid AND revision = 2`);
    expect((await withheld()).output("out/other.md", of)).toBe("later_request");
  });

  test("of files sent with it alone the reason is said, and the worker gets none", async () => {
    await lay(sql`UPDATE checkpoints
      SET changed_files = 0, changed_outputs = '[]'
      WHERE session_id = ${sessionId}::uuid`);
    const files = createPostgresSessionFiles(db);
    const [second, third] = [
      await uploaded({ turn: 2 }),
      await uploaded({ turn: 3 }),
    ];
    const ofWorker = async () =>
      (await files.upToTurn(sessionId, 3)).map(({ id }) => id).sort();
    expect(await ofWorker()).toEqual([second, third].sort());
    expect((await withheld()).unnamed).toEqual([]);
    await deleted(SECOND_TS);
    expect((await withheld()).unnamed).toEqual(["later_request"]);
    expect(await ofWorker()).toEqual([third]);
    await deleted(FIRST_TS);
    expect(await ofWorker()).toEqual([]);
    expect(await files.reader(sessionId, third)).toBeNull();
  });

  test("nothing is removed", async () => {
    await sent(1, "out/a.md");
    await uploaded({ turn: 1 });
    const rows = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT (SELECT jsonb_agg(c ORDER BY revision) FROM checkpoints c
              WHERE session_id = ${sessionId}::uuid) AS checkpoints,
            (SELECT jsonb_agg(f) FROM session_sent_files f
              WHERE session_id = ${sessionId}::uuid) AS sent,
            (SELECT jsonb_agg(m) FROM message_files m
              WHERE session_id = ${sessionId}::uuid) AS uploaded`),
      );
    const before = await rows();
    await deleted(FIRST_TS);
    expect(await rows()).toEqual(before);
  });
});

describe("[보안] a deleted second request takes the later turns told of it:", () => {
  const FOURTH_TS = "1792800000.000400";
  const cut = (turn: number, skipped: string | null) =>
    lay(sql`UPDATE turns SET prepended_turn = ${turn - 1},
      prepend_skip_reason = ${skipped}
      WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  const quotes = (turn: number) =>
    lay(sql`UPDATE turns SET quoted_after = 1, quoted_through = 2
      WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  /** It is a part of the first request, and of the turn before it. */
  const goesOn = (turn: number, from: { session_id?: string } | null) =>
    lay(sql`UPDATE turns SET asked_sequence = 1,
      requester_auth = ${JSON.stringify({
        method: "unauthenticated",
        ...(from && {
          carried_from: {
            turn: String(turn - 1),
            reason: "continuation",
            ...from,
          },
        }),
      })}::jsonb
      WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  /** The last turn is told of work the turn handed on. */
  const cameBack = async (turn: number, state: "ended" | "asking") => {
    const id = randomUUID();
    await lay(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
        asked_by_user_id, person_wrote_at, state, receiver_session_id,
        opened_at, ended_at, end_reason, end_told_at)
      VALUES (${id}::uuid, ${stage.workspaceId}::uuid, ${randomUUID()}::uuid,
        ${randomUUID()}::uuid, ${sessionId}::uuid, ${turn}, 'k',
        ${stage.userId}::uuid, now(), ${state}, ${randomUUID()}::uuid, now(),
        ${
          state === "ended"
            ? sql`now(), 'done', clock_timestamp()`
            : sql`NULL, NULL, NULL`
        })`);
    await lay(sql`
      INSERT INTO handoff_messages (handoff_id, sequence, kind, written_key,
        delivered_at)
      VALUES (${id}::uuid, 1, ${state === "ended" ? "request" : "question"},
        'k', clock_timestamp())`);
  };
  /** The last work the session went on without, by its own record. */
  const wentWithout = (turn: number, reset: number | null = null) =>
    lay(sql`UPDATE sessions SET unsaved_turn_sequence = ${turn},
      context_reset_turn_sequence = ${reset}
      WHERE id = ${sessionId}::uuid`);
  const wentOnFromSave = () =>
    lay(sql`INSERT INTO session_endings (receipt_id, session_id, turn_id,
        open_push_ids, work, gone_at, saved_at, continued_at, created_at)
      SELECT gen_random_uuid(), session_id, id, '{}', '[]', now(), now(),
        now(), now() FROM turns
      WHERE session_id = ${sessionId}::uuid AND sequence = 2`);

  test.each<[string, () => Promise<unknown>, number[]]>([
    [
      "each handed what the one before it was, its own words left out or not",
      () => cut(3, "left_trace").then(() => cut(4, "edited_source")),
      [2, 3, 4],
    ],
    ["not one it was left out of", () => cut(3, "edited_source"), [2]],
    [
      "nor one after an emergency stop",
      () => cut(3, "left_trace").then(() => cut(4, "emergency_stopped")),
      [2, 3],
    ],
    [
      "quoted it",
      () =>
        lay(sql`UPDATE turns SET quoted_after = 1, quoted_through = 2
          WHERE session_id = ${sessionId}::uuid AND sequence = 4`),
      [2, 4],
    ],
    [
      "the first one after work its session went on without",
      () => wentWithout(2).then(wentOnFromSave),
      [2, 3],
    ],
    [
      "and the next too when that one ended before it had its input",
      () =>
        wentWithout(2)
          .then(wentOnFromSave)
          .then(() =>
            lay(sql`UPDATE turns SET status = 'failed',
              terminal_reason = ${BEFORE_INPUT_TURN_REASONS[0] ?? ""}
              WHERE session_id = ${sessionId}::uuid AND sequence = 3`),
          ),
      [2, 3, 4],
    ],
    [
      "the first one after work that has no save",
      () =>
        wentWithout(2).then(() =>
          lay(sql`DELETE FROM checkpoints
            WHERE session_id = ${sessionId}::uuid AND revision = 1`),
        ),
      [2, 3],
    ],
    [
      "the first one handed out after such work, past one cancelled in the queue",
      () =>
        wentWithout(2)
          .then(wentOnFromSave)
          .then(() =>
            lay(sql`UPDATE turns SET status = 'cancelled',
              delivery_started_at = NULL
              WHERE session_id = ${sessionId}::uuid AND sequence = 3`),
          ),
      [2, 4],
    ],
    [
      "the first one after work of several turns that has no save",
      () =>
        wentWithout(3).then(() =>
          lay(sql`DELETE FROM checkpoints
            WHERE session_id = ${sessionId}::uuid AND revision > 0`),
        ),
      [2, 4],
    ],
    ["not after work that was saved", () => wentWithout(2), [2]],
    [
      "handed it with its own words, and one that was handed that alone",
      () => cut(3, null).then(() => cut(4, "edited_source")),
      [2, 3, 4],
    ],
    [
      "goes on from one that was told",
      () => quotes(3).then(() => goesOn(4, {})),
      [2, 3, 4],
    ],
    [
      "but not from a turn of another session",
      () => quotes(3).then(() => goesOn(4, { session_id: randomUUID() })),
      [2, 3],
    ],
    [
      "goes on from one that was told, once it was answered",
      () =>
        quotes(3).then(() =>
          lay(sql`INSERT INTO turn_continuations (turn_id, parked_turn_id)
            SELECT t.id, p.id FROM turns t JOIN turns p USING (session_id)
            WHERE session_id = ${sessionId}::uuid AND t.sequence = 4
              AND p.sequence = 3`),
        ),
      [2, 3, 4],
    ],
    ...["retry", "continuation"].map(
      (why): [string, () => Promise<unknown>, number[]] => [
        `takes up the input of a cut-off one that was told: ${why}`,
        () =>
          quotes(3)
            .then(() => goesOn(3, null))
            .then(() => goesOn(4, null))
            .then(() => cut(4, why)),
        [2, 3, 4],
      ],
    ),
    ...(["ended", "asking"] as const).map(
      (state): [string, () => Promise<unknown>, number[]] => [
        `was told what came of work that one handed on: ${state}`,
        () =>
          quotes(3)
            .then(() => goesOn(3, null))
            .then(() => goesOn(4, null))
            .then(() => cameBack(3, state)),
        [2, 3, 4],
      ],
    ),
    [
      "not one asked for itself as such work ended",
      () => quotes(3).then(() => cameBack(3, "ended")),
      [2, 3],
    ],
    [
      "nor after a start afresh",
      () => wentWithout(2, 2).then(wentOnFromSave),
      [2],
    ],
  ])("%s", async (_name, told, expected) => {
    await createPostgresSessionUnitOfWork(db).appendInputAtomic(
      slackReply(stage, sessionId, {
        idempotencyKey: `${SLACK_TEAM}:${SLACK_CHANNEL}:${FOURTH_TS}`,
        origin: slackOriginAt(FOURTH_TS, {
          topic: { topicId: stage.topicId, engagement: "bound" },
        }),
      }),
    );
    await lay(sql`UPDATE turns SET status = 'completed',
      delivery_started_at = now() WHERE session_id = ${sessionId}::uuid`);
    await told();
    await deleted(SECOND_TS);
    const { turns, messages } = await judgedTurnsOf(db, sessionId);
    expect([...turns].sort()).toEqual(expected);
    expect([...messages]).toEqual([2]);
  });
});

describe("[보안] a deleted request's files are withheld in", () => {
  test("work handed on for it, and work that one handed on", async () => {
    const [second, third] = [randomUUID(), randomUUID()];
    const handed = (from: string, turn: number, to: string) =>
      lay(sql`
        INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
          receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
          asked_by_user_id, person_wrote_at, state, receiver_session_id,
          opened_at)
        VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
          ${randomUUID()}::uuid, ${randomUUID()}::uuid, ${from}::uuid, ${turn},
          'k', ${stage.userId}::uuid, now(), 'working', ${to}::uuid, now())`);
    for (const id of [second, third]) {
      await copyRow(id);
      await checkpoint(id, 0, null, ["out/a.md"]);
    }
    await handed(sessionId, 2, second);
    await handed(second, 1, third);
    await deleted(THIRD_TS);
    expect((await withheld(third)).turn(1)).toBeNull();
    await deleted(SECOND_TS);
    for (const id of [second, third]) {
      expect((await withheld(id)).output("out/a.md")).toBe("session_request");
      expect((await withheld(id)).turn(1)).toBe("session_request");
    }
  });

  test("work handed on before it, whose own requests nobody knows", async () => {
    const receiver = randomUUID();
    await copyRow(receiver);
    await lay(sql`
      INSERT INTO turns (session_id, sequence, message, status)
      SELECT ${receiver}::uuid, n, 'x', 'completed'
      FROM generate_series(1, 2) n`);
    await checkpoint(receiver, 0, 2, ["out/a.md"]);
    await lay(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
        asked_by_user_id, person_wrote_at, state, receiver_session_id,
        opened_at)
      VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
        ${randomUUID()}::uuid, ${randomUUID()}::uuid, ${sessionId}::uuid, 1,
        'k', ${stage.userId}::uuid, now(), 'working', ${receiver}::uuid,
        now())`);
    expect((await withheld(receiver)).output("out/a.md")).toBeNull();
    // A word the giver passed on since may be of it.
    await deleted(SECOND_TS);
    expect((await withheld(receiver)).output("out/a.md")).not.toBeNull();
  });

  test("work handed on by an answer that opened no session", async () => {
    const [receiver, asked] = [randomUUID(), "1792800000.000900"];
    await copyRow(receiver);
    await lay(sql`
      INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
        receiver_agent_id, conversation_id, giver_topic_id, giver_turn_id,
        giver_source_ts, send_key, asked_by_user_id, person_wrote_at, state,
        receiver_session_id, opened_at)
      VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
        ${randomUUID()}::uuid, ${randomUUID()}::uuid,
        ${stage.conversationId}::uuid, ${stage.topicId}::uuid,
        ${randomUUID()}::uuid, ${asked}, 'k', ${stage.userId}::uuid, now(), 'working',
        ${receiver}::uuid, now())`);
    expect((await withheld(receiver)).turn(1)).toBeNull();
    await deleted(asked);
    expect((await withheld(receiver)).turn(1)).toBe("session_request");
  });

  test("a copy of a session emptied since, whose requests nobody knows", async () => {
    const copy = randomUUID();
    await copyRow(copy, { from: sessionId, revision: 2 });
    await checkpoint(copy, 1, null, null);
    await lay(
      sql`DELETE FROM checkpoints WHERE session_id = ${sessionId}::uuid`,
    );
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: stage.workspaceId,
      state: "purged",
    });
    const files = await withheld(copy);
    expect(files.output("out/a.md")).toBe("source_emptied");
    expect(files.unnamed).toEqual([]);
    await change(1, "src/a.ts", undefined, copy);
    expect((await withheld(copy)).unnamed).toEqual(["source_emptied"]);
    // Its list is of out/ alone, and says nothing of the others.
    await lay(sql`UPDATE checkpoints SET changed_outputs = '[]'
      WHERE session_id = ${copy}::uuid`);
    expect((await withheld(copy)).unnamed).toEqual(["source_emptied"]);
  });

  test("a copy of the session, and a copy of that", async () => {
    const [copy, again] = [randomUUID(), randomUUID()];
    await copyRow(copy, { from: sessionId, revision: 2 });
    await checkpoint(copy, 1, null, EVERYTHING.paths);
    await checkpoint(copy, 2, null, ["out/new.md"]);
    await copyRow(again, { from: copy, revision: 2 });
    await checkpoint(again, 1, null, [...EVERYTHING.paths, "out/new.md"]);
    await deleted(SECOND_TS);
    for (const id of [copy, again]) {
      expect((await given(id)).paths).toEqual(["out/a.md", "out/c.md"]);
      const files = await withheld(id);
      expect(files.output("out/b.md")).toBe("copied_request");
      expect(files.output("out/new.md")).toBeNull();
    }
  });

  test("a copy made before the request, no file", async () => {
    const copy = randomUUID();
    await copyRow(copy, { from: sessionId, revision: 0 });
    await checkpoint(copy, 1, null, ["out/a.md"]);
    await deleted(SECOND_TS);
    expect((await given(copy)).paths).toEqual(EVERYTHING.paths);
  });
});

/** A session's row alone, as a copy of another when told. */
const copyRow = (id: string, of?: { from: string; revision: number }) =>
  lay(sql`
    INSERT INTO sessions SELECT (jsonb_populate_record(s, jsonb_build_object(
      'id', ${id}::text,
      'forked_from_session_id', ${of?.from ?? null}::text,
      'forked_from_revision', ${of?.revision ?? null}::int))).*
    FROM sessions s WHERE s.id = ${sessionId}::uuid`);

describe("[보안] every read of a session's files leaves them out", () => {
  test("a turn's lists of files", async () => {
    const file = { id: "f", name: "x", bytes: 1 };
    const record = (turn: number) =>
      ({
        turn_id: String(turn),
        files: [file],
        unread_files: [{ name: "x", reason: "failed" }],
        sent_files: [
          { id: "s", path: "out/c.md", bytes: 1, state: "ready" },
          { id: "t", path: "out/both.md", bytes: 1, state: "ready" },
        ],
        unsent_files: [{ path: "out/both.md", reason: "failed" }],
      }) as unknown as TurnRecord;
    const turns = [2, 3].map(record);
    expect(await withoutWithheldFiles(db, sessionId, turns)).toEqual(turns);
    await deleted(SECOND_TS);
    const [second, third] = await withoutWithheldFiles(db, sessionId, turns);
    const files_withheld = "later_request";
    expect(second).toEqual({ turn_id: "2", files_withheld } as never);
    expect(third).toMatchObject({
      files_withheld,
      files: [file],
      sent_files: [{ path: "out/c.md" }],
    });
    expect(third?.sent_files).toHaveLength(1);
    expect(third && "unsent_files" in third).toBe(false);
  });

  test("what its tools were told and said, in every turn that goes on with it", async () => {
    // Approved after its worker was gone: the platform asked, not the person.
    await lay(sql`
      INSERT INTO turns (session_id, sequence, message, status, channel,
        asked_sequence, sources)
      SELECT session_id, 4, 'go on', 'completed', channel, 2,
        jsonb_build_object('direct', '[]'::jsonb, 'inherited',
          sources->'direct')
      FROM turns WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
    const event = (turn: number, type: string, payload: object) =>
      lay(sql`
        INSERT INTO events (session_id, turn_id, type, payload)
        SELECT ${sessionId}::uuid, id, ${type}, ${JSON.stringify(payload)}::jsonb
        FROM turns WHERE session_id = ${sessionId}::uuid
          AND sequence = ${turn}`);
    for (const turn of [3, 4]) {
      const id = `call-${turn}`;
      await event(turn, "tool_use", {
        type: "assistant",
        text: `writing for ${turn}`,
        tool_call: {
          id,
          name: "Write",
          input: { file_path: `out/of-${turn}.md`, content: `kept-${turn}` },
        },
      });
      await event(turn, "tool_result", {
        tool_result: {
          tool_call_id: id,
          is_error: false,
          text: `wrote out/of-${turn}.md`,
        },
      });
      await event(turn, "assistant", {
        type: "assistant",
        parent_tool_use_id: id,
        text: `a subagent saw out/of-${turn}.md`,
      });
      await event(turn, "system", {
        type: "system",
        subtype: "workspace_paths_not_restored",
        paths: [`out/of-${turn}.md`],
        count: 1,
      });
      await event(turn, "system", {
        type: "system",
        subtype: "unattended_refusal",
        request_id: `req-${turn}`,
        tool: "Bash",
        reason: `it would remove out/of-${turn}.md`,
      });
      await event(turn, "assistant", {
        type: "assistant",
        text: `done with ${turn}`,
      });
    }
    const read = async () =>
      (
        await createPostgresSessionReader(db).readEvents(
          stage.workspaceId,
          sessionId,
          { limit: 50, maxBytes: 1_000_000 },
        )
      )?.items.flatMap(({ data }) => (data.turn_id === null ? [] : data)) ?? [];
    expect(JSON.stringify(await read())).not.toContain("files_withheld");
    await deleted(SECOND_TS);
    const events = await read();
    expect(events.map((one) => [one.turn_id, one.files_withheld])).toEqual([
      ...Array(6).fill(["3", undefined]),
      ...Array(5).fill(["4", "later_request"]),
      ["4", undefined],
    ]);
    const of = (turn: string) =>
      JSON.stringify(events.filter(({ turn_id }) => turn_id === turn));
    expect(of("3")).toContain("kept-3");
    expect(of("4")).not.toContain("kept-4");
    expect(of("4")).not.toContain("out/");
    // What the agent told the person is said still, and which tool it used.
    expect(of("4")).toContain("writing for 4");
    expect(of("4")).toContain("done with 4");
    expect(of("4")).toContain("Write");
  });

  test("the turns as they are read", async () => {
    await uploaded({ turn: 3 });
    await uploaded({ turn: 2 });
    const read = async () => {
      const reader = createPostgresSessionReader(db);
      const page = await reader.listTurns(stage.workspaceId, sessionId, {
        limit: 10,
      });
      return page?.items.flatMap(({ files }) => files ?? []);
    };
    expect(await read()).toHaveLength(2);
    await deleted(FIRST_TS);
    expect(await read()).toEqual([]);
  });

  test("the files its worker is told of, and reads", async () => {
    for (const [ts, id] of [
      [FIRST_TS, "F1"],
      [SECOND_TS, "F2"],
    ] as const) {
      await recordSlackPostAuthors(db, stage.workspaceId, [
        {
          place: { teamId: SLACK_TEAM, channelId: SLACK_CHANNEL, ts },
          writer: { kind: "slack_user", id: "U0ASKER" },
          files: [{ id, name: "x" }],
        },
      ]);
    }
    const [mine, theirs] = [
      await uploaded({ turn: 2 }),
      await uploaded({ turn: 3 }),
    ];
    const files = createPostgresSessionFiles(db);
    const told = async () =>
      (await files.upToTurn(sessionId, 3)).map(({ id }) => id).sort();
    expect(await told()).toEqual(["F1", "F2", mine, theirs].sort());
    await deleted(SECOND_TS);
    expect(await told()).toEqual(["F1", theirs].sort());
    expect(await files.reader(sessionId, mine)).toBeNull();
    expect(await files.reader(sessionId, theirs)).not.toBeNull();
    // Kept in store all the same.
    expect(await files.kept(sessionId)).toContain(mine);
  });

  test("a download names the turn it is judged by", async () => {
    const id = await uploaded({ turn: 2 });
    expect(
      (await createPostgresMessageFiles(db).ofSession(sessionId, id))?.turn,
    ).toBe(2);
    await lay(sql`UPDATE turns SET status = 'completed'
      WHERE session_id = ${sessionId}::uuid AND sequence = 3`);
    const handed = await sent(3, "out/both.md");
    expect(
      (await createPostgresHandedFiles(db).handed(sessionId, handed))?.turn,
    ).toBe(3);
  });

  test("files on their way to Slack", async () => {
    await sent(2, "out/b.md");
    await sent(3, "out/c.md");
    const linkId = randomUUID();
    const held = (turn: number) =>
      sentFilesHeld(db, { sessionId: sessionId as never, linkId, turn });
    expect([await held(2), await held(3)]).toEqual([null, null]);
    await deleted(SECOND_TS);
    expect([await held(2), await held(3)]).toEqual(["gone", null]);
  });

  test("one of them that another's answer sends to Slack", async () => {
    await sent(3, "out/b.md");
    const held = () =>
      sentFilesHeld(db, {
        sessionId: sessionId as never,
        linkId: randomUUID(),
        turn: 3,
      });
    expect(await held()).toBeNull();
    await deleted(SECOND_TS);
    expect(await held()).toBe("gone");
  });

  const listed = async (of = sessionId) =>
    (
      await createCheckpointHistorySource(db).listCheckpoints(of as never, {
        limit: 10,
      })
    )?.items.map(({ changes }) => changes?.files.map(({ path }) => path));

  test("the names of files nobody can tell from its own", async () => {
    // It says it changed more than are listed: any other may be one.
    await lay(sql`UPDATE checkpoints SET changed_files = 5
      WHERE session_id = ${sessionId}::uuid AND revision = 1`);
    await change(1, "src/b.ts");
    await change(2, "src/c.ts");
    expect(await listed()).toEqual([["src/c.ts"], ["src/b.ts"], []]);
    await deleted(SECOND_TS);
    expect(await listed()).toEqual([[], [], []]);
  });

  test("the name one had before it was renamed, and has since", async () => {
    await change(0, "src/a.ts");
    await change(1, "src/new.ts", "src/old.ts");
    await change(2, "src/newer.ts", "src/new.ts");
    await checkpoint(sessionId, 3, 3, []);
    await change(3, "src/old.ts");
    await checkpoint(sessionId, 4, 3, []);
    await change(4, "src/newer.ts");
    await deleted(SECOND_TS);
    expect(await listed()).toEqual([[], [], [], [], ["src/a.ts"]]);
  });

  test("the names alone of a session that made no other file, and says why", async () => {
    await lay(sql`UPDATE checkpoints SET changed_outputs = '[]'
      WHERE session_id = ${sessionId}::uuid`);
    for (const revision of [0, 1, 2]) {
      await change(revision, `src/r${revision}.ts`);
    }
    expect((await withheld()).unnamed).toEqual([]);
    await deleted(SECOND_TS);
    expect(await listed()).toEqual([["src/r2.ts"], [], ["src/r0.ts"]]);
    expect((await withheld()).unnamed).toEqual(["later_request"]);
    await deleted(FIRST_TS);
    expect(await listed()).toEqual([[], [], []]);
    expect((await withheld()).unnamed).toEqual(["session_request"]);
  });

  test("the names in its checkpoints, which count them still", async () => {
    await change(0, "src/a.ts");
    await change(1, "src/b.ts");
    await change(2, "src/b.ts");
    const changes = async () =>
      (
        await createCheckpointHistorySource(db).listCheckpoints(
          sessionId as never,
          { limit: 10 },
        )
      )?.items.map(({ changes: made }) => [
        made?.files_changed,
        made?.additions,
        made?.files.map(({ path }) => path),
        made?.more_files,
      ]);
    expect(await changes()).toEqual([
      [1, 2, ["src/b.ts"], 0],
      [1, 2, ["src/b.ts"], 0],
      [1, 2, ["src/a.ts"], 0],
    ]);
    await deleted(SECOND_TS);
    expect(await changes()).toEqual([
      [1, 2, [], 1],
      [1, 2, [], 1],
      [1, 2, ["src/a.ts"], 0],
    ]);
  });

  test("the name of one that keeps its work from being saved", async () => {
    const block = { kind: "file_type", path: "notes/a.sock" } as const;
    await fixtureSessionThread(db, sessionId);
    for (const revision of [0, 1, 2]) {
      await change(revision, `src/r${revision}.ts`);
    }
    await lay(sql`UPDATE sessions SET checkpoint_pending_reason =
        'publish_failed', checkpoint_pending_cause = ${JSON.stringify(block)}::jsonb
      WHERE id = ${sessionId}::uuid`);
    const shown = async () =>
      (
        await createPostgresSessionReader(db).getSession(
          stage.workspaceId,
          sessionId,
        )
      )?.durability.checkpoint_pending_cause;
    const told = async (stretch: number) => {
      const of = { sessionId, block, pushable: false };
      const failing = { ...of, pointerRevision: stretch, unsavedTurn: null };
      await tellNotSaved(db, { ...failing, tooLarge: false });
      await tellSaveCause(db, failing);
      await tellSavesFailing(db, failing);
      await tellTurnWaitsForSave(db, {
        ...of,
        turnSequence: stretch,
        files: "kept",
      });
      return rowsOf<{ named: boolean }>(
        await db.execute(sql`
          WITH said AS (DELETE FROM slack_outbox
            WHERE session_id = ${sessionId}::uuid AND kind = 'model_notice'
            RETURNING body::text AS body)
          SELECT body LIKE '%a.sock%' AS named FROM said`),
      ).map(({ named }) => named);
    };
    expect(await shown()).toEqual(block);
    expect(await told(1)).toEqual([true, true, true, true]);
    await deleted(THIRD_TS);
    expect(await shown()).toEqual({ ...block, path: null });
    expect(await told(2)).toEqual([false, false, false, false]);
    await deleted(FIRST_TS);
    expect(await shown()).toEqual({ ...block, path: null });
  });

  test("the name of one that a copy brought from a deleted request", async () => {
    await change(0, "src/r0.ts");
    await change(1, "src/r1.ts");
    const copy = randomUUID();
    await copyRow(copy, { from: sessionId, revision: 1 });
    await checkpoint(copy, 1, null, null);
    await deleted(SECOND_TS);
    const named = async (path: string) =>
      (await saveBlockTold(db, copy, { kind: "file_rewritten", path })).path;
    expect(await named("src/r0.ts")).toBe("src/r0.ts");
    expect(await named("src/r1.ts")).toBeNull();
  });

  test("the names of achievements", async () => {
    const { workspaceId, userId, agentId } = stage;
    const of = { id: randomUUID(), workspaceId };
    const [ruleId, typeId, judgmentId] = [of.id, of.id, of.id];
    await db
      .insert(schema.achievementCategories)
      .values({ ...of, name: "Dev", position: 1, createdBy: userId });
    await db.insert(schema.achievementTypes).values({
      ...of,
      key: "file",
      name: "File",
      evidenceKind: "out_file",
      builtin: false,
      createdBy: userId,
    });
    await db.insert(schema.achievementRules).values({
      ...of,
      familyId: ruleId,
      version: 1,
      categoryId: of.id,
      title: "A file",
      typeId,
      definition: "A file.",
      judge: "always",
      createdBy: userId,
    });
    await db.insert(schema.achievementJudgments).values({
      ...of,
      ownerId: workspaceId,
      sessionId,
      trigger: "evidence",
      status: "succeeded",
      nextAttemptAt: new Date(),
      finishedAt: new Date(),
    });
    await db.insert(schema.sessionAchievements).values(
      (
        [
          ["out_file", "out/b.md"],
          ["out_file", "out/c.md"],
          ["github_pull_request", "out/both.md"],
        ] as const
      ).map(([evidenceKind, title]) => ({
        id: randomUUID(),
        workspaceId,
        ownerId: workspaceId,
        sessionId,
        agentId,
        ruleId,
        ruleFamilyId: ruleId,
        typeId,
        title,
        link: "x",
        evidenceKind,
        evidenceId: title,
        payload: { path: title },
        judge: "always" as const,
        judgmentId,
        reviewState: "needs_review" as const,
      })),
    );
    const viewer = { userId, apiKeyId: null, agentIds: [agentId] };
    const listed = async () =>
      (
        await createPostgresAchievementJudgments(db).list(
          workspaceId,
          sessionId,
          viewer,
        )
      )?.items;
    const names = async () => [
      (await listed())?.map(({ title }) => title).sort(),
      (
        await createPostgresUsageReader(db).usageAchievements(
          { kind: "agent", ownerId: workspaceId, agentId },
          {
            period: {
              since: new Date(Date.now() - 60 * 60_000),
              until: new Date(Date.now() + 60 * 60_000),
            },
            recentLimit: 10,
            ownerId: workspaceId,
            viewer,
          },
        )
      ).recent
        .map(({ title }) => title)
        .sort(),
    ];
    const all = ["out/b.md", "out/both.md", "out/c.md"];
    expect(await names()).toEqual([all, all]);
    await deleted(SECOND_TS);
    const left = [null, "out/both.md", "out/c.md"] as string[];
    expect(await names()).toEqual([left, left]);
    expect(JSON.stringify(await listed())).not.toContain("out/b.md");

    // Nor does the answer to a review of it.
    const unnamed = (await listed())?.find(({ title }) => title === null);
    const reviewed = await createPostgresAchievementJudgments(db).review({
      actor: { workspaceId, userId, principal: { ownerId: workspaceId } },
      achievementId: unnamed?.id ?? "",
      action: "confirm",
      note: null,
      receiptId: randomUUID(),
    });
    expect(reviewed).toMatchObject({
      outcome: "reviewed",
      achievement: { title: null, evidence_id: null, payload: null },
    });
  });

  test("a direct message, and a task opened from it", async () => {
    const [stands, gone] = [randomUUID(), randomUUID()];
    for (const [id, ts] of [
      [stands, FIRST_TS],
      [gone, SECOND_TS],
    ] as const) {
      await lay(sql`
        INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
          seq, requester_kind, requester_id, slack_team_id, slack_channel_id,
          slack_ts, client_message_id, slack_mirror, body)
        VALUES (${id}::uuid, ${stage.workspaceId}::uuid,
          ${randomUUID()}::uuid, ${stage.topicId}::uuid,
          ${id === gone ? 902 : 901}, 'user', ${stage.userId}, ${SLACK_TEAM},
          ${SLACK_CHANNEL}, ${ts}, ${id}, 'pending', 'x')`);
      await uploaded({ input: id });
    }
    await lay(sql`
      INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
        deleted_at)
      VALUES (${stage.workspaceId}::uuid, ${SLACK_TEAM}, ${SLACK_CHANNEL},
        ${SECOND_TS}, now())`);
    expect([...(await filesOfInputs(db, [stands, gone])).keys()]).toEqual([
      stands,
    ]);
    expect(await untakenFilesOf(db, [stands, gone])).toHaveLength(1);
  });
});

describe("the judgment itself", () => {
  const turn = (sequence: number, link = {}) => ({
    sequence,
    known: true,
    asked: null,
    prepended: null,
    told: [],
    quoted: null,
    quotable: true,
    ...link,
  });

  test("goes on through turns that took another's request up", () => {
    const turns = [
      turn(1),
      turn(2),
      turn(3),
      turn(4, { told: [2] }),
      turn(5, { prepended: 4 }),
      turn(6, { asked: 5 }),
      turn(7),
    ];
    expect([...turnsOfDeleted(turns, new Set([2]))].sort()).toEqual([
      2, 4, 5, 6,
    ]);
    expect([...turnsOfDeleted(turns, new Set())]).toEqual([]);
  });

  test.each<[string, boolean | null, number, number[]]>([
    ["any of it a person asked for", true, 4, [2, 5]],
    ["one of the platform's as its last", false, 2, [2, 5]],
    ["not one of the platform's before its last", false, 4, [2]],
    ["nor one that never ran", null, 2, [2]],
  ])(
    "of unsaved work a turn is told of, what goes is: %s",
    (_name, quotable, through, expected) => {
      const turns = [
        turn(1),
        turn(2, { quotable }),
        turn(3),
        turn(4),
        turn(5, { quoted: { after: 1, through } }),
        turn(6, { quoted: { after: 2, through: 5 }, quotable: false }),
      ];
      const found = turnsOfDeleted(turns.slice(0, 5), new Set([2]));
      expect([...found].sort()).toEqual(expected);
      // The range ends at a turn that went itself.
      expect(turnsOfDeleted(turns, new Set([2])).has(6)).toBe(
        expected.includes(5),
      );
    },
  );

  test("a later request of the giver's takes what is not known", () => {
    const turns = [turn(1), turn(2, { known: false }), turn(3)];
    expect([...turnsOfDeleted(turns, new Set())]).toEqual([]);
    expect([...turnsOfDeleted(turns, new Set(), true)]).toEqual([2]);
  });

  test("a revision holds the turns since the one before it", () => {
    const revisions = [
      { revision: 0, turn: 1 },
      { revision: 1, turn: 4 },
      { revision: 2, turn: 5 },
      { revision: 3, turn: null },
    ];
    const marked = (turns: number[]) =>
      revisionsOfTurns(revisions, new Set(turns)).map((one) => one.revision);
    expect(marked([3])).toEqual([1]);
    expect(marked([5])).toEqual([2]);
    expect(marked([9])).toEqual([3]);
  });

  /** A session whose turns were each asked by the message named. */
  const asked = (places: string[], over = {}): SessionRequests => ({
    id: "s",
    workspaceId: "w",
    turns: places.map((place, index) => ({
      ...turn(index + 1),
      places: [place],
      alone: index === 0,
    })),
    emptied: false,
    origins: [],
    uploads: [],
    handed: null,
    copied: null,
    ...over,
  });
  const second = (place: string) => place === "second";

  test("a copy's file goes by the revision of the session that wrote it", () => {
    const from = asked(["first", "second"]);
    const copy = asked([], { id: "c", copied: { from, through: 1 } });
    const again = asked([], { id: "d", copied: { from: copy, through: 1 } });
    // Nothing says what the copies took.
    const held = heldOutputs(
      again,
      second,
      new Map([
        [
          "s",
          [0, 1].map((revision) => ({
            revision,
            turn: revision + 1,
            outputs: [],
            files: 0,
          })),
        ],
      ]),
    );
    const at = (revision: number) => ({
      key: `sessions/s/checkpoints/0000000001/fork/0000000001/fork/000000000${revision}/a/b`,
    });
    expect(outputWithheld(held, "out/a", at(0))).toBeNull();
    expect(outputWithheld(held, "out/a", at(1))).toBe("copied_request");
  });

  test("a copy gives what it took of another request, and what it made since", () => {
    const from = asked(["first", "second"]);
    const copy = asked(["own"], { id: "c", copied: { from, through: 1 } });
    const made = (
      revision: number,
      turn: number | null,
      paths: string[] | null,
    ) => ({ revision, turn, outputs: paths && outputs(paths), files: 0 });
    const held = (second_: string[] | null) =>
      heldOutputs(
        copy,
        second,
        new Map([
          ["s", [made(0, 1, ["out/a=same"]), made(1, 2, second_)]],
          [
            "c",
            [
              made(1, null, ["out/a=same", "out/b=same"]),
              made(2, 1, ["out/c=same"]),
            ],
          ],
        ]),
      );
    const why = (of: ReturnType<typeof held>) =>
      ["out/a", "out/b", "out/c"].map((path) => outputWithheld(of, path));
    // The same words in both files: under a third name they may be either's.
    expect(why(held(["out/b=same"]))).toEqual([null, "copied_request", null]);
    // Which files the deleted one wrote is not known, but which were taken.
    expect(why(held(null))).toEqual(["copied_request", "copied_request", null]);
  });

  test("one handed over before a deleted request changed it is given", () => {
    const held = heldOutputs(
      asked(["first", "other", "second", "last"]),
      second,
      new Map([
        [
          "s",
          [{ revision: 2, turn: 3, outputs: outputs(["out/a"]), files: 0 }],
        ],
      ]),
    );
    // The revision may hold any turn since the one before it: the first.
    expect(held.paths.get("out/a")?.[0]?.since).toBe(1);
    const later = heldOutputs(
      asked(["first", "other", "second", "last"]),
      second,
      new Map([
        [
          "s",
          [
            { revision: 1, turn: 2, outputs: [], files: 0 },
            { revision: 2, turn: 3, outputs: outputs(["out/a"]), files: 0 },
          ],
        ],
      ]),
    );
    expect(outputWithheld(later, "out/a", { turn: 2 })).toBeNull();
    expect(outputWithheld(later, "out/a", { turn: 4 })).toBe("later_request");
    expect(outputWithheld(later, "out/a")).toBe("later_request");
  });
});
