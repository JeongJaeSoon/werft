import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  type AgentId,
  type AttemptId,
  conversationTurnIdSchema,
  conversationTurnScopeSchema,
  type MemoryDocumentId,
  type SessionId,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  createMemoryService,
  type MemoryHandedFile,
  type MemoryService,
  type MemoryStore,
  type MemoryTurnRef,
  type Principal,
  type SessionViewer,
} from "@werft-ai/platform";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { memoryFoldersOf } from "../memory/index.ts";
import { eraseMemoryRevision } from "../memory/memory-store.ts";
import type { Database } from "../queries.ts";
import { conversationTurns } from "../schema.ts";
import { fixtureTeam } from "./fixture-team.ts";
import { teamPerson } from "./people.ts";
import {
  makeFixtureRelease,
  SESSION_PIN_SQL_COLUMNS,
  sessionPinSqlValues,
} from "./spec-pins.ts";

/**
 * The folders of the agent for a session its managing team alone sees, as
 * `teamSession` makes them: it reads both, and writes the team's.
 */
export async function teamFolders(
  db: Database,
  agent: { workspaceId: string; agentId: string },
) {
  const [everyone, team] = await memoryFoldersOf(db, agent, [
    { kind: "everyone" },
    { kind: "team", teamId: await fixtureTeam(db, agent.workspaceId) },
  ]);
  if (everyone === undefined || team === undefined) {
    throw new Error("the agent has no such folders");
  }
  return { read: [everyone.id, team.id], write: team.id };
}

const inTeam = <T extends { path: string }>(file: T): T => ({
  ...file,
  path: `team/${file.path}`,
});

/**
 * The memory service as the turns of a team's session use it: every file is
 * of the team's folder, and is named by its path there alone.
 */
