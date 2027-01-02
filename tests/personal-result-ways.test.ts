// [Security] Every way what a personal session attached to a thread found out,
// on its person's own accounts, could reach somebody else. The session is
// theirs alone (`shareScope: "private"`); one way leads into the thread, the
// post they agreed to. A new outbox kind, tool of a built-in server, or reader
// of what a session said is red here until it is listed with what decides it.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { werftMcpParts } from "../apps/control-host/src/api/routes/extensions/builtin/werft-mcp.ts";
import { GITHUB_MCP_FIXED_TOOLS } from "../packages/contracts/src/action/github-mcp.ts";
import { scopesForRole } from "../packages/contracts/src/index.ts";
import { createPostgresSessionShareStore } from "../packages/db/src/access-control/session-shares.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import { createPostgresSlackOutboxStore } from "../packages/db/src/surface/slack-outbox.ts";
import { createPostgresSentFiles } from "../packages/db/src/surface/slack-sent-files.ts";
import { createPostgresThreadFiles } from "../packages/db/src/surface/thread-files.ts";
import {
  type Caller,
  callerFor,
} from "../packages/platform/src/access-control/index.ts";
import { ownAccountMode } from "../packages/platform/src/access-control/use/mcp-connection-rules.ts";
import {
  type MemoryAudience,
  memoryFoldersFor,
} from "../packages/platform/src/access-control/use/memory-rules.ts";
import {
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceOutboxKind,
} from "../packages/platform/src/ports/surface-outbox-store.ts";
import { sessionAddressAskPart } from "../packages/platform/src/sessions/address-ask-part.ts";
import { findWorkPart } from "../packages/platform/src/sessions/find-work-part.ts";
import { createSessionOutputService } from "../packages/platform/src/sessions/output-service.ts";
import { sessionStatusPart } from "../packages/platform/src/sessions/status-part.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

/** To the thread, once its person agreed to the very text (`post_to_thread`). */
const POSTED = "posted";
/** To its person alone, in the thread it is attached to. */
const OWNER = "owner";
/** A line that names the session goes nowhere: the session has no link. */
const NO_LINK = "no link";
/** To one person's direct message, judged as it goes on whether they see the session. */
const WHO_SEES = "who sees the session";
/** The table refuses one that names a session. */
const NO_SESSION = "names no session";

const OUTBOX_WAYS: Record<SurfaceOutboxKind, string> = {
  thread_post: POSTED,
  notice: OWNER,
  approval_dm: WHO_SEES,
  // The answer, the progress line, the approval or question card.
  reply: NO_LINK,
  progress: NO_LINK,
  input_notice: NO_LINK,
  // What a person wrote on the web, shown in the thread.
  instruction: NO_LINK,
  input_mirror: NO_LINK,
  // Notices of a turn or a session.
  failure_notice: NO_LINK,
  action_notice: NO_LINK,
  model_notice: NO_LINK,
  budget_notice: NO_LINK,
  finish_dm: NO_LINK,
  reaction: NO_LINK,
  // What says nothing of a session's work, and does not go if it named one.
  welcome: NO_LINK,
  channel_notice: NO_LINK,
  emergency_stop_notice: NO_LINK,
  routine_notice: NO_LINK,
  publish_notice: NO_LINK,
  publish_dm: NO_LINK,
  channel_scope_notice: NO_LINK,
  agent_admin_dm: NO_LINK,
  listen_change: NO_LINK,
  look_around_post: NO_LINK,
  look_around_proposal: NO_LINK,
  // What the conversation itself says, which is handed only what was posted.
  conversation_reply: NO_SESSION,
  task_proposal: NO_SESSION,
  routine_proposal: NO_SESSION,
  channel_introduction: NO_SESSION,
  // Of work handed on, which a session attached to a thread hands none.
  handoff_line: NO_LINK,
  // Files go under an answer of the session.
  file_post: NO_LINK,
};

