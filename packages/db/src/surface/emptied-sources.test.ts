// What a session keeps of files whose origin nothing says any more, and of
// files that were attached to a message: through an upgrade, an emptied
// source and a second try at emptying it.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { ChangedOutput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionUnitOfWork,
  createWithheldFilesReader,
} from "../index.ts";
import { MIGRATIONS_FOLDER } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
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
import { keepFileOrigins } from "./file-origins.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { recordSlackPostAuthors } from "./slack-post-authors.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";

let client: PGlite;
let db: Database;
let stage: SlackAcceptanceStage;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  stage = await slackAcceptanceStage(db);
});

/** Rows laid down as they are, whatever they stand on. */
async function lay(statement: SQL) {
  await client.exec("SET session_replication_role = replica");
  try {
    await db.execute(statement);
  } finally {
    await client.exec("SET session_replication_role = origin");
  }
}

/** A session asked by three messages of its thread. */
async function asked() {
  const work = createPostgresSessionUnitOfWork(db);
  const made = await work.acceptInputAtomic(slackStart(stage));
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const id = made.response.session_id;
  await work.appendInputAtomic(slackReply(stage, id));
  await work.appendInputAtomic(
    slackReply(stage, id, {
      idempotencyKey: "third",
      origin: slackOriginAt(THIRD_TS, {
        topic: { topicId: stage.topicId, engagement: "bound" },
      }),
    }),
  );
  return id;
}

/** A session's row alone: a copy of another when told. */
async function sessionLike(
  id: string,
  from?: { id: string; revision: number },
) {
  const made = randomUUID();
  await lay(sql`
    INSERT INTO sessions SELECT (jsonb_populate_record(s, jsonb_build_object(
      'id', ${made}::text,
      'forked_from_session_id', ${from?.id ?? null}::text,
      'forked_from_revision', ${from?.revision ?? null}::int))).*
    FROM sessions s WHERE s.id = ${id}::uuid`);
  return made;
}