export function teamMemory(db: Database, store: MemoryStore) {
  const service = createMemoryService(store);
  return {
    ...service,
    async harvest(
      ...[turn, files, unread = []]: Parameters<MemoryService["harvest"]>
    ): ReturnType<MemoryService["harvest"]> {
      const result = await service.harvest(
        turn,
        files.map(inTeam),
        // A folder that could not be listed is of no folder.
        unread.map((file) => (file.path === "(turn)" ? file : inTeam(file))),
      );
      return "refused" in result
        ? result
        : {
            files: result.files.map((file) => ({
              ...file,
              path: file.path.replace(/^team\//, ""),
            })),
          };
    },
    /** The files of the team's folder. */
    async folder(workspaceId: WorkspaceId, agentId: AgentId) {
      const { write } = await teamFolders(db, { workspaceId, agentId });
      return store.files([write]);
    },
    /** Marks the attempt handed the team's folders, with these files. */
    async mount(
      agent: { workspaceId: string; agentId: string },
      attemptId: AttemptId,
      files: Parameters<MemoryStore["recordMount"]>[2] = [],
    ) {
      const { read } = await teamFolders(db, agent);
      await store.recordMount(attemptId, read, files);
    },
  };
}

export type TeamMemory = ReturnType<typeof teamMemory>;

/**
 * Where a scene runs: the memory service over a database, and that
 * database's own query, so that one scene runs on PGlite and on PostgreSQL.
 */
export type MemorySceneHarness = {
  memory: TeamMemory;
  db: Database;
  workspaceId: WorkspaceId;
  query(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
};

const put = (
  path: string,
  body: string | null,
  baseRevision: number | null = null,
): MemoryHandedFile => ({ path, body, baseRevision });

/**
 * A new agent with memory on. `session` makes it a session whose one
 * attempt was handed the folder, and whose `turn` is its next turn.
 */
export async function agentOf(h: MemorySceneHarness) {
  const releaseId = await makeFixtureRelease(h.db, {
    workspaceId: h.workspaceId,
  });
  const { rows } = await h.query(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  const agentId = rows[0]?.agent_id as AgentId;
  await h.query(
    "UPDATE agents SET memory_access = 'read_write' WHERE id = $1",
    [agentId],
  );
  const asker = await teamPerson(h.db, h.workspaceId);
  const agent = { workspaceId: h.workspaceId, agentId };
  const folders = await teamFolders(h.db, agent);
  const session = async () => {
    const sessionId = randomUUID() as SessionId;
    await h.query(
      `INSERT INTO sessions (id, owner_id, workspace_id, agent_release_id, created_by_user_id, repository_mode, ${SESSION_PIN_SQL_COLUMNS}) VALUES ($1, $2::text, $2::uuid, $3, $4, 'none', ${sessionPinSqlValues()})`,
      [sessionId, h.workspaceId, releaseId, asker],
    );
    const attemptId = `att_${randomUUID()}` as AttemptId;
    await h.query(
      "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at) VALUES ($1, $2, 'exe', 1, 1, 0, 'running', now())",
      [attemptId, sessionId],
    );
    await h.memory.mount(agent, attemptId);
    let sequence = 0;
    const turn = async (): Promise<MemoryTurnRef> => {
      sequence += 1;
      // Handed the folder as it stands: what it changes is a copy of that.
      await h.query(
        "INSERT INTO memory_mounts (attempt_id, document_id, revision, path) SELECT $1, id, current_revision, path FROM memory_documents WHERE agent_id = $2 AND current_revision IS NOT NULL ON CONFLICT DO NOTHING",
        [attemptId, agentId],
      );
      await h.query(
        "INSERT INTO turns (session_id, sequence, message, status, memory_access, memory_folder_ids, memory_write_folder_id, attempt_id, requester_kind, requester_id) VALUES ($1, $2, 'hi', 'completed', 'read_write', $5, $6, $3, 'user', $4)",
        [sessionId, sequence, attemptId, asker, folders.read, folders.write],
      );
      return { agentId, sessionId, attemptId, turn: sequence };
    };
    return { sessionId, turn };
  };
  /** The file's row and the body of its current revision. */
  const fileNow = async (path: string) => {
    const found = await h.query(
      "SELECT d.id, d.state, d.current_revision, r.body FROM memory_documents d LEFT JOIN memory_revisions r ON r.document_id = d.id AND r.revision = d.current_revision WHERE d.agent_id = $1 AND d.path = $2",
      [agentId, path],
    );
    const row = found.rows[0];
    return row === undefined
      ? null
      : {
          state: row.state,
          revision: row.current_revision,
          body: row.body,
        };
  };
  const documentId = async (path: string) =>
    (
      await h.query(
        "SELECT id FROM memory_documents WHERE agent_id = $1 AND path = $2",
        [agentId, path],
      )
    ).rows[0]?.id as MemoryDocumentId;
  /** Every revision of the file: its number and whether it is held. */
  const revisions = async (path: string) =>
    (
      await h.query(
        "SELECT r.revision, r.scan_status FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 AND d.path = $2 ORDER BY r.revision",
        [agentId, path],
      )
    ).rows.map((row) => `${row.revision} ${row.scan_status}`);
  const refusals = async () =>
    (
      await h.query(
        "SELECT path, reason FROM memory_harvest_refusals WHERE agent_id = $1 ORDER BY path",
        [agentId],
      )
    ).rows.map((row) => `${row.path} ${row.reason}`);
  /** One of the managing team: who is told of the team's files. */
  const viewer: SessionViewer = {
    userId: asker,
    apiKeyId: null,
    agentIds: [agentId],
  };
  return {
    agentId,
    asker,
    viewer,
    session,
    fileNow,
    documentId,
    revisions,
    refusals,
  };
}

/**
 * A turn `userId` asked the agent for that no session answers: in the
 * channel, or in their direct message with it when none is named.
 */
export async function conversationTurnOf(
  db: Database,
  asked: { workspaceId: string; agentId: string; userId: string },
  channel: { teamId: string; channelId: string } | null = null,
) {
  const { workspaceId, agentId, userId } = asked;
  const { id: conversationId } = await createPostgresConversationStore(
    db,
  ).findOrCreateConversation({
    workspaceId,
    agentId,
    ...(channel === null
      ? { kind: "dm", personUserId: userId }
      : { kind: "channel", ...channel }),
  });
  const scope = conversationTurnScopeSchema.parse({
    workspace_id: workspaceId,
    agent_id: agentId,
    conversation_id: conversationId,
    topic_id: randomUUID(),
  });
  const turnId = conversationTurnIdSchema.parse(randomUUID());
  await db.insert(conversationTurns).values({
    id: turnId,
    workspaceId,
    agentId,
    conversationId,
    origin: "m2",
    state: "running",
    requesterKind: "user",
    requesterId: userId,
  });
  return { turnId, scope };
}

/** Every row a harvest could write for the agent, to tell that one wrote none. */
export async function memoryRowsOf(h: MemorySceneHarness, agentId: string) {
  const rows = async (text: string) =>
    JSON.stringify((await h.query(text, [agentId])).rows);
  return [
    await rows(
      "SELECT to_jsonb(d) AS r FROM memory_documents d WHERE d.agent_id = $1 ORDER BY d.path",
    ),
    await rows(
      "SELECT to_jsonb(r) AS r FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 ORDER BY d.path, r.revision",
    ),
    await rows(
      "SELECT to_jsonb(l) AS r FROM memory_index_lines l JOIN memory_documents d ON d.id = l.document_id WHERE d.agent_id = $1 ORDER BY l.line_sha256",
    ),
    await rows(
      "SELECT to_jsonb(f) AS r FROM memory_harvest_refusals f WHERE f.agent_id = $1 ORDER BY f.path, f.body_sha256",
    ),
    await rows(
      "SELECT to_jsonb(a) AS r FROM memory_harvest_answers a JOIN sessions s ON s.id = a.session_id JOIN agent_releases ar ON ar.id = s.agent_release_id WHERE ar.agent_id = $1 ORDER BY a.session_id, a.turn_id, a.request_sha256",
    ),
  ];
}

export type MemoryScene = {
  name: string;
  run(h: MemorySceneHarness): Promise<unknown>;
  expected: unknown;
};

const ONE = "- one\n";
const TWO = "- one\n- two\n";

/**
 * Deletions beside another session's writes, for a topic file and for the
 * index file: a deletion takes out only the revision its session's copy
 * came from, and one sent again is answered as it was.
 */
function deletionScenes(path: string): MemoryScene[] {
  return [
    {
      name: `${path}: a deletion from a copy another session has written over since is not carried out: the file stays as that session left it and is handed to the one that deleted it, once more when sent again; from that revision it is deleted`,
      async run(h) {
        const agent = await agentOf(h);
        const [a, b] = [await agent.session(), await agent.session()];
        await h.memory.harvest(await a.turn(), [put(path, ONE)]);
        const wrote = await h.memory.harvest(await b.turn(), [
          put(path, TWO, 1),
        ]);
        const mine = await a.turn();
        const kept = await h.memory.harvest(mine, [put(path, null, 1)]);
        const again = await h.memory.harvest(mine, [put(path, null, 1)]);
        const stood = await agent.fileNow(path);
        const deleted = await h.memory.harvest(await a.turn(), [
          put(path, null, 2),
        ]);
        return {
          wrote,
          kept,
          again,
          stood,
          deleted,
          after: await agent.fileNow(path),
          refusals: await agent.refusals(),
        };
      },
      expected: {
        wrote: {
          files: [{ path, outcome: "accepted", revision: 2, body: null }],
        },
        kept: {
          files: [{ path, outcome: "accepted", revision: 2, body: TWO }],
        },
        again: {
          files: [{ path, outcome: "accepted", revision: 2, body: TWO }],
        },
        stood: { state: "active", revision: 2, body: TWO },
        deleted: { files: [{ path, outcome: "deleted" }] },
        after: { state: "deleted", revision: 2, body: TWO },
        refusals: [],
      },
    },
    {
      name: `${path}: a deletion whose answer was lost, sent again after another session wrote the file back from its copy of before, is answered deleted as it was, and that session's file stays`,
      async run(h) {
        const agent = await agentOf(h);
        const [a, b] = [await agent.session(), await agent.session()];
        await h.memory.harvest(await a.turn(), [put(path, ONE)]);
        const mine = await a.turn();
        const deleted = await h.memory.harvest(mine, [put(path, null, 1)]);
        const wrote = await h.memory.harvest(await b.turn(), [
          put(path, TWO, 1),
        ]);
        const again = await h.memory.harvest(mine, [put(path, null, 1)]);
        return {
          deleted,
          wrote,
          again,
          stood: await agent.fileNow(path),
          revisions: await agent.revisions(path),
        };
      },
      expected: {
        deleted: { files: [{ path, outcome: "deleted" }] },
        wrote: {
          files: [{ path, outcome: "accepted", revision: 2, body: null }],
        },
        again: { files: [{ path, outcome: "deleted" }] },
        stood: { state: "active", revision: 2, body: TWO },
        revisions: ["1 clean", "2 clean"],
      },
    },
    {
      name: `${path}: a deletion sent again with nobody writing since is answered deleted both times, another session's deletion of it is already so, and the session that deleted it writes it anew in its next turn`,
      async run(h) {
        const agent = await agentOf(h);
        const [a, b] = [await agent.session(), await agent.session()];
        await h.memory.harvest(await a.turn(), [put(path, ONE)]);
        const mine = await a.turn();
        const deleted = await h.memory.harvest(mine, [put(path, null, 1)]);
        const again = await h.memory.harvest(mine, [put(path, null, 1)]);
        const other = await h.memory.harvest(await b.turn(), [
          put(path, null, 1),
        ]);
        const gone = await agent.fileNow(path);
        const anew = await h.memory.harvest(await a.turn(), [
          put(path, "- anew\n"),
        ]);
        return {
          deleted,
          again,
          other,
          gone,
          anew,
          stood: await agent.fileNow(path),
        };
      },
      expected: {
        deleted: { files: [{ path, outcome: "deleted" }] },
        again: { files: [{ path, outcome: "deleted" }] },
        other: { files: [{ path, outcome: "unchanged" }] },
        gone: { state: "deleted", revision: 1, body: ONE },
        // The index file is merged with what it last held, deleted or not;
        // a topic file is written as the session left it.
        anew: {
          files: [
            {
              path,
              outcome: "accepted",
              revision: 2,
              body: path === "MEMORY.md" ? "- one\n- anew\n" : null,
            },
          ],
        },
        stood: {
          state: "active",
          revision: 2,
          body: path === "MEMORY.md" ? "- one\n- anew\n" : "- anew\n",
        },
      },
    },
    {
      name: `${path}: a deletion that names no revision its copy came from is not carried out either`,
      async run(h) {
        const agent = await agentOf(h);
        const a = await agent.session();
        await h.memory.harvest(await a.turn(), [put(path, ONE)]);
        return {
          kept: await h.memory.harvest(await a.turn(), [put(path, null)]),
          stood: await agent.fileNow(path),
        };
      },
      expected: {
        kept: {
          files: [{ path, outcome: "accepted", revision: 1, body: ONE }],
        },
        stood: { state: "active", revision: 1, body: ONE },
      },
    },
  ];
}

const PLAN = "deploys.md";
/**
 * A hand-in answered as already so, sent again after a third session's
 * landed: two sessions made one change, the other landed first, and this
 * one's answer was lost. Merged again it would bring back or double what
 * the third session changed since.
 */
function unchangedScene(
  name: string,
  texts: { base: string; first: string; mine: string; third: string },
): MemoryScene {
  return {
    name,
    async run(h) {
      const agent = await agentOf(h);
      const [a, b, c] = [
        await agent.session(),
        await agent.session(),
        await agent.session(),
      ];
      await h.memory.harvest(await a.turn(), [put(PLAN, texts.base)]);
      await h.memory.harvest(await c.turn(), [put(PLAN, texts.first, 1)]);
      const mine = await a.turn();
      const answered = await h.memory.harvest(mine, [put(PLAN, texts.mine, 1)]);
      await h.memory.harvest(await b.turn(), [put(PLAN, texts.third, 2)]);
      const before = await memoryRowsOf(h, agent.agentId);
      const again = await h.memory.harvest(mine, [put(PLAN, texts.mine, 1)]);
      return {
        answered,
        again,
        wroteNothing:
          JSON.stringify(await memoryRowsOf(h, agent.agentId)) ===
          JSON.stringify(before),
        stood: await agent.fileNow(PLAN),
        revisions: await agent.revisions(PLAN),
      };
    },
    expected: {
      answered: { files: [{ path: PLAN, outcome: "unchanged" }] },
      again: { files: [{ path: PLAN, outcome: "unchanged" }] },
      wroteNothing: true,
      stood: { state: "active", revision: 3, body: texts.third },
      revisions: ["1 clean", "2 clean", "3 clean"],
    },
  };
}

const rewritten = (name: string, lines: number) =>
  Array.from({ length: lines }, (_, at) => `${name}${at.toString(36)}\n`);

/**
 * A file changed too much to be lined up: the later session's is held
 * apart, the folder's is handed to it, and its next change from that is
 * taken.
 */
function apartScene(
  name: string,
  lines: number,
  later: (base: string[]) => string[],
): MemoryScene {
  return {
    name,
    async run(h) {
      const agent = await agentOf(h);
      const [a, b] = [await agent.session(), await agent.session()];
      const base = rewritten("s", lines);
      const first = rewritten("a", lines).join("");
      const mine = later(base).join("");
      await h.memory.harvest(await a.turn(), [put("big.md", base.join(""))]);
      await h.memory.harvest(await a.turn(), [put("big.md", first, 1)]);
      const turn = await b.turn();
      const answer = await h.memory.harvest(turn, [put("big.md", mine, 1)]);
      const file =
        "files" in answer && answer.files[0]?.outcome === "refused"
          ? answer.files[0]
          : undefined;
      const held = await h.query(
        "SELECT r.body, r.author_session_id FROM memory_revisions r WHERE r.document_id = $1 AND r.revision = 3",
        [await agent.documentId("big.md")],
      );
      const stood = await agent.fileNow("big.md");
      const again = await h.memory.harvest(turn, [put("big.md", mine, 1)]);
      // From the file it was handed, the session changes one line.
      const fixed = `a0 fixed\n${first.slice("a0\n".length)}`;
      const next = await h.memory.harvest(await b.turn(), [
        put("big.md", fixed, 2),
      ]);
      return {
        answer: file && {
          ...file,
          current: file.current && {
            revision: file.current.revision,
            isTheFirstSessions: file.current.body === first,
          },
        },
        heldIsTheLaterSessions:
          held.rows[0]?.body === mine &&
          held.rows[0]?.author_session_id === b.sessionId,
        stoodIsTheFirstSessions: stood?.body === first,
        refusals: await agent.refusals(),
        next,
        nowIsTheFix: (await agent.fileNow("big.md"))?.body === fixed,
        revisions: await agent.revisions("big.md"),
        sentAgainIsTheSame: isDeepStrictEqual(again, answer),
      };
    },
    expected: {
      answer: {
        path: "big.md",
        outcome: "refused",
        reason: "size",
        merged: true,
        held: 3,
        current: { revision: 2, isTheFirstSessions: true },
      },
      heldIsTheLaterSessions: true,
      stoodIsTheFirstSessions: true,
      refusals: ["big.md size"],
      next: {
        files: [
          { path: "big.md", outcome: "accepted", revision: 4, body: null },
        ],
      },
      nowIsTheFix: true,
      revisions: ["1 clean", "2 clean", "3 quarantined", "4 clean"],
      sentAgainIsTheSame: true,
    },
  };
}

const K = "key.md";
/** What tells a request sent again from another one: its session, its turn and what it hands in. */
const keyScenes: MemoryScene[] = [
  {
    name: "another session's request that reads the same, in a turn of the same number, is no request sent again: it is judged on its own",
    async run(h) {
      const agent = await agentOf(h);
      const [a, b] = [await agent.session(), await agent.session()];
      return [
        await h.memory.harvest(await a.turn(), [put(K, ONE)]),
        await h.memory.harvest(await b.turn(), [put(K, ONE)]),
      ];
    },
    // The second is handed the revision the folder has: one file says it once.
    expected: [
      { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
      { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
    ],
  },
  {
    name: "a session's next turn handing in what reads the same is no request sent again, and the earlier turn's answer goes as the next one's is kept",
    async run(h) {
      const agent = await agentOf(h);
      const a = await agent.session();
      const answers = [
        await h.memory.harvest(await a.turn(), [put(K, ONE)]),
        await h.memory.harvest(await a.turn(), [put(K, ONE)]),
      ];
      const kept = await h.query(
        "SELECT turn_id FROM memory_harvest_answers WHERE session_id = $1",
        [a.sessionId],
      );
      return { answers, kept: kept.rows.map((row) => Number(row.turn_id)) };
    },
    expected: {
      answers: [
        { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
        { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
      ],
      kept: [2],
    },
  },
  {
    name: "a turn's second hand-in of a file, from the revision its first was answered with, is taken anew",
    async run(h) {
      const agent = await agentOf(h);
      const mine = await (await agent.session()).turn();
      return [
        await h.memory.harvest(mine, [put(K, ONE)]),
        await h.memory.harvest(mine, [put(K, TWO, 1)]),
        await h.memory.harvest(mine, [put(K, ONE)]),
      ];
    },
    expected: [
      { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
      { files: [{ path: K, outcome: "accepted", revision: 2, body: null }] },
      // The first request again: its own answer, not the second's.
      { files: [{ path: K, outcome: "accepted", revision: 1, body: null }] },
    ],
  },
];

/**
 * A request sent again after a person purged its file: nothing of the file
 * is handed back, and the harvest is answered all the same.
 */
function purgeScene(person: () => Principal): MemoryScene {
  return {
    name: "a request sent again after a person purged its files is answered, with nothing of a purged file in the answer",
    async run(h) {
      const agent = await agentOf(h);
      const [a, b] = [await agent.session(), await agent.session()];
      await h.memory.harvest(await a.turn(), [
        put("merged.md", "# Deploys\nFreeze is Friday.\n"),
        put("kept.md", ONE),
        put("clean.md", ONE),
      ]);
      await h.memory.harvest(await b.turn(), [
        put("merged.md", "# Deploys\nFreeze is Thursday.\n", 1),
        put("kept.md", TWO, 1),
      ]);
      const mine = await a.turn();
      const files = [
        put("merged.md", "# Deploys\nFreeze is Wednesday.\n", 1),
        put("kept.md", null, 1),
        put("clean.md", TWO, 1),
      ];
      const answered = await h.memory.harvest(mine, files);
      for (const path of ["merged.md", "kept.md"]) {
        await h.memory.purgeFile({
          principal: person(),
          workspaceId: h.workspaceId,
          agentId: agent.agentId,
          documentId: await agent.documentId(path),
        });
      }
      return { answered, again: await h.memory.harvest(mine, files) };
    },
    expected: {
      answered: {
        files: [
          { path: "clean.md", outcome: "accepted", revision: 2, body: null },
          { path: "kept.md", outcome: "accepted", revision: 2, body: TWO },
          {
            path: "merged.md",
            outcome: "accepted",
            revision: 3,
            body: "# Deploys\nFreeze is Thursday.\nFreeze is Wednesday.\n",
            unmerged: ["Freeze is Wednesday."],
          },
        ],
      },
      again: {
        files: [
          { path: "clean.md", outcome: "accepted", revision: 2, body: null },
          { path: "kept.md", outcome: "unchanged" },
          { path: "merged.md", outcome: "accepted", revision: 3, body: null },
        ],
      },
    },
  };
}

/**
 * A person erasing earlier revisions' text: a request sent again that was
 * answered with them is answered with none of it, a revert to one finds
 * nothing, and the rows keep only their place.
 */
function eraseScene(person: () => Principal): MemoryScene {
  return {
    name: "a request sent again after a person erased the revisions it was answered with is answered with none of their text, and an erased revision is not brought back",
    async run(h) {
      const agent = await agentOf(h);
      const [a, b, c] = [
        await agent.session(),
        await agent.session(),
        await agent.session(),
      ];
      await h.memory.harvest(await a.turn(), [
        put("merged.md", "# Deploys\nFreeze is Friday.\n"),
        put("kept.md", "# Kept\nfirst\n"),
      ]);
      await h.memory.harvest(await b.turn(), [
        put("merged.md", "# Deploys\nFreeze is Thursday.\n", 1),
        put("kept.md", "# Kept\nsecond\n", 1),
      ]);
      const mine = await a.turn();
      const files = [
        put("merged.md", "# Deploys\nFreeze is Wednesday.\n", 1),
        put("kept.md", null, 1),
      ];
      const answered = await h.memory.harvest(mine, files);
      // Another session moves both files on: what a was answered with is
      // an earlier revision of each.
      await h.memory.harvest(await c.turn(), [
        put("merged.md", "# Deploys\nFreeze is Monday.\n", 3),
        put("kept.md", "# Kept\nthird\n", 2),
      ]);
      const erased = [];
      for (const [path, revision] of [
        ["merged.md", 3],
        ["kept.md", 2],
      ] as const) {
        const done = await eraseMemoryRevision(h.db, "disabled", {
          principal: person(),
          workspaceId: h.workspaceId,
          agentId: agent.agentId,
          documentId: await agent.documentId(path),
          revision,
          erasedBy: person().actor?.userId as UserId,
          viewer: agent.viewer,
        });
        erased.push(done.outcome);
      }
      const again = await h.memory.harvest(mine, files);
      const reverted = await h.memory.revertFile({
        principal: person(),
        workspaceId: h.workspaceId,
        agentId: agent.agentId,
        documentId: await agent.documentId("merged.md"),
        revision: 3,
      });
      const { rows } = await h.query(
        "SELECT d.path, r.revision, r.body, r.unmerged FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 AND r.erased_at IS NOT NULL ORDER BY d.path",
        [agent.agentId],
      );
      return { answered, erased, again, reverted, rows };
    },
    expected: {
      answered: {
        files: [
          {
            path: "kept.md",
            outcome: "accepted",
            revision: 2,
            body: "# Kept\nsecond\n",
          },
          {
            path: "merged.md",
            outcome: "accepted",
            revision: 3,
            body: "# Deploys\nFreeze is Thursday.\nFreeze is Wednesday.\n",
            unmerged: ["Freeze is Wednesday."],
          },
        ],
      },
      erased: ["erased", "erased"],
      again: {
        files: [
          { path: "kept.md", outcome: "unchanged" },
          { path: "merged.md", outcome: "accepted", revision: 3, body: null },
        ],
      },
      reverted: { outcome: "not_found" },
      rows: [
        { path: "kept.md", revision: 2, body: "", unmerged: null },
        { path: "merged.md", revision: 3, body: "", unmerged: null },
      ],
    },
  };
}

/**
 * A file handed in from a revision whose text a person erased since has no
 * base to be lined up against: it is held apart beside the folder's file as
 * one changed too much, and the erased text is not merged back in.
 */
function erasedBaseScene(person: () => Principal): MemoryScene {
  return {
    name: "a file handed in from a revision whose text was erased is held apart beside the folder's file, not lined up against an empty base",
    async run(h) {
      const agent = await agentOf(h);
      const [a, b] = [await agent.session(), await agent.session()];
      await h.memory.harvest(await a.turn(), [
        put("plan.md", "# Plan\n- draft\n"),
      ]);
      await h.memory.harvest(await b.turn(), [
        put("plan.md", "# Plan\n- b\n", 1),
      ]);
      await eraseMemoryRevision(h.db, "disabled", {
        principal: person(),
        workspaceId: h.workspaceId,
        agentId: agent.agentId,
        documentId: await agent.documentId("plan.md"),
        revision: 1,
        erasedBy: person().actor?.userId as UserId,
        viewer: agent.viewer,
      });
      const answered = await h.memory.harvest(await a.turn(), [
        put("plan.md", "# Plan\n- a\n", 1),
      ]);
      const { rows } = await h.query(
        "SELECT r.revision, r.scan_status, r.body FROM memory_revisions r JOIN memory_documents d ON d.id = r.document_id WHERE d.agent_id = $1 ORDER BY r.revision",
        [agent.agentId],
      );
      return { answered, rows };
    },
    expected: {
      answered: {
        files: [
          {
            path: "plan.md",
            outcome: "refused",
            reason: "size",
            merged: true,
            held: 3,
            current: { revision: 2, body: "# Plan\n- b\n" },
          },
        ],
      },
      rows: [
        { revision: 1, scan_status: "clean", body: "" },
        { revision: 2, scan_status: "clean", body: "# Plan\n- b\n" },
        { revision: 3, scan_status: "quarantined", body: "# Plan\n- a\n" },
      ],
    },
  };
}

/**
 * The index file is merged with what it last held even when deleted. One
 * that cannot be lined up with a deleted file has nothing in the folder to
 * be held apart from.
 */
const deletedIndexScene: MemoryScene = {
  name: "an index file rewritten whole after another session deleted it is written as its session left it: nothing is held apart from a file the folder does not have",
  async run(h) {
    const agent = await agentOf(h);
    const [a, b] = [await agent.session(), await agent.session()];
    const mine = rewritten("b", 3_000).join("");
    await h.memory.harvest(await a.turn(), [
      put("MEMORY.md", rewritten("s", 3_000).join("")),
    ]);
    // Rewritten and then deleted: the other session's copy is of before both.
    await h.memory.harvest(await a.turn(), [
      put("MEMORY.md", rewritten("a", 3_000).join(""), 1),
    ]);
    await h.memory.harvest(await a.turn(), [put("MEMORY.md", null, 2)]);
    return {
      answer: await h.memory.harvest(await b.turn(), [
        put("MEMORY.md", mine, 1),
      ]),
      nowIsMine: (await agent.fileNow("MEMORY.md"))?.body === mine,
      revisions: await agent.revisions("MEMORY.md"),
      refusals: await agent.refusals(),
    };
  },
  expected: {
    answer: {
      files: [
        { path: "MEMORY.md", outcome: "accepted", revision: 3, body: null },
      ],
    },
    nowIsMine: true,
    revisions: ["1 clean", "2 clean", "3 clean"],
    refusals: [],
  },
};

/** The scenes of a harvest sent again and of a deletion, with what each comes to. */
export function memoryScenes(person: () => Principal): MemoryScene[] {
  return [
    ...deletionScenes("notes.md"),
    ...deletionScenes("MEMORY.md"),
    unchangedScene(
      "a hand-in answered as already so and sent again after another session rewrote the line is answered so again and writes nothing",
      {
        base: "# Plan\n- deploy Thursday\n",
        first: "# Plan\n- deploy Friday\n",
        mine: "# Plan\n- deploy Friday\n",
        third: "# Plan\n- deploy Monday\n",
      },
    ),
    unchangedScene(
      "a hand-in answered as already so and sent again after another session took the line out is answered so again and writes nothing",
      {
        base: "# Plan\n- deploy Thursday\n",
        first: "# Plan\n- deploy Friday\n",
        mine: "# Plan\n- deploy Friday\n",
        third: "# Plan\n",
      },
    ),
    unchangedScene(
      "a hand-in answered as already so and sent again after another session put back the line both had taken out is answered so again and writes nothing",
      {
        base: "# Plan\n- TODO\n",
        first: "# Plan\n",
        mine: "# Plan\n",
        third: "# Plan\n- TODO\n",
      },
    ),
    unchangedScene(
      "a hand-in answered as already so and sent again after another session moved the line up is answered so again and writes nothing",
      {
        base: "# Plan\n- a\n- deploy Thursday\n",
        first: "# Plan\n- a\n- deploy Friday\n",
        mine: "# Plan\n- a\n- deploy Friday\n",
        third: "# Plan\n- deploy Friday\n- a\n",
      },
    ),
    unchangedScene(
      "a hand-in answered as already so and sent again after another session took out the line this one's change was a part of the first's is answered so again and writes nothing",
      {
        base: "# Plan\n- deploy Thursday\n- owner ops\n",
        first: "# Plan\n- deploy Friday\n- owner sre\n",
        mine: "# Plan\n- deploy Friday\n- owner ops\n",
        third: "# Plan\n- owner sre\n",
      },
    ),
    apartScene(
      "two sessions that each rewrote every line of a 3,000-line file are not merged: the later one's file is held apart as a revision, the folder keeps the first's and hands it over, and the later session's change of one line of that is taken",
      3_000,
      (base) => rewritten("b", base.length),
    ),
    apartScene(
      "one session that rewrote every line of a 1,155-line file leaves another's change of one line held apart once; from the file it is handed, its next change of one line is taken",
      1_155,
      (base) => ["s0x\n", ...base.slice(1)],
    ),
    deletedIndexScene,
    ...keyScenes,
    purgeScene(person),
    eraseScene(person),
    erasedBaseScene(person),
  ];
}