const TOOL_WAYS: Record<string, string> = {
  post_to_thread:
    "its person is shown the very text first and posts it, at every call",
  update_progress:
    "the session's own progress, whose line has no link to go by",
  report_repository_commands:
    "commands of the repository, seen by who may open its settings",
  propose_task: "a look-around run alone has it",
  wait_for: "a wait of the session, seen by who sees the session",
  set_follow_up: "a wait of the session, seen by who sees the session",
  needs_own_account: "a turn answering in a channel alone has it",
  needs_connection:
    "names a server of the agent's, told to its person alone; carries no result",
  offer_address_request:
    "the person who asked alone is shown the text, and sends it by pressing",
  move_to_code_channel: "a session answering in a channel alone has it",
  send_files:
    "to the console, seen by who sees the session; to a thread with a link to it alone",
  draft_routine: "the person's own routines, which nobody else reads",
  reschedule_routine: "the person's own routines, which nobody else reads",
  pause_routine: "the person's own routines, which nobody else reads",
  // Only what the call answers the session itself.
  list_routines: "reads",
  search_docs: "reads",
  get_status: "reads",
  find_work: "reads",
  document_place: "reads",
  read_skill: "reads",
  people_in_thread: "reads",
  read_web_page: "reads",
  read_web_page_confirmed: "reads",
  thread_files: "reads",
  open_thread_file: "reads",
};

/**
 * To whoever reads the repository, by the agent's GitHub settings and once
 * the engine's auto mode lets the call through: an attached session's claim
 * trusts none of these tools. `git push` goes the same way.
 */
const REPOSITORY = "who reads the repository";

const GITHUB_WAYS: Record<string, string> = {
  open_pull_request: REPOSITORY,
  update_pull_request: REPOSITORY,
  comment_pull_request: REPOSITORY,
  answer_comment: REPOSITORY,
  close_other_pull_request: REPOSITORY,
  merge_pull_request: REPOSITORY,
  dispatch_workflow: REPOSITORY,
  rerun_workflow: REPOSITORY,
  read_ci_log: "reads",
  read_merge_status: "reads",
  submit_review: REPOSITORY,
  list_repositories: "reads",
  attach_repository: "reads",
};

/** Read for whoever may see the session: the web, the list, search, a wait's page. */
const SEEN = "who sees the session";
/** Read to run or settle the session itself, and given to nobody. */
const ITSELF = "the session itself";
/** Its codes, times or counts, with none of its words. */
const FIGURES = "no words";

