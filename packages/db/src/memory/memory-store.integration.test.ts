import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
  AgentId,
  AttemptId,
  SessionId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  createMemoryService,
  type DeletionRecordStore,
  deletionRecordKey,
  type MemoryHandedFile,
  type MemoryService,
  type MemoryTurnRef,
  type Principal,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import { createPostgresMemoryStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentOf, memoryScenes } from "../testing/memory-scenes.ts";
import { teamPerson } from "../testing/people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "../testing/spec-pins.ts";

/**
 * Real PostgreSQL: a NUL its text type cannot hold, and a savepoint per file
 * on the server's own transaction. Opt in with QUEUE_DATABASE_URL.
 */
const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

integration("a memory harvest on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let memory: MemoryService;
  let asker: string;
  const workspaceId = randomUUID() as WorkspaceId;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "memory_store" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    memory = createMemoryService(createPostgresMemoryStore(db, "disabled"));
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId}`],
    );
    asker = await teamPerson(db, workspaceId);
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function readWriteTurn() {
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const { rows } = await pool.query<{ agent_id: string }>(
      "SELECT agent_id FROM agent_releases WHERE id = $1",
      [releaseId],
    );
    const agentId = rows[0]?.agent_id as AgentId;
    await pool.query(
      "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
      [agentId],
    );
    const sessionId = randomUUID() as SessionId;
    await pool.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
      [sessionId, workspaceId, releaseId],
    );
    const attemptId = `att_${randomUUID()}` as AttemptId;
    await pool.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
      [attemptId, sessionId],
    );
    // Handed the agent's folder, empty as it is: its turn may hand files in.
    await memory.recordMount(attemptId, []);
    await pool.query(
      "INSERT INTO turns (session_id, sequence, message, status, memory_access, attempt_id, requester_kind, requester_id) VALUES ($1, 1, 'hi', 'completed', 'read_write', $2, 'user', $3)",
      [sessionId, attemptId, asker],
    );
    return { agentId, sessionId, attemptId, turn: 1 };
  }

  const pathsOf = async (agentId: string) =>
    (
      await pool.query<{ path: string }>(
        "SELECT path FROM memory_documents WHERE agent_id = $1 ORDER BY path",
        [agentId],
      )
    ).rows.map((row) => row.path);
  const refusalsOf = async (agentId: string) =>
    (
      await pool.query<{ path: string; reason: string }>(
        "SELECT path, reason FROM memory_harvest_refusals WHERE agent_id = $1 ORDER BY path",
        [agentId],
      )
    ).rows;

  test("a NUL in a body or a path is refused without ending the harvest, and the clean file is kept", async () => {
    const ref = await readWriteTurn();
    const nul = String.fromCharCode(0);
    const result = await memory.harvest(ref, [
      { path: "good.md", body: "- kept\n", baseRevision: null },
      { path: "note.md", body: `a${nul}note\n`, baseRevision: null },
      { path: `bad${nul}.md`, body: "- a note\n", baseRevision: null },
    ]);
    expect(result).toEqual({
      files: [
        { path: `bad${nul}.md`, outcome: "refused", reason: "path" },
        { path: "good.md", outcome: "accepted", revision: 1, body: null },
        { path: "note.md", outcome: "refused", reason: "check_failed" },
      ],
    });
    expect(await pathsOf(ref.agentId)).toEqual(["good.md"]);
    expect(await refusalsOf(ref.agentId)).toEqual([
      { path: "bad%00.md", reason: "path" },
      { path: "note.md", reason: "check_failed" },
    ]);
  });

  test("a path that ends in a lone surrogate keeps its refusal line, the surrogate as U+FFFD", async () => {
    const ref = await readWriteTurn();
    const high = String.fromCharCode(0xd83d);
    const low = String.fromCharCode(0xde00);
    const replaced = String.fromCodePoint(0xfffd);
    const result = await memory.harvest(ref, [
      { path: `notes${high}`, body: "- one\n", baseRevision: null },
      { path: `${low}${low}`, body: "- two\n", baseRevision: null },
      { path: `a${high}.md`, body: "- three\n", baseRevision: null },
    ]);
    // Refused for its path, each with a line of its own: none lost to an
    // insert the database would not take.
    expect(
      "files" in result
        ? result.files.map((file) => file.outcome === "refused" && file.reason)
        : result,
    ).toEqual(["path", "path", "path"]);
    const { rows } = await pool.query<{ path: string; reason: string }>(
      "SELECT path, reason FROM memory_harvest_refusals WHERE agent_id = $1",
      [ref.agentId],
    );
    expect(rows.map((row) => `${row.reason} ${row.path}`).sort()).toEqual(
      [
        `path notes${replaced}`,
        `path ${replaced}${replaced}`,
        `path a${replaced}.md`,
      ].sort(),
    );
  });

  test("a file another database rule refuses is rolled back to its savepoint, and the files around it are kept", async () => {
    const ref = await readWriteTurn();
    await pool.query(`
      CREATE FUNCTION refuse_boom() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.title = 'boom.md' THEN RAISE EXCEPTION 'refused by a rule'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER refuse_boom BEFORE INSERT ON memory_revisions
        FOR EACH ROW EXECUTE FUNCTION refuse_boom();`);
    try {
      expect(
        await memory.harvest(ref, [
          { path: "a.md", body: "- one\n", baseRevision: null },
          { path: "boom.md", body: "- two\n", baseRevision: null },
          { path: "c.md", body: "- three\n", baseRevision: null },
        ]),
      ).toEqual({
        files: [
          { path: "a.md", outcome: "accepted", revision: 1, body: null },
          { path: "boom.md", outcome: "refused", reason: "check_failed" },
          { path: "c.md", outcome: "accepted", revision: 1, body: null },
        ],
      });
    } finally {
      await pool.query(
        "DROP TRIGGER refuse_boom ON memory_revisions; DROP FUNCTION refuse_boom();",
      );
    }
    expect(await pathsOf(ref.agentId)).toEqual(["a.md", "c.md"]);
    expect(await refusalsOf(ref.agentId)).toEqual([
      { path: "boom.md", reason: "check_failed" },
    ]);
  });

  test("three sessions' hand-ins of one file, landing at once and each sent again after the others landed, write no revision more and are answered as they were", async () => {
    const first = await readWriteTurn();
    const { rows } = await pool.query<{ agent_release_id: string }>(
      "SELECT agent_release_id FROM sessions WHERE id = $1",
      [first.sessionId],
    );
    // Three more sessions of the agent, each with its attempt handed the folder.
    const sessions: { sessionId: SessionId; attemptId: AttemptId }[] = [];
    for (let at = 0; at < 3; at++) {
      const sessionId = randomUUID() as SessionId;
      await pool.query(
        `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, 'none', ${sessionPinSqlValues()})`,
        [sessionId, workspaceId, rows[0]?.agent_release_id],
      );
      const attemptId = `att_${randomUUID()}` as AttemptId;
      await pool.query(
        "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
        [attemptId, sessionId],
      );
      await memory.recordMount(attemptId, []);
      sessions.push({ sessionId, attemptId });
    }
    const revisionsOf = async (path: string) =>
      (
        await pool.query<{ revision: number; body: string }>(
          "SELECT r.revision, r.body FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 AND d.path = $2 ORDER BY r.revision",
          [first.agentId, path],
        )
      ).rows;
    const versions = [
      // The first takes the one line out, the second writes three.
      ["# Todo\n", "# Todo\n- TODO\n- TODO\n- TODO\n", "# Todo\n- TODO\n- a\n"],
      [
        "# Todo\n- TODO\n- a1\n",
        "# Todo\n- TODO\n- call ops B\n",
        "# Todo\n- done C\n- call ops C\n",
      ],
      [
        "# Todo\n- done\n",
        "# Todo\n- TODO\n- b\n- b\n",
        "# Todo\n- TODO\n- TODO\n",
      ],
    ];
    // Whichever lands first, each of the three writes a revision of its own.
    await memory.harvest(
      first,
      versions.map((_, round) => ({
        path: `todo-${round}.md`,
        body: "# Todo\n- TODO\n",
        baseRevision: null,
      })),
    );
    for (const [round, bodies] of versions.entries()) {
      const path = `todo-${round}.md`;
      const handed: { turn: MemoryTurnRef; file: MemoryHandedFile }[] = [];
      for (const [at, session] of sessions.entries()) {
        await pool.query(
          "INSERT INTO turns (session_id, sequence, message, status, memory_access, attempt_id, requester_kind, requester_id) VALUES ($1, $2, 'hi', 'completed', 'read_write', $3, 'user', $4)",
          [session.sessionId, round + 1, session.attemptId, asker],
        );
        handed.push({
          turn: { ...session, agentId: first.agentId, turn: round + 1 },
          file: { path, body: bodies[at] as string, baseRevision: 1 },
        });
      }
      const send = () =>
        Promise.all(
          handed.map(({ turn, file }) => memory.harvest(turn, [file])),
        );
      const answers = await send();
      const landed = await revisionsOf(path);
      expect(landed.map((row) => row.revision)).toEqual([1, 2, 3, 4]);
      expect(
        answers
          .map((answer) =>
            "files" in answer && answer.files[0]?.outcome === "accepted"
              ? answer.files[0].revision
              : 0,
          )
          .sort(),
      ).toEqual([2, 3, 4]);
      // Each answer was lost, and each hand-in is sent again.
      expect(await send()).toEqual(answers);
      expect(await send()).toEqual(answers);
      expect(await revisionsOf(path)).toEqual(landed);
    }
  });

  describe("a deletion's record, written while its transaction is open", () => {
    // One for the deletion, one for what runs beside it, one to look on.
    let beside: Pool;
    let besideDb: Database;
    beforeAll(() => {
      beside = new Pool({ connectionString: database.url, max: 4 });
      besideDb = drizzle(beside, { schema }) as unknown as Database;
    });
    afterAll(() => beside.end());

    const put = (path: string, body: string | null, baseRevision?: number) => ({
      path,
      body,
      baseRevision: baseRevision ?? null,
    });
    const stateOf = async (agentId: string, path: string) =>
      (
        await pool.query<{ state: string }>(
          "SELECT state FROM memory_documents WHERE agent_id = $1 AND path = $2",
          [agentId, path],
        )
      ).rows[0]?.state;
    /** Until a statement of this database waits: on `advisory`, or on another's row. */
    async function untilWaiting(event: "advisory" | "transactionid") {
      for (let n = 0; n < 250; n++) {
        const { rows } = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = $1",
          [event],
        );
        if (rows.length > 0) return;
        await Bun.sleep(20);
      }
      throw new Error(`nothing came to wait on ${event}`);
    }

    /** A file, and its deletion stopped where its record is stored and unanswered. */
    async function deleting() {
      const agent = await agentOf({
        memory,
        db,
        workspaceId,
        query: (text, params) =>
          pool.query<Record<string, unknown>>(text, params),
      });
      const session = await agent.session();
      await memory.harvest(await session.turn(), [put("gone.md", "- one\n")]);
      const objects = new Map<string, string>();
      const stored = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      const store: DeletionRecordStore = {
        async write(record) {
          objects.set(deletionRecordKey(record), JSON.stringify(record));
          stored.resolve();
          await answer.promise;
          return "stored";
        },
        list: async () => [...objects.keys()],
        read: async (key) => objects.get(key) as string,
      };
      const deletion = createMemoryService(
        createPostgresMemoryStore(besideDb, store),
      )
        .harvest(await session.turn(), [put("gone.md", null, 1)])
        .then(
          () => "deleted",
          () => "refused",
        );
      await stored.promise;
      const start = () =>
        applyDeletionRecords(besideDb, store, [...objects.keys()], () => {});
      return { agent, answer, deletion, start };
    }

    test.each([
      { answered: true, deletion: "deleted", applied: 0 },
      { answered: false, deletion: "refused", applied: 1 },
    ])(
      "a start that finds the record waits for the deletion, and makes it only if it did not stand: $deletion",
      async (scene) => {
        const { agent, answer, deletion, start } = await deleting();
        const starting = start();
        try {
          await untilWaiting("transactionid");
        } finally {
          if (scene.answered) answer.resolve();
          else answer.reject(new Error("no answer"));
        }
        expect(await deletion).toBe(scene.deletion);
        expect(await starting).toBe(scene.applied);
        expect(await stateOf(agent.agentId, "gone.md")).toBe("deleted");
      },
      30_000,
    );

    test("two starts at once make a deletion once between them", async () => {
      const { agent, answer, deletion, start } = await deleting();
      answer.reject(new Error("no answer"));
      expect(await deletion).toBe("refused");
      const applied = await Promise.all([start(), start()]);
      expect(applied.sort()).toEqual([0, 1]);
      expect(await stateOf(agent.agentId, "gone.md")).toBe("deleted");
    }, 30_000);

    test("while the record is being written, another session's hand-in for the agent waits; a session's start and its folder do not", async () => {
      const { agent, answer, deletion } = await deleting();
      let handIn: Promise<unknown> | undefined;
      try {
        // A session's start reads the folder and marks what it was handed:
        // both answer with the record still unanswered.
        const session = await agent.session();
        expect(
          (await memory.folder(workspaceId, agent.agentId)).map(
            (file) => file.path,
          ),
        ).toEqual(["gone.md"]);
        const turn = await session.turn();
        handIn = memory.harvest(turn, [put("new.md", "- two\n")]);
        handIn.catch(() => {});
        await untilWaiting("advisory");
      } finally {
        answer.resolve();
      }
      expect(await deletion).toBe("deleted");
      expect(await handIn).toMatchObject({
        files: [{ path: "new.md", outcome: "accepted" }],
      });
    }, 30_000);
  });

  describe("a request sent again, and a deletion beside another session's write", () => {
    const userId = randomUUID();
    const person = (): Principal => ({
      ownerId: workspaceId,
      actor: {
        principal: { kind: "user", id: userId },
        userId,
        workspaceId,
        apiKeyId: null,
      },
    });
    beforeAll(async () => {
      await pool.query(
        "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
        [userId, `${userId}@example.invalid`],
      );
    });
    for (const scene of memoryScenes(person)) {
      test(scene.name, async () => {
        expect(
          await scene.run({
            memory,
            db,
            workspaceId,
            query: (text, params) =>
              pool.query<Record<string, unknown>>(text, params),
          }),
        ).toEqual(scene.expected);
      }, 60_000);
    }
  });
});
