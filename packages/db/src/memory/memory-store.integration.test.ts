import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { WorkspaceId } from "@werft-ai/contracts";
import {
  type DeletionRecordStore,
  deletionRecordKey,
  type MemoryHandedFile,
  type MemoryTurnRef,
  type Principal,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { applyDeletionRecords } from "../apply-deletion-records.ts";
import {
  createPostgresAgentStore,
  createPostgresMemoryStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentOf,
  memoryScenes,
  type TeamMemory,
  teamMemory,
} from "../testing/memory-scenes.ts";

/**
 * Real PostgreSQL: a NUL its text type cannot hold, and a savepoint per file
 * on the server's own transaction. Opt in with QUEUE_DATABASE_URL.
 */
const integration = process.env.QUEUE_DATABASE_URL ? describe : describe.skip;

integration("a memory harvest on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let memory: TeamMemory;
  const workspaceId = randomUUID() as WorkspaceId;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "memory_store" });
    pool = new Pool({ connectionString: database.url, max: 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    memory = teamMemory(db, createPostgresMemoryStore(db, "disabled"));
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId}`],
    );
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const newAgent = () =>
    agentOf({
      memory,
      db,
      workspaceId,
      query: (text, params) =>
        pool.query<Record<string, unknown>>(text, params),
    });
  const readWriteTurn = async () => (await (await newAgent()).session()).turn();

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
    const agent = await newAgent();
    const first = await (await agent.session()).turn();
    const sessions = [
      await agent.session(),
      await agent.session(),
      await agent.session(),
    ];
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
        handed.push({
          turn: await session.turn(),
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

  test("four sessions' new files of one name, landing at once and each sent again, are kept as a file for each thing said", async () => {
    const agent = await newAgent();
    const bodies = ["30 days\n", "90 days\n", "60 days\n", "90 days\n"];
    const turns: MemoryTurnRef[] = [];
    for (const _ of bodies) turns.push(await (await agent.session()).turn());
    const send = () =>
      Promise.all(
        turns.map((turn, at) =>
          memory.harvest(turn, [
            { path: "logs.md", body: bodies[at] as string, baseRevision: null },
          ]),
        ),
      );
    const answers = await send();
    expect(await send()).toEqual(answers);
    const { rows } = await pool.query<{ path: string; body: string }>(
      "SELECT d.path, r.body FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 AND d.state = 'active' ORDER BY d.path",
      [agent.agentId],
    );
    expect(rows.map(({ path }) => path)).toEqual([
      "logs-2.md",
      "logs-3.md",
      "logs.md",
    ]);
    expect(rows.map(({ body }) => body).sort()).toEqual([
      "30 days\n",
      "60 days\n",
      "90 days\n",
    ]);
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
      const agent = await newAgent();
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
      const deletion = teamMemory(
        besideDb,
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

    const removing = (agentId: string) => {
      const userId = randomUUID();
      const principal: Principal = {
        ownerId: workspaceId,
        actor: {
          principal: { kind: "user", id: userId },
          userId,
          workspaceId,
          apiKeyId: null,
        },
      };
      return pool
        .query(
          "WITH u AS (INSERT INTO users (id, email, display_name) VALUES ($1, $3, 'owner') RETURNING id) INSERT INTO memberships (workspace_id, user_id, role) SELECT $2, id, 'owner' FROM u",
          [userId, workspaceId, `${userId}@example.invalid`],
        )
        .then(() =>
          createPostgresAgentStore(besideDb).archive({
            principal,
            workspaceId,
            agentId,
            deletedBy: userId,
          }),
        );
    };
    /** The rows that name a file of the agent's. */
    const namesLeft = async (agentId: string, sessionId: string) =>
      (
        await pool.query(
          `SELECT path FROM memory_documents WHERE agent_id = $1
          UNION ALL SELECT path FROM memory_harvest_refusals WHERE agent_id = $1
          UNION ALL SELECT path FROM memory_dropped_paths WHERE session_id = $2
          UNION ALL SELECT m.path FROM memory_mounts m JOIN attempts a ON a.id = m.attempt_id WHERE a.session_id = $2`,
          [agentId, sessionId],
        )
      ).rows;

    test("a hand-in, a mount and dropped paths that wait on the agent's deletion leave no name behind", async () => {
      const agent = await newAgent();
      const session = await agent.session();
      await memory.harvest(await session.turn(), [put("a.md", "- one\n")]);
      const turn = await session.turn();
      const holder = await beside.connect();
      let late: Promise<unknown>[] = [];
      let removal: ReturnType<typeof removing> | undefined;
      try {
        // The deletion holds the memory, and waits here on the agent's row.
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM agents WHERE id = $1 FOR SHARE", [
          agent.agentId,
        ]);
        removal = removing(agent.agentId);
        removal.catch(() => {});
        await untilWaiting("transactionid");
        const store = createPostgresMemoryStore(besideDb, "disabled");
        late = [
          teamMemory(besideDb, store).harvest(turn, [put("b.md", "- two\n")]),
          memory.recordDropped(session.sessionId, { paths: ["c.md"], more: 0 }),
          store.recordMount(turn.attemptId, [], [
            { documentId: randomUUID(), revision: 1, path: "d.md" },
          ] as never),
        ];
        for (const one of late) one.catch(() => {});
        await untilWaiting("advisory");
      } finally {
        await holder.query("COMMIT");
        holder.release();
      }
      expect((await removal)?.outcome).toBe("archived");
      const [handIn] = await Promise.all(late);
      expect(handIn).toHaveProperty("refused");
      expect(await namesLeft(agent.agentId, session.sessionId)).toEqual([]);
    }, 30_000);

    test("the agent's deletion waits for a hand-in under way, and takes what it wrote", async () => {
      const { agent, answer, deletion } = await deleting();
      const removal = removing(agent.agentId);
      removal.catch(() => {});
      try {
        await untilWaiting("advisory");
      } finally {
        answer.resolve();
      }
      expect(await deletion).toBe("deleted");
      expect((await removal).outcome).toBe("archived");
      expect(await stateOf(agent.agentId, "gone.md")).toBeUndefined();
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