const READER_WAYS: Record<string, string> = {
  "checkpoints/checkpoint-store.ts": ITSELF,
  "conversations/dm-talk-reads.ts": SEEN,
  // The threads its person sees, told to that person's DM.
  "conversations/talk-messages.ts": SEEN,
  "handoffs/handoff-ends.ts": "the session that handed the work over",
  "conversations/find-work.ts": SEEN,
  "handoffs/handoff-withheld.ts": SEEN,
  "limits/exchange-budget.ts": ITSELF,
  "limits/workspace-limit.ts": ITSELF,
  "routines/look-around-reads.ts": FIGURES,
  "scheduler/launch-plans.ts": ITSELF,
  // The words go to the judge; the achievement kept holds its rule's title.
  "sessions/achievement-judgments.ts": SEEN,
  // What a cut turn answered, given to the session's next turn.
  "sessions/answered-cut-turn.ts": ITSELF,
  "sessions/attempt-stream.ts": ITSELF,
  "sessions/audit-reads.ts":
    "the primary owner's audit read, which is recorded",
  // Whether an answer is told and how its work stands, and nothing it said.
  "sessions/background-news.ts": FIGURES,
  "sessions/boundary-stop.ts": ITSELF,
  "sessions/cleanup-purge.ts": ITSELF,
  "sessions/cleanup-skeleton.ts": ITSELF,
  "sessions/cut-off-input.ts": ITSELF,
  "sessions/neutral-fields.ts": ITSELF,
  "sessions/postgres-unit-of-work.ts": SEEN,
  "sessions/recovery-control.ts": ITSELF,
  "sessions/release-follow.ts": ITSELF,
  "sessions/restore-failures.ts": ITSELF,
  "sessions/result-parts.ts": SEEN,
  "sessions/routine-titles.ts": FIGURES,
  "sessions/schema.ts": ITSELF,
  "sessions/session-endings.ts": SEEN,
  "sessions/session-events.ts": SEEN,
  "sessions/session-lookups.ts": SEEN,
  // The names of the columns, and nothing in them.
  "sessions/session-state.ts": FIGURES,
  "sessions/session-titles.ts": SEEN,
  "sessions/session-wakeups.ts": SEEN,
  "sessions/standing-refusals.ts": ITSELF,
  "sessions/stopped-before-answer.ts": ITSELF,
  "sessions/stopped-work.ts": SEEN,
  "sessions/task-close.ts": SEEN,
  "sessions/tool-calls.ts": SEEN,
  "sessions/turn-projections.ts": SEEN,
  "sessions/turn-summary.ts": SEEN,
  "sessions/turn-timing.ts": FIGURES,
  "sessions/worker-unit-of-work.ts": ITSELF,
  "surface/bot-talk-facts.ts": ITSELF,
  // Which answers one post tells, and nothing in them.
  "surface/held-posts.ts": FIGURES,
  // Which event the answer was, and nothing in it.
  "surface/late-answers.ts": FIGURES,
  // The answer that was not posted, in the session it was asked in.
  "surface/web-own-account.ts": "the person whose own session it is",
  "usage/session-figures.ts": FIGURES,
  "waits/held-cause.ts": FIGURES,
  "waits/wait-arm.ts": ITSELF,
};

/**
 * What carries a session's work on past the session, each held by a test here
 * or, for carrying it on, by routes/sessions/session-carry.test.ts.
 */
const PAST_THE_SESSION = {
  "carrying it on with the team":
    "its person alone sees it to carry it on, and chooses the team themselves",
  "the agent's memory":
    "one attached to a thread writes none, and is not given its person's",
  "its artifacts": SEEN,
  "its person sharing it": "a private session is never widened",
  "a fork of it": "no route or screen starts one",
  "a write to another MCP server":
    "that server's tool settings, then the engine's auto mode",
};

test(`the agent's memory: ${PAST_THE_SESSION["the agent's memory"]}`, () => {
  const person: MemoryAudience = {
    kind: "person",
    userId: PERSON as string,
    teamId: crypto.randomUUID(),
  };
  const channel = { slackTeamId: "T0ACME", channelId: "C0ROOM" };
  expect(memoryFoldersFor([person]).write).toEqual({
    kind: "person",
    userId: PERSON as string,
  });
  // That its thread's channel is one of its audiences is held by
  // packages/db/src/surface/turn-post-authors.test.ts.
  for (const thread of [
    { kind: "workspace" },
    { kind: "channel", ...channel },
    { kind: "shared_channel", ...channel },
    { kind: "unknown" },
  ] satisfies MemoryAudience[]) {
    const { read, write } = memoryFoldersFor([person, thread]);
    expect(write).toBeNull();
    expect(read.filter(({ kind }) => kind !== "everyone")).toEqual([]);
  }
});

test(`its artifacts: ${PAST_THE_SESSION["its artifacts"]}`, async () => {
  const read: string[] = [];
  const outputs = createSessionOutputService({
    sessions: {
      getSession: async () => {
        throw new Error("not theirs to see");
      },
    },
    source: {
      readOutputs: async () => {
        read.push("list");
        return { status: "none" };
      },
      openOutput: async () => {
        read.push("open");
        throw new Error("opened");
      },
      listCheckpoints: async () => null,
    },
  });
  const other = {} as Caller;
  const theirs = SESSION as string;
  await expect(outputs.listOutputs(other, theirs)).rejects.toThrow(
    "not theirs to see",
  );
  await expect(outputs.openOutput(other, theirs, "a.md")).rejects.toThrow(
    "not theirs to see",
  );
  expect(read).toEqual([]);
});

