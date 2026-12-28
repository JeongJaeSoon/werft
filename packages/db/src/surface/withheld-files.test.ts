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
import type { TurnRecord } from "@werft-ai/platform";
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
import { sentFilesHeld } from "./sent-files-hold.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import {
  outputWithheld,
  revisionsOfTurns,
  turnsOfDeleted,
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

const array = (paths: readonly string[] | null) =>
  paths === null ? sql`NULL` : sql`${`{${paths.join(",")}}`}::text[]`;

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
        AND sequence = ${turn}), ${array(paths)}, 1, 2, 3)`);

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
    turns: [1, 2, 3].filter((turn) => !files.turn(turn)),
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

  test("a message a turn only read takes nothing", async () => {
    const read = "1792800000.000900";
    await lay(sql`
      UPDATE turns SET sources = jsonb_set(sources, '{direct}',
        sources->'direct' || ${JSON.stringify([slackPlaceAt(read)])}::jsonb)
      WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
    await deleted(read);
    expect(await given()).toEqual(EVERYTHING);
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
    expect((await withheld(third)).turn(1)).toBe(false);
    await deleted(SECOND_TS);
    for (const id of [second, third]) {
      expect((await withheld(id)).output("out/a.md")).toBe("session_request");
      expect((await withheld(id)).turn(1)).toBe(true);
    }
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
    expect((await withheld(receiver)).turn(1)).toBe(false);
    await deleted(asked);
    expect((await withheld(receiver)).turn(1)).toBe(true);
  });

  test("a copy of a session emptied since, whose requests nobody knows", async () => {
    const copy = randomUUID();
    await copyRow(copy, { from: sessionId, revision: 2 });
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: stage.workspaceId,
      state: "purged",
    });
    expect((await withheld(copy)).output("out/a.md")).toBeNull();
    await lay(sql`UPDATE sessions SET source_deleted_at = now()
      WHERE id = ${sessionId}::uuid`);
    expect((await withheld(copy)).output("out/a.md")).toBe("copied_request");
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
    expect(second).toEqual({ turn_id: "2" } as never);
    expect(third).toMatchObject({
      files: [file],
      sent_files: [{ path: "out/c.md" }],
    });
    expect(third?.sent_files).toHaveLength(1);
    expect(third && "unsent_files" in third).toBe(false);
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

  test("the names in its checkpoints, which count them still", async () => {
    for (const [revision, path] of [
      [0, "src/a.ts"],
      [1, "src/b.ts"],
      [2, "src/b.ts"],
    ] as const) {
      await lay(sql`
        INSERT INTO checkpoint_file_changes (session_id, revision, position,
          path, additions, deletions, "binary", untracked)
        VALUES (${sessionId}::uuid, ${revision}, 0, ${path}, 2, 3, false,
          false)`);
    }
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
    takenAlongBy: null,
    ...link,
  });

  test("goes on through turns that took another's request up", () => {
    const turns = [
      turn(1),
      turn(2, { takenAlongBy: 4 }),
      turn(3),
      turn(4),
      turn(5, { prepended: 4 }),
      turn(6, { asked: 5 }),
      turn(7),
    ];
    expect([...turnsOfDeleted(turns, new Set([2]))].sort()).toEqual([
      2, 4, 5, 6,
    ]);
    expect([...turnsOfDeleted(turns, new Set())]).toEqual([]);
  });

  test("a later request of the giver's takes what is not known", () => {
    const turns = [turn(1), turn(2, { known: false }), turn(3)];
    expect([...turnsOfDeleted(turns, new Set())]).toEqual([]);
    expect([...turnsOfDeleted(turns, new Set(), true)]).toEqual([2]);
  });

  test("a revision holds the turns since the one before it", () => {
    const revisions = [
      { revision: 0, turn: 1, outputs: [] },
      { revision: 1, turn: 4, outputs: [] },
      { revision: 2, turn: 5, outputs: [] },
      { revision: 3, turn: null, outputs: [] },
    ];
    const marked = (turns: number[]) =>
      revisionsOfTurns(revisions, new Set(turns)).map((one) => one.revision);
    expect(marked([3])).toEqual([1]);
    expect(marked([5])).toEqual([2]);
    expect(marked([9])).toEqual([3]);
  });

  test("a copy's file goes by the revision of the session that wrote it", () => {
    const level = (marked: number[], taken: string[] | null) => ({
      id: "s",
      all: false,
      marked: marked.map((revision) => ({
        revision,
        turn: 2,
        from: 2,
        outputs: null,
      })),
      taken,
    });
    // The first two were copied from; nothing says what the copies took.
    const levels = [level([], null), level([], null), level([1], [])];
    const at = (revision: number) => ({
      key: `sessions/s/checkpoints/0000000001/fork/0000000001/fork/000000000${revision}/a/b`,
    });
    expect(outputWithheld(levels, "out/a", at(0))).toBeNull();
    expect(outputWithheld(levels, "out/a", at(1))).toBe("copied_request");
  });

  test("a copy handed over before a deleted request changed it is given", () => {
    const levels = [
      {
        id: "s",
        all: false,
        marked: [{ revision: 2, turn: 3, from: 3, outputs: ["out/a"] }],
        taken: [],
      },
    ];
    expect(outputWithheld(levels, "out/a", { turn: 2 })).toBeNull();
    expect(outputWithheld(levels, "out/a", { turn: 4 })).toBe("later_request");
    expect(outputWithheld(levels, "out/a")).toBe("later_request");
  });
});