/** `path=content`, or a path nothing is said of. */
const outputs = (paths: readonly string[]): ChangedOutput[] =>
  paths.map((one) => {
    const [path = "", content] = one.split("=");
    return { path, sha256: content ?? null };
  });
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
      ${paths && JSON.stringify(outputs(paths))}::jsonb, 0, 0, 0)`);

const turnOf = (
  id: string,
  sequence: number,
  channel: string | null,
  sources: object | null = null,
) =>
  lay(sql`
    INSERT INTO turns (session_id, sequence, message, status, channel, sources)
    VALUES (${id}::uuid, ${sequence}, 'x', 'completed', ${channel},
      ${sources && JSON.stringify(sources)}::jsonb)`);

const handed = (from: string, turn: number, to: string) =>
  lay(sql`
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
      asked_by_user_id, person_wrote_at, state, receiver_session_id, opened_at)
    VALUES (${randomUUID()}::uuid, ${stage.workspaceId}::uuid,
      ${randomUUID()}::uuid, ${randomUUID()}::uuid, ${from}::uuid, ${turn},
      ${to}, ${stage.userId}::uuid, now(), 'working', ${to}::uuid, now())`);

/** The rows a purge takes; what it keeps elsewhere is not written here. */
async function emptied(id: string) {
  await lay(sql`DELETE FROM checkpoints WHERE session_id = ${id}::uuid`);
  await lay(sql`
    UPDATE turns SET slack_message = NULL, sources = CASE
      WHEN sources IS NOT NULL
      THEN '{"direct":[],"inherited":[],"overflow":true}'::jsonb END
    WHERE session_id = ${id}::uuid`);
  await seedSessionCleanup(db, {
    sessionId: id,
    workspaceId: stage.workspaceId,
    state: "purged",
  });
}

const deleted = (ts: string) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: stage.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts,
    at: new Date(),
  });

const why = async (
  id: string,
  path: string,
  of?: { key?: string; turn?: number },
) =>
  (await createWithheldFilesReader(db).withheldFiles(id)).output(
    `out/${path}`,
    of,
  );
const at = (id: string, revision: string) => ({
  key: `sessions/${id}/checkpoints/${revision}/o/x`,
});
const BROUGHT = "0000000001/fork/0000000000";
const SINCE = "0000000002";

const MIGRATION = "20261229051054_session_file_origins.sql";

test("[보안] data of before the upgrade: what a copy, and handed work, brought from an emptied session", async () => {
  const source = await asked();
  const copy = await sessionLike(source, { id: source, revision: 0 });
  // Asked on the web alone: no message of it could be deleted.
  const web = await sessionLike(source);
  await turnOf(web, 1, "web");
  const webCopy = await sessionLike(source, { id: web, revision: 0 });
  const receiver = await sessionLike(source);
  await turnOf(receiver, 1, "api");
  const named = await sessionLike(source);
  await turnOf(named, 1, "api", {
    direct: [slackPlaceAt(FIRST_TS)],
    inherited: [],
  });
  await client.exec(`
    DROP TABLE session_file_origins;
    ALTER TABLE checkpoints DROP COLUMN changed_outputs`);
  try {
    for (const [id, revision] of [
      [copy, 1],
      [copy, 2],
      [webCopy, 1],
      [receiver, 0],
      [named, 0],
    ] as const) {
      await lay(sql`
        INSERT INTO checkpoints (session_id, revision, manifest_ref,
          manifest_sha256)
        VALUES (${id}::uuid, ${revision}, 'm', ${"a".repeat(64)})`);
    }
    await handed(source, 1, receiver);
    await handed(source, 1, named);
    await emptied(source);
    await emptied(web);
  } finally {
    const statements = readFileSync(join(MIGRATIONS_FOLDER, MIGRATION), "utf8");
    for (const one of statements.split("--> statement-breakpoint")) {
      await client.exec(one);
    }
  }
  // Copied since, too.
  const late = await sessionLike(source, { id: source, revision: 0 });
  await checkpoint(late, 1, null, ["out/a.md=first"]);

  const brought = async () => [
    await why(copy, "a.md", at(copy, BROUGHT)),
    await why(copy, "a.md"),
    await why(late, "a.md"),
    await why(receiver, "a.md"),
  ];
  const others = async () => [
    // Made after the copy, and copied from what no message asked for.
    await why(copy, "new.md", at(copy, SINCE)),
    await why(webCopy, "a.md", at(webCopy, BROUGHT)),
    // The message it was handed on for is named on its own turn.
    await why(named, "a.md"),
  ];
  expect(await brought()).toEqual(Array(4).fill("source_emptied"));
  expect(await others()).toEqual([null, null, null]);
  const { unnamed, turn } =
    await createWithheldFilesReader(db).withheldFiles(receiver);
  expect([unnamed, turn(1)]).toEqual([[], "source_emptied"]);

  // The deletion of the emptied session writes down that nobody knows.
  await keepFileOrigins(db, source);
  await keepFileOrigins(db, source);
  await keepFileOrigins(db, web);
  expect(await brought()).toEqual(Array(4).fill("source_emptied"));
  expect(await others()).toEqual([null, null, null]);

  await deleted(FIRST_TS);
  expect(await brought()).toEqual(Array(4).fill("source_emptied"));
  expect(await others()).toEqual([null, null, "session_request"]);
}, 60_000);

test("[보안] a copy of an emptied session goes by its lists where it has them", async () => {
  const source = await asked();
  await checkpoint(source, 0, 1, ["out/a.md=first"]);
  const copy = await sessionLike(source, { id: source, revision: 0 });
  await checkpoint(copy, 1, null, ["out/a.md=first"]);
  await turnOf(copy, 1, "web");
  await checkpoint(copy, 2, 1, ["out/moved.md=first", "out/new.md=own"]);
  const unlisted = await sessionLike(source, { id: source, revision: 0 });
  await checkpoint(unlisted, 1, null, null);
  await turnOf(unlisted, 1, "web");
  await checkpoint(unlisted, 2, 1, ["out/new.md=own"]);
  const again = await sessionLike(source, { id: unlisted, revision: 2 });
  await checkpoint(again, 1, null, ["out/a.md=first", "out/new.md=own"]);
  const unlistedAgain = await sessionLike(source, {
    id: unlisted,
    revision: 2,
  });
  await checkpoint(unlistedAgain, 1, null, null);
  await emptied(source);
  const all = async (id: string) =>
    Promise.all(["a.md", "moved.md", "new.md"].map((path) => why(id, path)));
  const GONE = "source_emptied";
  expect(await all(copy)).toEqual([GONE, GONE, null]);
  expect(await all(unlisted)).toEqual([GONE, GONE, null]);
  expect(await all(again)).toEqual([GONE, null, null]);
  expect(await all(unlistedAgain)).toEqual([GONE, GONE, null]);
  const twice = (revision: string) =>
    at(unlistedAgain, `0000000001/fork/${revision}`);
  expect(await why(unlistedAgain, "a.md", twice(BROUGHT))).toBe(GONE);
  expect(await why(unlistedAgain, "a.md", twice("0000000001"))).toBe(GONE);
  expect(await why(unlistedAgain, "a.md", twice(SINCE))).toBeNull();
});

test("[보안] a copy keeps what was not known of its source once that is emptied", async () => {
  const source = await asked();
  await checkpoint(source, 0, 1, []);
  await checkpoint(source, 1, 2, null);
  const copy = await sessionLike(source, { id: source, revision: 1 });
  await checkpoint(copy, 1, null, ["out/a.md=1", "out/b.md=2"]);
  await keepFileOrigins(db, source);
  await emptied(source);
  expect(await why(copy, "b.md")).toBeNull();
  await deleted(SECOND_TS);
  expect(await why(copy, "b.md")).toBe("copied_request");
});

test("[보안] what a first try at emptying wrote down stays through the next", async () => {
  const source = await asked();
  await checkpoint(source, 0, 1, []);
  await checkpoint(source, 1, 2, ["out/b.md=1"]);
  await checkpoint(source, 2, 2, ["out/c.md=2"]);
  const copy = await sessionLike(source, { id: source, revision: 2 });
  await checkpoint(copy, 1, null, ["out/b.md=1", "out/c.md=2"]);
  const receiver = await sessionLike(source);
  await turnOf(receiver, 1, "api");
  await handed(source, 2, receiver);
  await keepFileOrigins(db, source);
  await lay(sql`DELETE FROM checkpoints
    WHERE session_id = ${source}::uuid AND revision = 1`);
  await keepFileOrigins(db, source);
  await emptied(source);
  await keepFileOrigins(db, source);
  const both = async () => [
    await why(copy, "b.md"),
    await why(copy, "c.md"),
    await why(receiver, "x.md"),
  ];
  // Nobody deleted a message, and what each came of is known.
  expect(await both()).toEqual([null, null, null]);
  await deleted(SECOND_TS);
  expect(await both()).toEqual([
    "copied_request",
    "copied_request",
    "session_request",
  ]);
});

/** A session's work, handed on twice. */
async function handedTwice() {
  const first = await asked();
  const [second, third] = [await sessionLike(first), await sessionLike(first)];
  for (const id of [second, third]) await turnOf(id, 1, "api");
  await handed(first, 1, second);
  await handed(second, 1, third);
  return [first, second, third] as const;
}
/** The whole of a deletion: what it writes down, and what it takes. */
async function gone(id: string) {
  await keepFileOrigins(db, id);
  await emptied(id);
  await lay(sql`DELETE FROM message_files WHERE session_id = ${id}::uuid`);
  await lay(sql`DELETE FROM session_file_origins
    WHERE session_id = ${id}::uuid`);
}

test("[보안] work handed on twice, after both before it are emptied", async () => {
  const [first, second, third] = await handedTwice();
  for (const id of [first, second]) {
    await gone(id);
    expect(await why(third, "a.md")).toBeNull();
  }
  await deleted(FIRST_TS);
  expect(await why(third, "a.md")).toBe("session_request");
});

test("[보안] and where nothing was written down as the first was", async () => {
  const [first, second, third] = await handedTwice();
  await emptied(first);
  expect(await why(third, "a.md")).toBe("source_emptied");
  await gone(second);
  expect(await why(third, "a.md")).toBe("source_emptied");
});

test("[보안] work an emptied session handed on opens only where its first turn says that nothing came along", async () => {
  const giver = await asked();
  const direct = [slackPlaceAt(SECOND_TS)];
  const inherited = [slackPlaceAt(FIRST_TS)];
  const receiver = async (
    sources: object | null,
    later?: [channel: string | null, sources: object | null],
  ) => {
    const id = await sessionLike(giver);
    await turnOf(id, 1, "api", sources);
    if (later !== undefined) await turnOf(id, 2, ...later);
    await handed(giver, 2, id);
    return id;
  };
  const alone = await receiver({ direct, inherited: [] }, [
    "api",
    { direct: [slackPlaceAt(THIRD_TS)], inherited: direct },
  ]);
  const cameAlong = await receiver({ direct, inherited });
  const cutShort = await receiver({ direct, inherited: [], overflow: true });
  const unknownLater = await receiver({ direct, inherited: [] }, [null, null]);
  // Its input's row is gone, and with it where the message was.
  const unplaced = await receiver({
    direct: [{ input_id: randomUUID() }],
    inherited: [],
  });
  // From before a turn's sources were stored.
  const unsaid = await receiver(null);
  await lay(sql`
    UPDATE turns SET slack_message = (SELECT slack_message FROM turns
      WHERE session_id = ${giver}::uuid AND sequence = 2)
    WHERE session_id = ${unsaid}::uuid`);
  const others = [cameAlong, cutShort, unknownLater, unplaced, unsaid];
  const all = () => Promise.all(others.map((id) => why(id, "a.md")));
  expect(await why(alone, "a.md")).toBeNull();
  expect(await all()).toEqual(Array(5).fill(null));
  await emptied(giver);
  expect(await why(alone, "a.md")).toBeNull();
  expect(await all()).toEqual(Array(5).fill("source_emptied"));
  await deleted(FIRST_TS);
  expect(await why(alone, "a.md")).toBeNull();
  expect(await all()).toEqual(Array(5).fill("source_emptied"));
});

test.each(["checkpoints", "sources"])(
  "[보안] a session whose %s alone are emptied yet counts as emptied to its copy",
  async (part) => {
    const source = await asked();
    await checkpoint(source, 0, 1, null);
    await lay(sql`UPDATE sessions SET checkpoint_revision = 0
      WHERE id = ${source}::uuid`);
    const copy = await sessionLike(source, { id: source, revision: 0 });
    await checkpoint(copy, 1, null, null);
    await seedSessionCleanup(db, {
      sessionId: source,
      workspaceId: stage.workspaceId,
      state: "purging",
    });
    const brought = () => why(copy, "a.md", at(copy, BROUGHT));
    expect(await brought()).toBeNull();
    await lay(
      part === "checkpoints"
        ? sql`DELETE FROM checkpoints WHERE session_id = ${source}::uuid`
        : sql`
          UPDATE turns SET slack_message = NULL,
            sources = '{"direct":[],"inherited":[],"overflow":true}'::jsonb
          WHERE session_id = ${source}::uuid`,
    );
    expect(await brought()).toBe("source_emptied");
  },
);

test("[보안] a session asked on the web alone counts too once a message it stood on is deleted", async () => {
  const base = await asked();
  const web = await sessionLike(base);
  await turnOf(web, 1, "web");
  const copy = await sessionLike(base, { id: web, revision: 0 });
  await checkpoint(copy, 1, null, null);
  await emptied(web);
  expect(await why(copy, "a.md")).toBeNull();
  await lay(sql`UPDATE sessions SET source_deleted_at = now()
    WHERE id = ${web}::uuid`);
  expect(await why(copy, "a.md")).toBe("source_emptied");
});

test("[보안] a copy without a list goes by what was written down of its source", async () => {
  const source = await asked();
  await checkpoint(source, 0, 1, []);
  await checkpoint(source, 1, 2, ["out/b.md=1"]);
  const copy = await sessionLike(source, { id: source, revision: 1 });
  await checkpoint(copy, 1, null, null);
  await gone(source);
  expect(await why(copy, "b.md")).toBeNull();
  await deleted(SECOND_TS);
  expect(await why(copy, "b.md")).toBe("copied_request");
});

test("[보안] a copy of a copy is told that nobody knows, once the one between is emptied", async () => {
  const first = await asked();
  const second = await sessionLike(first, { id: first, revision: 0 });
  await checkpoint(second, 1, null, null);
  await turnOf(second, 1, "web");
  await emptied(first);
  const third = await sessionLike(first, { id: second, revision: 1 });
  await checkpoint(third, 1, null, null);
  expect(await why(third, "a.md")).toBe("source_emptied");
  await gone(second);
  expect(await why(third, "a.md")).toBe("source_emptied");
});

const postedWith = (ts: string, id: string) =>
  recordSlackPostAuthors(db, stage.workspaceId, [
    {
      place: { teamId: SLACK_TEAM, channelId: SLACK_CHANNEL, ts },
      writer: { kind: "slack_user", id: "U0ASKER" },
      files: [{ id, name: "x" }],
    },
  ]);

/** The Slack file `id` attached to a message, and what was in it. */
async function attached(
  session: string,
  ts: string,
  id: string,
  text: string | null,
) {
  await postedWith(ts, id);
  const files = createPostgresSessionFiles(db);
  expect([...(await files.unnoted(session)).keys()]).toEqual([id]);
  await files.noteGiven(session, { id, sha256: text });
  expect([...(await files.unnoted(session))]).toEqual(
    text === null ? [[id, true]] : [],
  );
}
const uploaded = (session: string, turn: number, text: string, bytes = 3) =>
  lay(sql`
    INSERT INTO message_files (id, workspace_id, user_id, name, bytes, sha256,
      session_id, turn_sequence, position)
    VALUES (${randomUUID().replaceAll("-", "")}, ${stage.workspaceId}::uuid,
      ${stage.userId}::uuid, 'given.csv', ${bytes}, ${text},
      ${session}::uuid, ${turn}, 1)`);

test("[보안] a later request's copy of a file attached to a deleted one goes with it", async () => {
  const id = await asked();
  await attached(id, SECOND_TS, "F2", "attached");
  await attached(id, THIRD_TS, "F3", "both");
  await uploaded(id, 2, "sent");
  await uploaded(id, 2, "both");
  await uploaded(id, 2, "nothing", 0);
  await attached(id, SECOND_TS, "F1", "made before");
  await checkpoint(id, 0, 1, ["out/before.md=made before"]);
  await checkpoint(id, 1, 2, []);
  await checkpoint(id, 2, 3, [
    "out/copy.md=attached",
    "out/sent.md=sent",
    "out/both.md=both",
    "out/empty.md=nothing",
    "out/edited.md=changed",
  ]);
  await checkpoint(id, 3, 3, ["out/moved.md=sent"]);
  const copy = await sessionLike(id, { id, revision: 1 });
  await checkpoint(copy, 1, null, []);
  await turnOf(copy, 1, "web");
  await checkpoint(copy, 2, 1, [
    "out/sent.md=sent",
    "out/both.md=both",
    "out/edited.md=changed",
  ]);
  const names = ["copy", "sent", "moved", "before", "both", "empty", "edited"];
  const all = (of: string, some = names) =>
    Promise.all(some.map((name) => why(of, `${name}.md`)));
  expect(await all(id)).toEqual(Array(7).fill(null));
  await deleted(SECOND_TS);
  const L = "later_request";
  // What was there before the message is not of it, and what the third
  // message brought too is that one's.
  expect(await all(id)).toEqual([L, L, L, null, null, null, null]);
  const inCopy = () => all(copy, ["sent", "both", "edited"]);
  expect(await inCopy()).toEqual([L, null, null]);
  await deleted(THIRD_TS);
  expect((await all(id))[4]).toBe(L);
  expect(await inCopy()).toEqual([L, L, null]);
});

test("[보안] and in a copy of the session, once that is emptied", async () => {
  const id = await asked();
  await attached(id, SECOND_TS, "F2", "attached");
  await attached(id, SECOND_TS, "F4", "both");
  await attached(id, THIRD_TS, "F3", "both");
  await uploaded(id, 2, "sent");
  await checkpoint(id, 0, 3, []);
  const copy = await sessionLike(id, { id, revision: 0 });
  await checkpoint(copy, 1, null, []);
  await turnOf(copy, 1, "web");
  await checkpoint(copy, 2, 1, [
    "out/copy.md=attached",
    "out/sent.md=sent",
    "out/both.md=both",
    "out/own.md=own",
  ]);
  await gone(id);
  const all = () =>
    Promise.all(
      ["copy", "sent", "both", "own"].map((name) => why(copy, `${name}.md`)),
    );
  expect(await all()).toEqual([null, null, null, null]);
  await deleted(SECOND_TS);
  const L = "later_request";
  expect(await all()).toEqual([L, L, null, null]);
  await deleted(THIRD_TS);
  expect(await all()).toEqual([L, L, L, null]);
});

describe("[보안] of a file attached to a deleted message whose content is not known", () => {
  const L = "later_request";
  /** The third turn writes a copy of who knows what, and more. */
  async function wrote() {
    const id = await asked();
    await attached(id, THIRD_TS, "F3", "third");
    await attached(id, SECOND_TS, "F2", null);
    await checkpoint(id, 0, 1, ["out/before.md=before"]);
    await checkpoint(id, 1, 2, []);
    await checkpoint(id, 2, 3, [
      "out/some.md=some",
      "out/unsaid.md",
      "out/third.md=third",
      "out/again.md=before",
    ]);
    const names = ["before", "some", "unsaid", "third", "again"];
    const all = () => Promise.all(names.map((name) => why(id, `${name}.md`)));
    expect(await all()).toEqual(Array(5).fill(null));
    return { id, all };
  }

  test("all written since goes that is not known to be another's", async () => {
    const { id, all } = await wrote();
    await deleted(SECOND_TS);
    expect(await all()).toEqual([null, L, L, null, null]);
    // Nothing says what this one wrote over.
    await checkpoint(id, 3, 3, null);
    expect((await all())[0]).toBe(L);
  });

  test("all written since the first of two such files goes", async () => {
    const FOURTH_TS = "1792800000.000400";
    const id = await asked();
    await createPostgresSessionUnitOfWork(db).appendInputAtomic(
      slackReply(stage, id, {
        idempotencyKey: "fourth",
        origin: slackOriginAt(FOURTH_TS, {
          topic: { topicId: stage.topicId, engagement: "bound" },
        }),
      }),
    );
    await attached(id, SECOND_TS, "F2", null);
    await postedWith(FOURTH_TS, "F4");
    await createPostgresSessionFiles(db).noteGiven(id, {
      id: "F4",
      sha256: null,
    });
    await checkpoint(id, 0, 1, []);
    await checkpoint(id, 1, 2, []);
    await checkpoint(id, 2, 3, ["out/a.md=some"]);
    expect(await why(id, "a.md")).toBeNull();
    await deleted(SECOND_TS);
    expect(await why(id, "a.md")).toBe(L);
    await deleted(FOURTH_TS);
    expect(await why(id, "a.md")).toBe(L);
  });

  test("all of a save that names nothing goes, and nothing saved before", async () => {
    const id = await asked();
    await attached(id, SECOND_TS, "F2", null);
    await checkpoint(id, 0, 1, ["out/a.md=before"]);
    await checkpoint(id, 1, 2, []);
    await checkpoint(id, 2, 3, null);
    const of = (revision: number) =>
      why(id, "a.md", { key: `s/checkpoints/${revision}/out/a.md` });
    expect([await of(0), await of(2)]).toEqual([null, null]);
    await deleted(SECOND_TS);
    expect([await of(0), await of(2)]).toEqual([null, L]);
  });

  test("a copy of the session keeps that, once it is emptied too", async () => {
    const { id } = await wrote();
    const copy = await sessionLike(id, { id, revision: 1 });
    await checkpoint(copy, 1, null, []);
    await turnOf(copy, 1, "web");
    await checkpoint(copy, 2, 1, ["out/some.md=some"]);
    expect(await why(copy, "some.md")).toBeNull();
    await deleted(SECOND_TS);
    expect(await why(copy, "some.md")).toBe(L);
    await gone(id);
    expect(await why(copy, "some.md")).toBe(L);
  });

  test("only its copy goes once it is read after all", async () => {
    const { id, all } = await wrote();
    const files = createPostgresSessionFiles(db);
    await files.noteGiven(id, { id: "F2", sha256: "some" });
    expect((await files.unnoted(id)).size).toBe(0);
    await deleted(SECOND_TS);
    expect(await all()).toEqual([null, L, null, null, null]);
  });

  test("nothing goes while another message has the file", async () => {
    const { id, all } = await wrote();
    await attached(id, THIRD_TS, "F2", null);
    await deleted(SECOND_TS);
    expect(await all()).toEqual(Array(5).fill(null));
  });
});

test("a file only read in the thread is noted for no message", async () => {
  const id = await asked();
  await recordSlackPostAuthors(db, stage.workspaceId, [
    {
      place: {
        teamId: SLACK_TEAM,
        channelId: SLACK_CHANNEL,
        ts: "1792800000.000900",
      },
      writer: { kind: "slack_user", id: "U0OTHER" },
      files: [{ id: "F9", name: "x" }],
    },
  ]);
  const files = createPostgresSessionFiles(db);
  expect((await files.unnoted(id)).size).toBe(0);
  await files.noteGiven(id, { id: "F9", sha256: "read" });
  expect(
    rowsOf(
      await db.execute(sql`
        SELECT 1 FROM session_file_origins WHERE session_id = ${id}::uuid`),
    ),
  ).toEqual([]);
});