test(`a fork of it: ${PAST_THE_SESSION["a fork of it"]}`, async () => {
  const callers: string[] = [];
  for (const folder of ["packages", "apps"]) {
    for (const path of await typescriptFiles(
      join(root, folder),
      (name) => !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts"),
    )) {
      if (/\bcreateSessionForks\b/.test(await readFile(path, "utf8"))) {
        callers.push(relative(root, path).split(sep).join("/"));
      }
    }
  }
  expect(callers).toEqual(["packages/platform/src/sessions/session-forks.ts"]);
});

// The GitHub server's tools are above; every other server's are its own.
test(`a write to another MCP server: ${PAST_THE_SESSION["a write to another MCP server"]}`, () => {
  expect(ownAccountMode("auto")).toBe(true);
  for (const mode of ["bypassPermissions", "plan", undefined]) {
    expect(ownAccountMode(mode)).toBe(false);
  }
});

test("each file that reads what a session said is listed with whom it is read for", async () => {
  const from = join(root, "packages");
  const readers = (
    await Promise.all(
      (
        await typescriptFiles(
          from,
          (name) => !name.endsWith(".test.ts") && !name.endsWith(".d.ts"),
        )
      ).map(async (path) => ({
        path: relative(from, path).split(sep).join("/"),
        text: await readFile(path, "utf8"),
      })),
    )
  )
    .filter(
      ({ path, text }) =>
        /^(?:[\w-]+\/)+?src\//.test(path) &&
        !/\/(?:testing|node_modules|dist)\//.test(path) &&
        /from\(events\)|(?:FROM|JOIN) events\b|innerJoin\(\s*events\b|\bresult_json\b|\bresultJson\b|\bfinalAnswers\(|\blastTextOfTurn\(/.test(
          text,
        ),
    )
    .map(({ path }) => path)
    .sort();
  expect(readers).toEqual(
    Object.keys(READER_WAYS)
      .map((path) => `db/src/${path}`)
      .sort(),
  );
});

test("each tool of the built-in server is listed with what its call lets out", () => {
  expect(
    [
      ...werftMcpParts({ version: "test" }, {
        waits: "on",
        fileSender: {},
        threadFiles: {},
      } as never),
      findWorkPart({} as never),
      sessionStatusPart({} as never),
      sessionAddressAskPart({} as never),
    ]
      .flatMap(({ tools }) => (tools ?? []).map(({ name }) => name))
      .sort(),
  ).toEqual(Object.keys(TOOL_WAYS).sort());
});

test("each tool of the built-in GitHub server is listed with who reads what it writes", () => {
  expect([...GITHUB_MCP_FIXED_TOOLS].sort()).toEqual(
    Object.keys(GITHUB_WAYS).sort() as typeof GITHUB_MCP_FIXED_TOOLS,
  );
});

const [WORKSPACE, AGENT, INSTALL, APP, PERSON, ADMIN, SESSION, LINK, BINDING] =
  Array.from({ length: 9 }, () => crypto.randomUUID());
const THREAD = "1700000000.000100";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  const run = (text: string, values: unknown[]) => client.query(text, values);
  await run(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'Acme')",
    [WORKSPACE],
  );
  await run(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T0ACME')",
    [INSTALL, WORKSPACE],
  );
  await run(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, status, mode, listen, ceiling_actions, ceiling_disclosure)
     VALUES ($1, $2, $3, 'slack', $4, 'C0ROOM', 'public_channel', 'ready', 'on', 'free', ARRAY['session.read'], 'summary')`,
    [BINDING, WORKSPACE, AGENT, INSTALL],
  );
  for (const [id, email, slack, role] of [
    [PERSON, "minji@example.com", "U0MINJI", "member"],
    [ADMIN, "jun@example.com", "U0JUN", "owner"],
  ]) {
    await run(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, $2)",
      [id, email],
    );
    await run(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [WORKSPACE, id, role],
    );
    await run(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', 'T0ACME', $4, 'slack_oidc', now())",
      [crypto.randomUUID(), WORKSPACE, id, slack],
    );
  }
  await run(
    "INSERT INTO sessions (id, owner_id, workspace_id, repository_mode, created_by_user_id) VALUES ($1, $2, $3, 'none', $4)",
    [SESSION, WORKSPACE, WORKSPACE, PERSON],
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_outbox; DELETE FROM session_links; DELETE FROM thread_personal_sessions; DELETE FROM session_shares",
  );
  await client.query(
    "INSERT INTO session_shares (session_id, owner_id, workspace_id, scope) VALUES ($1, $2, $3, 'private')",
    [SESSION, WORKSPACE, WORKSPACE],
  );
  await client.query(
    "INSERT INTO thread_personal_sessions (session_id, workspace_id, agent_id, installation_id, channel_id, thread_ts, requester_user_id, post_mode) VALUES ($1, $2, $3, $4, 'C0ROOM', $5, $6, 'allow')",
    [SESSION, WORKSPACE, AGENT, INSTALL, THREAD, PERSON],
  );
});

const DM_TO_PERSON = new Set<SurfaceOutboxKind>([
  "approval_dm",
  "agent_admin_dm",
  "publish_dm",
  "finish_dm",
]);

/**
 * Whether a row of `kind` that names the session is claimed to be sent, to
 * `to` where the kind goes to a person; `refused` when the table takes none.
 */
async function goes(
  kind: SurfaceOutboxKind,
  to = [ADMIN, "U0JUN"],
  channel = "C0ROOM",
) {
  const [userId, slackUserId] = to;
  try {
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, slack_user_id, session_id, conversation_turn_id, progress_key, input_id, body, dedupe_key)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        WORKSPACE,
        AGENT,
        APP,
        INSTALL,
        kind,
        DM_TO_PERSON.has(kind) ? slackUserId : channel,
        kind === "channel_introduction" || DM_TO_PERSON.has(kind) ? "" : THREAD,
        kind === "notice" ? slackUserId : null,
        SESSION,
        OUTBOX_WAYS[kind] === NO_SESSION ? crypto.randomUUID() : null,
        kind === "progress" || kind === "handoff_line" ? `${kind}:any` : null,
        kind === "input_mirror" ? crypto.randomUUID() : null,
        JSON.stringify({ text: "Found it", approver_as: "workspace_admin" }),
        // As each kind is keyed where its key is read. The card's request is
        // none here, so it would wait on that too: what sends one to its
        // person alone is `slack-owner-prompts.ts`.
        kind === "approval_dm"
          ? `approval_wait:1:expired:${userId}`
          : kind === "input_notice"
            ? `prompt:${SESSION}:request`
            : `any:${kind}:${userId}`,
      ],
    );
  } catch (error) {
    if (/slack_outbox_conversation_reply_check/.test(String(error))) {
      return "refused";
    }
    throw error;
  }
  const claimed = await createPostgresSlackOutboxStore(db).claim({
    limit: 10,
    leaseMs: 30_000,
  });
  return claimed.map((row) => row.kind).includes(kind);
}

test(`its person sharing it: ${PAST_THE_SESSION["its person sharing it"]}`, async () => {
  const person = callerFor(
    {
      kind: "user",
      id: PERSON as string,
      workspace_id: WORKSPACE as string,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  for (const to of [
    { scope: "workspace" as const, userIds: [] },
    { scope: "people" as const, userIds: [ADMIN as string] },
  ]) {
    expect(
      await createPostgresSessionShareStore(db).set({
        principal: person,
        ownerId: WORKSPACE as string,
        workspaceId: WORKSPACE as string,
        sessionId: SESSION as string,
        ...to,
        teamIds: [],
        updatedBy: PERSON as string,
        receiptId: crypto.randomUUID(),
      }),
    ).toEqual({ outcome: "private_fixed" });
  }
});

test.each([...SURFACE_OUTBOX_KIND_VALUES])(
  "a line of the kind %s that names the session goes as listed",
  async (kind) => {
    const way = OUTBOX_WAYS[kind];
    expect(way).toBeString();
    // To anybody else.
    expect(await goes(kind)).toBe(
      way === NO_SESSION ? "refused" : way === POSTED,
    );
  },
);

test.each(["notice", "approval_dm"] as const)(
  "a line of the kind %s goes to the person whose session it is",
  async (kind) => {
    if (kind === "approval_dm") {
      await client.query(
        "UPDATE memberships SET role = 'owner' WHERE user_id = $1",
        [PERSON],
      );
    }
    expect(await goes(kind, [PERSON, "U0MINJI"])).toBe(true);
  },
);

const DM = "D0MINJI";
const link = (channel = "C0ROOM") =>
  client.query(
    "INSERT INTO session_links (id, workspace_id, owner_id, session_id, installation_id, surface_binding_id, surface_ref, channel_id, thread_id, opened_by_ts, agent_id, release_id) VALUES ($1, $2, $3, $4, $5, $6, gen_random_uuid()::text, $9, $7, $7, $8, gen_random_uuid())",
    [
      LINK,
      WORKSPACE,
      PERSON,
      SESSION,
      INSTALL,
      BINDING,
      THREAD,
      AGENT,
      channel,
    ],
  );

test("work begun in a DM answers there unasked, and in a channel's thread with nothing its person did not post", async () => {
  await link(DM);
  expect(await goes("reply", [PERSON, "U0MINJI"], DM)).toBe(true);
  await client.exec("DELETE FROM session_links");
  await link();
  const toThread = async () => {
    const went: string[] = [];
    for (const kind of SURFACE_OUTBOX_KIND_VALUES) {
      await client.exec("DELETE FROM slack_outbox");
      if ((await goes(kind)) === true) went.push(kind);
    }
    return went;
  };
  // The one a person posts, by the button of the card that shows it to them.
  expect(await toThread()).toEqual(["thread_post"]);
  // Not theirs to post either in a thread the session was not taken to.
  await client.exec("DELETE FROM thread_personal_sessions");
  expect(await toThread()).toEqual([]);
});

test("with a link to the thread its reply still does not go, while the session is its person's alone", async () => {
  await link();
  expect(await goes("reply")).toBe(false);
  await client.exec("DELETE FROM slack_outbox; DELETE FROM session_shares");
  expect(await goes("reply")).toBe(true);
});

test("its person's alone, it hands its files to the console or their DM and to no channel's thread; shared, to the thread too", async () => {
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url, bot_scopes) VALUES ($1, $2, 'agent', $3, 'created', 'A0APP', 'A0APP.c', 'https://example.invalid/slack/callback', ARRAY['files:read', 'files:write'])",
    [APP, WORKSPACE, AGENT],
  );
  await client.query(
    "INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at, checks_files) VALUES ('att', $1, 'exe', 1, 1, 0, 'running', now(), true)",
    [SESSION],
  );
  const call = { sessionId: SESSION as string, attemptId: "att" };
  const tools = async () => ({
    send: await createPostgresSentFiles(db).goesTo(call),
    read: (await createPostgresThreadFiles(db).threadOf(call)) !== null,
  });
  expect(await tools()).toEqual({ send: { linkId: null }, read: false });
  await link();
  expect((await tools()).send).toBeNull();
  await client.exec("DELETE FROM session_links");
  await link(DM);
  expect((await tools()).send).toEqual({ linkId: LINK as string });
  await client.exec("DELETE FROM session_links; DELETE FROM session_shares");
  await link();
  expect(await tools()).toEqual({
    send: { linkId: LINK as string },
    read: true,
  });
});
