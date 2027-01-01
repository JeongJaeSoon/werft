// Files an agent picked for its answer, over the stored rows and what the api
// and slack roles are wired with, to a stand-in Slack: the answer first, then
// one post of the files, and nothing where the answer would not go.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AttemptId,
  type SentFileFound,
  type SessionId,
  scopesForRole,
  TURN_FILE_MAX_BYTES,
  type UncheckedWhy,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import {
  createPostgresAgentEmergencyStopStore,
  createPostgresChannelMemberStore,
  createPostgresConversationHiding,
  createPostgresHandedFiles,
  createPostgresSecretStore,
  createPostgresSentFiles,
  createPostgresSessionCleanup,
  createPostgresSlackAppStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresWorkspaceEmergencyStopStore,
  withSentFiles,
  withUnsentFiles,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  createWorkerSentFiles,
  SecretKey,
  sendFilesPart,
  type TurnRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { wireAuthorization } from "./authorization.ts";
import { slackOutboxSharing, wireOutboxReadChecks } from "./channel-reading.ts";
import {
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
} from "./chat-slack.ts";
import { wireSentFiles, wireSentFilesStep } from "./sent-files.ts";
import { slackApiOptions, wireSlackChannelMembers } from "./slack-api.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const INSTALL = randomUUID();
const APP = randomUUID();
const PERSON = randomUUID();
const HERE = "C0HERE";
const SCOPES = ["chat:write", "files:write"];

let client: PGlite;
let db: Database;
let secretKey: SecretKey;
/** What Slack was asked for, in order, as far as a thread shows it. */
let seen: { method: string; body: Record<string, unknown> }[];
let logged: string;
let slack: {
  people: string[];
  /** Who is in the code channel C0CODE. */
  coders: string[];
  /** `invited`: another organization is asked to share it and has yet to. */
  shared: boolean | "invited" | null;
  uploads: Map<string, string>;
  /** Answers a method instead of the stand-in, once each. */
  answers: Record<string, (() => Response | Promise<Response>)[]>;
};
let objects: Map<string, Uint8Array>;

const PEOPLE = [
  { id: "U0PERSON", team_id: "T0SENT" },
  { id: "U0MATE", team_id: "T0SENT" },
  { id: "U0GUEST", team_id: "T0SENT", is_restricted: true },
];

/** What Slack says of who shares the channel from now on, none heard before. */
async function sharedNow(shared: typeof slack.shared) {
  slack.shared = shared;
  await client.exec(
    "UPDATE surface_bindings SET external_shared_at = now() - interval '1 day'",
  );
}

/** A channel shared since before the work, and whether files are on in it. */
async function sharedBefore(files = false) {
  slack.shared = true;
  await client.exec(
    `UPDATE surface_bindings SET external_shared = true, shared_files = ${files},
       shared_organizations = '{T0OTHER}';
     UPDATE workspaces SET settings = settings || '{"shared_channel_files": true}'`,
  );
}

const answerOf = async (method: string, body: Record<string, unknown>) => {
  const instead = slack.answers[method]?.shift();
  if (instead !== undefined) return instead();
  switch (method) {
    case "conversations.info":
      if (slack.shared === null) return new Response(null, { status: 503 });
      if (String(body.channel).startsWith("D")) {
        return Response.json({
          ok: true,
          channel: { id: body.channel, is_im: true },
        });
      }
      return Response.json({
        ok: true,
        channel: {
          id: HERE,
          is_private: false,
          is_ext_shared: slack.shared === true,
          is_pending_ext_shared: slack.shared === "invited",
          connected_team_ids: slack.shared === true ? ["T0OTHER"] : [],
        },
      });
    case "conversations.members":
      return Response.json({
        ok: true,
        members: body.channel === "C0CODE" ? slack.coders : slack.people,
      });
    case "users.list":
      return Response.json({ ok: true, members: PEOPLE });
    case "chat.postMessage":
      return Response.json({ ok: true, ts: `950.${100_000 + seen.length}` });
    case "files.getUploadURLExternal": {
      const id = `F${slack.uploads.size}`;
      slack.uploads.set(id, String(body.filename));
      return Response.json({
        ok: true,
        file_id: id,
        upload_url: `http://slack.invalid/upload/${id}`,
      });
    }
    default:
      return Response.json({ ok: true });
  }
};

const slackFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(input);
  if (url.pathname.startsWith("/upload/")) {
    seen.push({ method: "bytes", body: {} });
    return (await slack.answers.bytes?.shift()?.()) ?? new Response("OK");
  }
  const method = url.pathname.split("/").at(-1) ?? "";
  const sent = String(init?.body ?? "");
  const body = sent.startsWith("{")
    ? JSON.parse(sent)
    : Object.fromEntries(new URLSearchParams(sent));
  if (/^(?:chat|files)\./.test(method)) seen.push({ method, body });
  return answerOf(method, body);
}) as typeof fetch;

/** What both roles are wired with. */
const wired = () => {
  const deps = {
    db,
    apiUrl: "http://slack.invalid/api/",
    fetch: slackFetch,
    appStore: createPostgresSlackAppStore(db, secretKey),
    secrets: () => createPostgresSecretStore(db, secretKey),
    logger: new StructuredLogger({
      sinks: [
        {
          write: (record: unknown) => {
            logged += JSON.stringify(record);
          },
        },
      ] as never,
    }),
  };
  return {
    ...deps,
    access: wireAuthorization(deps),
    consoleOrigin: "https://werft.example",
    secretKey,
  };
};

beforeAll(async () => {
  client = await migratedPGlite();
  // Planning the outbox's statements is most of a pass. No join order is worth
  // the search over these few rows.
  await client.exec("SET join_collapse_limit = 1; SET from_collapse_limit = 1");
  db = drizzle(client, { schema }) as unknown as Database;
  secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'sent', 'sent')",
    [WORKSPACE],
  );
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: await fixtureTeam(db, WORKSPACE),
    slug: "sent",
    name: "Sent",
  });
  // Only the rows the files, the outbox and the checks read.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Kim')`,
    [PERSON, `${PERSON}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [WORKSPACE, PERSON],
  );
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
       client_id, redirect_url, bot_scopes)
     VALUES ($1, $2, 'agent', $3, 'created', 'A0SENT', 'A0SENT.c',
       'https://example.invalid/slack/callback', $4)`,
    [APP, WORKSPACE, AGENT, SCOPES],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id,
       bot_user_id, status, verified_at)
     VALUES ($1, $2, 'A0SENT', 'T0SENT', 'U0BOT', 'verified',
       now() - interval '1 hour')`,
    [INSTALL, WORKSPACE],
  );
  await client.query(
    `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
       installation_id, external_principal_id, credential_ref, status)
     VALUES (gen_random_uuid(), $1, $2, 'slack_bot', $3, 'U0BOT', 'sent',
       'active')`,
    [WORKSPACE, AGENT, INSTALL],
  );
  for (const channel of [HERE, "C0PUB"]) {
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
         installation_id, external_surface_id, surface_kind, status,
         membership, external_shared, external_shared_at, mode,
         ceiling_actions, ceiling_disclosure)
       VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'public_channel',
         'ready', 'joined', false, now(), 'on', '{}', 'full')`,
      [WORKSPACE, AGENT, INSTALL, channel],
    );
  }
  await createPostgresSurfaceBindingStore(db).ensureDmBinding(INSTALL);
  await createPostgresSecretStore(db, secretKey).put(
    {
      workspaceId: WORKSPACE,
      owner: { kind: "slack_app", id: APP },
      purpose: "slack_bot_token",
    },
    randomUUID(),
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

// One database for the file, without the rows of the test before.
beforeEach(async () => {
  seen = [];
  logged = "";
  slack = {
    people: ["U0PERSON", "U0MATE"],
    coders: ["U0PERSON"],
    shared: false,
    uploads: new Map(),
    answers: {},
  };
  objects = new Map();
  await client.exec(`
    TRUNCATE sessions, slack_outbox, slack_outbox_rate_blocks,
      slack_channel_member_cache, session_cleanup_sweep, deleted_sources CASCADE;
    UPDATE agents SET status = 'active', deleted_at = NULL, deleted_by = NULL,
      emergency_stopped_at = NULL,
      emergency_stopped_by = NULL, emergency_stop_reason = NULL;
    UPDATE workspaces
      SET settings = settings - 'kill_switch' - 'shared_channel_files'
        - 'shared_channel_calls';
    UPDATE surface_bindings
      SET external_shared = false, external_shared_at = now(), mode = 'on',
        shared_files = false, shared_since = NULL, shared_organizations = NULL,
        emergency_stopped_at = NULL, emergency_stopped_by = NULL,
        emergency_stop_reason = NULL, emergency_stop_prior_mode = NULL`);
});

type Work = {
  sessionId: SessionId;
  attemptId: AttemptId;
  link: string;
  channel: string;
  thread: string;
};
let threads = 0;

/** A session whose turn 1 runs in a thread; `told` of other channels, if any. */
async function work(told?: readonly string[], channel = HERE): Promise<Work> {
  const [session, link] = [randomUUID(), randomUUID()];
  const attempt = `att-${link}`;
  threads += 1;
  const thread = `900.${String(threads).padStart(6, "0")}`;
  await client.query(
    `INSERT INTO sessions (id, owner_id, workspace_id, repository_mode,
       agent_release_id, created_by_user_id, closed_to_guests,
       told_channel_ids)
     VALUES ($1, $2::uuid, $2::uuid, 'none', 'rel-1', $3, $4, $5)`,
    [session, WORKSPACE, PERSON, told !== undefined, told ?? null],
  );
  await client.query(
    `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
       installation_id, surface_binding_id, surface_ref, channel_id,
       thread_id, opened_by_ts, agent_id, release_id, report_mode, created_at)
     VALUES ($1, $2::uuid, $2::uuid, $3, $4,
       (SELECT id FROM surface_bindings
        WHERE coalesce(external_surface_id, 'D0PERSON') = $6),
       $5, $6, $7, $7, $8, 'rel-1', 'per_step', now() - interval '1 hour')`,
    [
      link,
      WORKSPACE,
      session,
      INSTALL,
      `${channel}:${thread}`,
      channel,
      thread,
      AGENT,
    ],
  );
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ($2, $1, 'local_docker', 1, 'running', 'running')`,
    [session, `exec-${link}`],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at,
       checks_files)
     VALUES ($3, $1, $2, 0, 1, 0, 'running', now() + interval '1 hour', true)`,
    [session, `exec-${link}`, attempt],
  );
  const at = {
    sessionId: session as SessionId,
    attemptId: attempt as AttemptId,
    link,
    channel,
    thread,
  };
  await turn(at, 1);
  return at;
}

const turn = (at: Work, sequence: number) =>
  client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id)
     VALUES ($1, $2, 'make the report', 'running', $3)`,
    [at.sessionId, sequence, at.attemptId],
  );

const files = () => createPostgresSentFiles(db);

/** The agent's tool call, as the api answers it. */
async function send(at: Work, paths: string[]) {
  const { fileSender } = wireSentFiles(
    wired(),
    { readOutputs: () => Promise.reject(new Error("not read here")) },
    {
      stream: async () => undefined,
      head: async () => undefined,
      putImmutable: () => Promise.reject(new Error("not kept here")),
    },
  ).tool;
  if (fileSender === undefined) throw new Error("no tool");
  const [tool] = sendFilesPart(fileSender).tools ?? [];
  const answer = await tool?.call(
    { paths },
    { ...at, requestId: randomUUID() },
  );
  return { refused: answer?.isError, text: answer?.content[0]?.text };
}
const picked = async () =>
  (await client.query("SELECT 1 FROM session_sent_files")).rows.length;

/** What the worker finds in each file, by its path. */
type Found = Record<
  string,
  SentFileFound | "missing" | "too_large" | `unchecked:${UncheckedWhy}`
>;

/**
 * The turn picks the files, ends with an answer queued for its thread, and its
 * worker tells what it found; without `check`, it is yet to.
 */
async function answered(
  at: Work,
  found: Found,
  {
    sequence = 1,
    check = true,
    revision,
    asked,
    checkpoint = true,
    locale = "ko",
  }: {
    sequence?: number;
    check?: boolean;
    revision?: number;
    /** False for a turn that left work in the background. */
    checkpoint?: boolean;
    locale?: string;
    /** The message the answer came of. */
    asked?: { team_id: string; channel_id: string; ts: string };
  } = {},
) {
  expect(await files().pick(at, Object.keys(found))).toBe("picked");
  if (checkpoint) {
    await client.query(
      `INSERT INTO checkpoints (session_id, revision, manifest_ref,
         manifest_sha256, turn_id)
       SELECT session_id, $2, 'manifest', 'made-up', id FROM turns
       WHERE session_id = $1 AND sequence = $2`,
      [at.sessionId, sequence],
    );
  }
  await client.query(
    `UPDATE turns SET status = 'completed', ended_at = now()
     WHERE session_id = $1 AND sequence = $2`,
    [at.sessionId, sequence],
  );
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, sources)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 'reply', $5, $6, $7, $8, $9,
       $10, $11)`,
    [
      WORKSPACE,
      AGENT,
      APP,
      INSTALL,
      at.channel,
      at.thread,
      JSON.stringify({ text: "Here is the report.", locale }),
      `reply:${at.link}:${sequence}`,
      at.sessionId,
      at.link,
      asked && JSON.stringify({ direct: [asked], inherited: [] }),
    ],
  );
  if (check) await checked(at, found, sequence, revision);
}

async function checked(
  at: Work,
  found: Found,
  sequence = 1,
  revision = sequence,
) {
  const made = new Map<string, Uint8Array>();
  const outputs = Object.entries(found).flatMap(([path, what]): object[] => {
    if (what === "missing") return [];
    if (what === "too_large") return [{ path, bytes: 1, omitted: "too_large" }];
    const bytes = new TextEncoder().encode(`${path} of turn ${sequence}`);
    const key = `${at.sessionId}/${sequence}/${path}`;
    objects.set(key, bytes);
    made.set(path, bytes);
    return [
      {
        path,
        key,
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ];
  });
  const gateway = createWorkerSentFiles({
    store: files(),
    outputs: {
      readOutputs: async () =>
        ({ status: "ready", revision, outputs }) as never,
    },
    objects: {
      stream: async (key) => {
        const bytes = objects.get(key);
        return bytes && new Blob([Buffer.from(bytes)]).stream();
      },
      head: async (key) => {
        const bytes = objects.get(key);
        return bytes && { bytes: bytes.byteLength, version: "v1" };
      },
      putImmutable: async (key, body) => {
        if (objects.has(key)) return { outcome: "duplicate" };
        if (body instanceof Uint8Array) throw new Error("a whole body");
        const parts: Uint8Array[] = [];
        for await (const part of body.open()) parts.push(part);
        objects.set(key, new Uint8Array(Buffer.concat(parts)));
        return { outcome: "created", version: "v1" };
      },
    },
  });
  const ran = { ...at, turn: sequence };
  const { files: kept, unsaved } = await gateway.toCheck(ran);
  // As the worker does for a turn without a checkpoint.
  const saved = unsaved?.map(({ id, path, key }) => {
    const bytes = made.get(path);
    if (bytes === undefined) {
      return { id, left_out: found[path] as "missing" | "too_large" };
    }
    objects.set(key, bytes);
    return { id, sha256: createHash("sha256").update(bytes).digest("hex") };
  });
  const toCheck = saved === undefined ? kept : await gateway.saved(ran, saved);
  await gateway.checked(
    ran,
    toCheck.map(({ id, path }) => {
      const [what, why] = (found[path] ?? "").split(":");
      return {
        id,
        found: what as SentFileFound,
        ...(why !== undefined && { why: why as UncheckedWhy }),
      };
    }),
  );
}

const over = new AbortController().signal;

/** The api's loop until it finds nothing due. */
async function step() {
  const run = wireSentFilesStep(
    wired(),
    { get: async (key: string) => objects.get(key) } as never,
    over,
  );
  while ((await run()) > 0);
}

/** One pass of the slack role. */
async function pass() {
  const deps = wired();
  const api = createSlackBotApi(slackApiOptions(deps));
  const botToken = async () => randomUUID();
  await drainSlackOutbox({
    outbox: createPostgresSlackOutboxStore(db),
    slack: api,
    botToken,
    delivery: createRowDelivery({
      slack: api,
      botToken,
      consoleOrigin: deps.consoleOrigin,
    }),
    sharingOf: slackOutboxSharing({ ...deps, slack: api }),
    members: wireSlackChannelMembers({
      ...deps,
      store: createPostgresChannelMemberStore(db),
    }),
    ...wireOutboxReadChecks(deps, over),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: deps.consoleOrigin,
    batchSize: 30,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
}

/** A row either role has yet to act on. */
const unfinished = async () =>
  (
    await client.query(
      `SELECT 1 FROM session_sent_files WHERE next_at IS NOT NULL
       UNION ALL SELECT 1 FROM slack_outbox
       WHERE status = 'pending' OR settle_state = 'due'`,
    )
  ).rows.length > 0;

/**
 * Both roles by turns, every wait over, until nothing is left to act on: at
 * least one round, and at most `rounds`.
 */
async function settle(rounds = 4) {
  for (let round = 0; round < rounds; round += 1) {
    await pass();
    await client.exec(
      `UPDATE session_sent_files SET next_at = now() WHERE next_at IS NOT NULL;
       UPDATE slack_outbox SET next_attempt_at = NULL WHERE status = 'pending'`,
    );
    await step();
    if (!(await unfinished())) break;
  }
}

/** The words of the rows that wait to go. */
const waiting = async () =>
  (
    await client.query<{ text: string }>(
      "SELECT body->>'text' AS text FROM slack_outbox WHERE status = 'pending'",
    )
  ).rows.map(({ text }) => text);
const methods = () => seen.map(({ method }) => method);
const posts = () =>
  seen
    .filter(({ method }) => method === "chat.postMessage")
    .map(({ body }) => JSON.stringify(body));
const shown = () =>
  seen
    .filter(({ method }) => method === "files.completeUploadExternal")
    .map(({ body }) => body);
/** What the session's page has of them. */
const kept = async (at: Work, sequence = 1) => {
  const turns: TurnRecord[] = [
    { turn_id: String(sequence), source_deleted_at: null } as TurnRecord,
  ];
  const [read] = await withUnsentFiles(db, at.sessionId, turns);
  return read?.unsent_files ?? [];
};
const open = async () =>
  (
    await client.query(
      "SELECT 1 FROM session_sent_files WHERE next_at IS NOT NULL",
    )
  ).rows.length;

describe("files an agent picked for its answer", () => {
  test("go under it in one post, once Slack has the answer", async () => {
    const at = await work();
    await answered(at, {
      "out/report.xlsx": "clear",
      "out/b/notes.docx": "clear",
    });
    await step();
    expect(seen).toEqual([]);
    await settle();
    expect(methods()).toEqual([
      "chat.postMessage",
      "files.getUploadURLExternal",
      "bytes",
      "files.getUploadURLExternal",
      "bytes",
      "files.completeUploadExternal",
    ]);
    expect(shown()).toEqual([
      {
        channel_id: HERE,
        thread_ts: at.thread,
        files: [
          { id: "F0", title: "report.xlsx" },
          { id: "F1", title: "notes.docx" },
        ],
      },
    ]);
    expect(await kept(at)).toEqual([]);
    expect(await open()).toBe(0);
  });

  test("made again go in a post of their own, the first left as it is", async () => {
    const at = await work();
    await answered(at, { "out/report.xlsx": "clear" });
    await settle();
    await turn(at, 2);
    await answered(at, { "out/report.xlsx": "clear" }, { sequence: 2 });
    await settle();
    expect(shown().map(({ files: posted }) => posted)).toEqual([
      [{ id: "F0", title: "report.xlsx" }],
      [{ id: "F1", title: "report.xlsx" }],
    ]);
    expect(methods().filter((method) => /delete|update/i.test(method))).toEqual(
      [],
    );
  });

  test("stay in the session when it said nothing of them", async () => {
    const at = await work();
    await answered(at, {});
    await settle();
    expect(methods()).toEqual(["chat.postMessage"]);
  }, 20_000);

  test("go as well when the turn left work in the background", async () => {
    const at = await work();
    await answered(
      at,
      {
        "out/api.yaml": "clear",
        "out/locked.zip": "unchecked",
        "out/keys.env": "secret",
        "out/gone.csv": "missing",
      },
      { checkpoint: false },
    );
    await settle();
    expect(shown().map(({ files: posted }) => posted)).toEqual([
      [{ id: "F0", title: "api.yaml" }],
    ]);
    expect(await kept(at)).toEqual([
      { path: "out/locked.zip", reason: "unchecked" },
      { path: "out/keys.env", reason: "secret" },
      { path: "out/gone.csv", reason: "missing" },
    ]);
  });

  test("[보안] whose stored bytes are others, or too many, are not given to check", async () => {
    const at = await work();
    await answered(
      at,
      { "out/a.csv": "clear", "out/b.csv": "clear", "out/c.csv": "clear" },
      { checkpoint: false, check: false },
    );
    const sha256 = createHash("sha256").update("a").digest("hex");
    const gateway = createWorkerSentFiles({
      store: files(),
      outputs: { readOutputs: () => Promise.reject(new Error("not read")) },
      objects: {
        stream: async () => undefined,
        putImmutable: () => Promise.reject(new Error("the worker stores it")),
        head: async (key) =>
          key === unsaved?.[0]?.key
            ? { bytes: 1, sha256: sha256.replace(/^./, "x") }
            : key === unsaved?.[1]?.key
              ? { bytes: TURN_FILE_MAX_BYTES + 1, sha256 }
              : undefined,
      },
    });
    const ran = { ...at, turn: 1 };
    const { files: now, unsaved } = await gateway.toCheck(ran);
    expect(now).toEqual([]);
    expect(unsaved?.map(({ key }) => key)).toEqual(
      unsaved?.map(
        ({ id }) => `sessions/${at.sessionId}/handed-files/${id}`,
      ) as string[],
    );
    expect(
      await gateway.saved(
        ran,
        (unsaved ?? []).map(({ id }) => ({ id, sha256 })),
      ),
    ).toEqual([]);
    await settle();
    expect(shown()).toEqual([]);
    expect((await kept(at)).map(({ reason }) => reason)).toEqual([
      "unchecked",
      "too_large",
      "unchecked",
    ]);
  });

  for (const [locale, head, ...why] of [
    [
      "ko",
      "파일 2개는 Slack에 올리지 못했어요",
      "`plan.csv`: 이름이나 내용에 비밀 값으로 보이는 것이 있어요",
      "`locked.zip`: 비밀 값이 있는지 끝까지 확인하지 못했어요",
    ],
    [
      "en",
      "2 files could not be posted to Slack",
      "`plan.csv`: its name or contents have what looks like a secret value",
      "`locked.zip`: it could not be fully checked for secret values",
    ],
    [
      "ja",
      "ファイル2件はSlackに投稿できませんでした",
      "`plan.csv`: 名前か内容に、シークレットと思われる値が含まれています",
      "`locked.zip`: シークレットの値がないか、最後まで確認できませんでした",
    ],
  ] as const) {
    test(`that stay out are named with why, in ${locale}`, async () => {
      const at = await work();
      await answered(
        at,
        { "out/plan.csv": "secret", "out/locked.zip": "unchecked" },
        { locale },
      );
      await settle();
      const [, line = "", ...more] = posts();
      expect(more).toEqual([]);
      for (const words of [head, ...why]) expect(line).toContain(words);
    });
  }

  for (const [locale, ...why] of [
    [
      "ko",
      "`a.zip`: 암호가 걸려 있어 비밀 값이 있는지 확인하지 못했어요",
      "`b.zip`: 너무 커서 비밀 값이 있는지 끝까지 확인하지 못했어요",
      "`c.7z`: 비밀 값이 있는지 확인할 수 없는 형식이에요",
    ],
    [
      "en",
      "`a.zip`: it has a password, so it could not be checked for secret values",
      "`b.zip`: it is too large to be fully checked for secret values",
      "`c.7z`: it is in a format that cannot be checked for secret values",
    ],
    [
      "ja",
      "`a.zip`: パスワードが付いているため、シークレットの値がないか確認できませんでした",
      "`b.zip`: 大きすぎるため、シークレットの値がないか最後まで確認できませんでした",
      "`c.7z`: シークレットの値がないか確認できない形式です",
    ],
  ] as const) {
    test(`that could not be checked are told apart by a password, the size and the form, in ${locale}`, async () => {
      const at = await work();
      await answered(
        at,
        {
          "out/a.zip": "unchecked:locked",
          "out/b.zip": "unchecked:too_large",
          "out/c.7z": "unchecked:form",
        },
        { locale },
      );
      await settle();
      const told = posts()[1] ?? "";
      for (const words of why) expect(told).toContain(words);
      expect(await kept(at)).toEqual([
        { path: "out/a.zip", reason: "unchecked", unchecked_why: "locked" },
        { path: "out/b.zip", reason: "unchecked", unchecked_why: "too_large" },
        { path: "out/c.7z", reason: "unchecked", unchecked_why: "form" },
      ]);
    });
  }

  test("[보안] a name in the line is no markup", async () => {
    const at = await work();
    await answered(at, { "out/`<!channel> *b*.csv": "secret" });
    await settle();
    expect(posts()[1]).toContain("`'&lt;!channel&gt; *b*.csv`");
  });

  test("[보안] a name in the line stays on its line, and reads in its own order", async () => {
    const at = await work();
    await answered(at, { "out/plan\n\u202Evsc.exe": "secret" });
    await settle();
    expect(posts()[1]).toContain("`plan vsc.exe`");
  });

  test("[보안] are told by number alone once not all there may read the answer", async () => {
    const at = await work(["C0PUB"]);
    await answered(at, { "out/payroll-plan.csv": "secret" });
    await pass();
    slack.people.push("U0GUEST");
    await createPostgresChannelMemberStore(db).forget(INSTALL, HERE);
    await settle();
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toContain("파일 1개는 Slack에 올리지 못했어요");
    expect(JSON.stringify(seen)).not.toContain("payroll");
  });

  test("[보안] are not named to who came after the line was queued", async () => {
    const at = await work(["C0PUB"]);
    await answered(at, { "out/payroll-plan.csv": "secret" });
    await pass();
    await step();
    expect(await waiting()).toEqual([expect.stringContaining("payroll")]);
    slack.people.push("U0GUEST");
    await createPostgresChannelMemberStore(db).forget(INSTALL, HERE);
    await settle();
    expect(JSON.stringify(seen)).not.toContain("payroll");
  });

  test("[보안] are told by number alone in a thread that takes no more of the work's words", async () => {
    const at = await work();
    await answered(at, { "out/payroll-plan.csv": "secret" });
    await pass();
    await client.exec("UPDATE session_links SET muted = true");
    await settle();
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toContain("파일 1개는 Slack에 올리지 못했어요");
    expect(JSON.stringify(seen)).not.toContain("payroll");
  });

  test("[보안] are told by number alone when some were withheld, though all there may read the answer again", async () => {
    const at = await work(["C0PUB"]);
    const members = createPostgresChannelMemberStore(db);
    await answered(at, {
      "out/a.csv": "clear",
      "out/payroll-plan.csv": "secret",
    });
    await pass();
    await step();
    slack.people.push("U0GUEST");
    await members.forget(INSTALL, HERE);
    await pass();
    slack.people.pop();
    await members.forget(INSTALL, HERE);
    await settle();
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "withheld" },
      { path: "out/payroll-plan.csv", reason: "secret" },
    ]);
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toContain("파일 2개는 Slack에 올리지 못했어요");
    expect(JSON.stringify(seen)).not.toContain("payroll");
  });

  test("[보안] that hold a value or could not be checked stay out, and no log names them", async () => {
    const at = await work();
    await answered(at, {
      "out/ok.csv": "clear",
      "out/payroll-plan.csv": "secret",
      "out/locked.pdf": "unchecked",
      "out/huge.zip": "too_large",
      "out/never-made.txt": "missing",
    });
    await settle();
    expect(shown().map(({ files: posted }) => posted)).toEqual([
      [{ id: "F0", title: "ok.csv" }],
    ]);
    const [, line = "", ...more] = posts();
    expect(more).toEqual([]);
    expect(line).toContain("파일 4개는 Slack에 올리지 못했어요");
    expect(line).toContain(`https://werft.example/sessions/${at.sessionId}`);
    expect(logged).not.toMatch(/payroll|locked|huge|never-made/);
    expect(await kept(at)).toEqual([
      { path: "out/payroll-plan.csv", reason: "secret" },
      { path: "out/locked.pdf", reason: "unchecked" },
      { path: "out/huge.zip", reason: "too_large" },
      { path: "out/never-made.txt", reason: "missing" },
    ]);
  });

  test("[보안] are unchecked when a later turn's files took their place", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" }, { revision: 2 });
    await settle();
    expect(shown()).toEqual([]);
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "unchecked" },
    ]);
  });

  test("[보안] are unchecked once their worker has not told in time", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" }, { check: false });
    // The file waits for the worker, so no round would be the last on its own.
    await settle(2);
    expect(methods()).toEqual(["chat.postMessage"]);
    expect(await open()).toBe(1);
    await client.exec("UPDATE turns SET ended_at = now() - interval '1 hour'");
    await settle();
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "unchecked" },
    ]);
    // A worker that tells it later changes nothing.
    await checked(at, { "out/a.csv": "clear" });
    await settle();
    expect(shown()).toEqual([]);
    expect(posts()).toHaveLength(2);
  });

  test("[보안] whose bytes are not the ones checked never reach Slack", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    for (const key of objects.keys()) objects.set(key, new Uint8Array(3));
    await settle();
    expect(methods()).toEqual(["chat.postMessage", "chat.postMessage"]);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "refused" }]);
  });

  test("of a turn that ended without an answer go nowhere, untold", async () => {
    const at = await work();
    expect(await files().pick(at, ["out/a.csv"])).toBe("picked");
    await client.exec(
      "UPDATE turns SET status = 'cancelled', ended_at = now()",
    );
    await settle();
    expect(seen).toEqual([]);
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "no_answer" },
    ]);
  });
});

describe("more files than an answer takes", () => {
  const paths = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, at) => `out/${from + at}.csv`);

  test("in one call: none is taken, and the agent is told how many more it takes", async () => {
    const at = await work();
    const { refused, text } = await send(at, paths(1, 11));
    expect(refused).toBe(true);
    expect(text).toContain("it takes 10 more");
    expect(text).toContain("in one archive");
    expect(await picked()).toBe(0);
    expect((await send(at, ["out/all.zip"])).refused).toBeUndefined();
    expect(await picked()).toBe(1);
  });

  test("over two calls: the first stand, and the agent is told how many more it takes", async () => {
    const at = await work();
    expect((await send(at, paths(1, 8))).refused).toBeUndefined();
    const over = await send(at, paths(9, 11));
    expect(over.refused).toBe(true);
    expect(over.text).toContain("it takes 2 more");
    expect(await picked()).toBe(8);
    expect((await send(at, paths(9, 10))).refused).toBeUndefined();
    const full = await send(at, paths(11, 11));
    expect(full.refused).toBe(true);
    expect(full.text).toContain("it takes no more");
    expect(await picked()).toBe(10);
  });
});

describe("what Slack answers of the post", () => {
  const complete = "files.completeUploadExternal";
  for (const [what, answer] of [
    [
      "a cut answer",
      () => {
        throw new Error("cut");
      },
    ],
    ["a server error", () => new Response("", { status: 502 })],
    [
      "an error of its own",
      () => Response.json({ ok: false, error: "internal_error" }),
    ],
  ] as const) {
    test(`${what} is never posted again, and the thread is told once`, async () => {
      const at = await work();
      await answered(at, { "out/a.csv": "clear" });
      slack.answers[complete] = [answer];
      await settle(6);
      expect(shown()).toHaveLength(1);
      expect(posts()).toHaveLength(2);
      expect(posts()[1]).toContain("올라갔는지 확인하지 못했어요");
      expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "unsure" }]);
    });
  }

  test("a refusal is told once", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    slack.answers[complete] = [
      () => Response.json({ ok: false, error: "restricted_action" }),
    ];
    await settle(6);
    expect(shown()).toHaveLength(1);
    expect(posts()).toHaveLength(2);
    expect(posts()[1]).toContain("파일 1개는 Slack에 올리지 못했어요");
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "refused" }]);
  });

  test("its rate limit is waited out", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    const limited = () =>
      Response.json(
        { ok: false, error: "ratelimited" },
        { status: 429, headers: { "retry-after": "1" } },
      );
    slack.answers["files.getUploadURLExternal"] = [limited];
    slack.answers[complete] = [limited];
    await settle(3);
    await client.exec("DELETE FROM slack_outbox_rate_blocks");
    await settle(6);
    expect(await kept(at)).toEqual([]);
    expect(posts()).toHaveLength(1);
    expect(shown()).toHaveLength(2);
  });

  test("bytes it did not take are sent again", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    slack.answers.bytes = [() => new Response("", { status: 500 })];
    await settle(3);
    expect(shown()).toHaveLength(1);
  });

  test("bytes it never takes are given up on, and the thread told", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    slack.answers.bytes = Array.from(
      { length: 20 },
      () => () => new Response("", { status: 500 }),
    );
    await settle(6);
    expect(shown()).toEqual([]);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "refused" }]);
    expect(posts()).toHaveLength(2);
  });

  test("a permission it lacks keeps every file, and the answer stands", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear", "out/b.csv": "clear" });
    slack.answers["files.getUploadURLExternal"] = [
      () => Response.json({ ok: false, error: "missing_scope" }),
    ];
    await settle();
    expect(methods()).not.toContain("bytes");
    expect(posts()).toHaveLength(2);
    expect((await kept(at)).map(({ reason }) => reason)).toEqual([
      "no_permission",
      "no_permission",
    ]);
  });
});

describe("[보안] files go only where their answer may", () => {
  test("in a channel where they are off the agent is told so, and the files are kept for the thread's button", async () => {
    await sharedBefore();
    const at = await work();
    const { refused, text } = await send(at, ["out/a.csv"]);
    expect(refused).toBeUndefined();
    expect(text).toContain("files are not posted in this channel");
    expect(await picked()).toBe(1);
  });

  test("Slack is asked of a channel nothing is known of now, and the agent told what it says", async () => {
    await sharedNow(null);
    const at = await work();
    const unknown = await send(at, ["out/a.csv"]);
    expect(unknown.text).toContain("Slack did not say");
    slack.shared = false;
    const known = await send(at, ["out/a.csv"]);
    expect(known.text).toContain("puts them under your answer");
    // One that joins ends what was going on in the thread: files picked from
    // then on are the console's alone.
    await sharedNow(true);
    const after = await send(at, ["out/b.csv"]);
    expect(after.text).toContain("where the person downloads them");
    const { rows } = await client.query(
      "SELECT path FROM session_sent_files WHERE link_id IS NULL",
    );
    expect(rows).toEqual([{ path: "out/b.csv" }]);
  });

  // A pass of both roles is most of what these take, so each makes as many as
  // its post needs and no more.
  test("where an owner turned them on, once Slack says who shares the channel", async () => {
    await sharedBefore(true);
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await settle(2);
    expect(shown()).toHaveLength(1);
    expect(await kept(at)).toEqual([]);
  });

  test("not where an owner turned them on while Slack does not say who shares it", async () => {
    await sharedBefore(true);
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    slack.shared = null;
    await settle(7);
    expect(shown()).toEqual([]);
    expect(posts().at(-1)).toContain("Werft에서 파일 받기");
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "shared" }]);
  });

  test("a direct message takes them, whose sharing Slack does not tell of", async () => {
    const at = await work(undefined, "D0PERSON");
    expect((await send(at, ["out/a.csv"])).refused).toBeUndefined();
    await answered(at, { "out/a.csv": "clear" });
    await settle();
    expect(shown()).toHaveLength(1);
    expect(await kept(at)).toEqual([]);
  });

  test("a guest there does not keep the agent from picking", async () => {
    slack.people.push("U0GUEST");
    const at = await work();
    expect((await send(at, ["out/a.csv"])).refused).toBeUndefined();
  });

  test("not to a channel where they are off, whose thread has a button to them and Slack no bytes", async () => {
    await sharedBefore();
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await settle();
    expect(methods()).toEqual(["chat.postMessage", "chat.postMessage"]);
    expect(posts()[1]).toContain("만든 파일이 1개 있어요");
    expect(posts()[1]).toContain("Werft에서 파일 받기");
    expect(posts()[1]).toContain(`/sessions/${at.sessionId}`);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "shared" }]);
  });

  test("nor to one shared since they were picked, which is told nothing more", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await sharedNow(true);
    await settle();
    expect(methods()).toEqual([]);
    expect(await open()).toBe(0);
  });

  test("which is told only of the files the session has, and the others apart", async () => {
    await sharedBefore();
    const at = await work();
    await answered(at, {
      "out/a.csv": "clear",
      "out/b.csv": "clear",
      "out/plan.csv": "secret",
      "out/locked.pdf": "unchecked",
      "out/huge.zip": "too_large",
      "out/never-made.txt": "missing",
    });
    await settle();
    expect(methods()).toEqual(["chat.postMessage", "chat.postMessage"]);
    expect(posts()[1]).toContain("만든 파일이 2개 있어요");
    expect(posts()[1]).toContain("파일 4개는 Slack에 올리지 못했어요");
  });

  test("nor to one Slack does not tell of since", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await sharedNow(null);
    await settle(8);
    expect(methods()).toEqual(["chat.postMessage", "chat.postMessage"]);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "shared" }]);
  });

  test("nor to one shared between the upload and the post", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    slack.answers.bytes = [
      async () => {
        await sharedNow(true);
        return new Response("OK");
      },
    ];
    await settle();
    expect(methods()).toContain("bytes");
    expect(shown()).toEqual([]);
    expect(posts()).toHaveLength(1);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "shared" }]);
  });

  test("with a guest there, as the answer goes", async () => {
    slack.people.push("U0GUEST");
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await settle();
    expect(shown()).toHaveLength(1);
    expect(posts()).toHaveLength(1);
  });

  test("with a guest there and work that read another channel, not at all", async () => {
    slack.people.push("U0GUEST");
    const at = await work(["C0PUB"]);
    await answered(at, { "out/a.csv": "clear" });
    await settle();
    expect(posts().join()).not.toContain("Here is the report.");
    expect(methods().filter((method) => /files|bytes/.test(method))).toEqual(
      [],
    );
    expect(posts().join()).not.toContain("파일");
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "no_answer" },
    ]);
  });

  test("nor once a guest came after the answer", async () => {
    const at = await work(["C0PUB"]);
    await answered(at, { "out/a.csv": "clear" });
    await pass();
    expect(posts()).toHaveLength(1);
    slack.people.push("U0GUEST");
    await createPostgresChannelMemberStore(db).forget(INSTALL, HERE);
    await settle();
    expect(methods().filter((method) => /files|bytes/.test(method))).toEqual(
      [],
    );
    expect(posts()).toHaveLength(2);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "withheld" }]);
  });

  test("nor once a guest came between the upload and the post", async () => {
    const at = await work(["C0PUB"]);
    await answered(at, { "out/a.csv": "clear" });
    slack.answers.bytes = [
      async () => {
        slack.people.push("U0GUEST");
        await createPostgresChannelMemberStore(db).forget(INSTALL, HERE);
        return new Response("OK");
      },
    ];
    await settle();
    expect(shown()).toEqual([]);
    expect(await kept(at)).toEqual([{ path: "out/a.csv", reason: "withheld" }]);
  });

  describe("to the thread work in a code channel came from", () => {
    const moved = async () => {
      const at = await work();
      await client.query(
        `INSERT INTO code_channels (id, workspace_id, agent_id, session_id,
           installation_id, origin_link_id, origin_channel_id,
           origin_thread_ts, origin_private, requested_slack_user_id, locale,
           state, channel_id, conversation_id, link_id, opened_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, gen_random_uuid(), $5, $6,
           false, 'U0PERSON', 'ko', 'open', 'C0CODE', gen_random_uuid(), $7,
           now())`,
        [WORKSPACE, AGENT, at.sessionId, INSTALL, HERE, at.thread, at.link],
      );
      await answered(at, { "out/a.csv": "clear" });
      return at;
    };
    /** A guest who is not in the thread's channel joins the code channel. */
    const joined = async () => {
      slack.coders.push("U0GUEST");
      await createPostgresChannelMemberStore(db).forget(INSTALL, "C0CODE");
    };

    test("while everyone there is in the thread's channel", async () => {
      await moved();
      await settle();
      expect(shown()).toHaveLength(1);
    });

    test("not once someone there is not, as the answer", async () => {
      const at = await moved();
      await pass();
      expect(posts()).toHaveLength(1);
      await joined();
      await settle();
      expect(methods()).not.toContain("bytes");
      expect(await kept(at)).toEqual([
        { path: "out/a.csv", reason: "withheld" },
      ]);
    });

    test("nor when they came between the upload and the post", async () => {
      const at = await moved();
      slack.answers.bytes = [
        async () => {
          await joined();
          return new Response("OK");
        },
      ];
      await settle();
      expect(methods()).toContain("bytes");
      expect(shown()).toEqual([]);
      expect(await kept(at)).toEqual([
        { path: "out/a.csv", reason: "withheld" },
      ]);
    });
  });

  test("nor from a session whose thread takes no word, or work another agent handed it", async () => {
    for (const change of [
      "UPDATE session_links SET muted = true",
      "UPDATE session_links SET report_mode = 'none'",
      "UPDATE slack_apps SET bot_scopes = '{chat:write}'",
      "UPDATE attempts SET checks_files = false",
      // As work another agent handed it is: its result goes back to that agent.
      `DELETE FROM session_links;
       UPDATE sessions SET handed_by_agent_id = gen_random_uuid()`,
    ]) {
      const at = await work();
      expect(await files().availableTo(at)).toBe(true);
      await client.exec(change);
      expect([change, await files().availableTo(at)]).toEqual([change, false]);
      expect(await files().pick(at, ["out/a.csv"])).toBe("no_turn");
      await client.query("UPDATE slack_apps SET bot_scopes = $1", [SCOPES]);
    }
    await settle();
    expect(seen).toEqual([]);
  });

  test("nor once the thread stopped taking the work's words", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await pass();
    await client.exec("UPDATE session_links SET muted = true");
    await settle();
    expect(methods()).toEqual(["chat.postMessage"]);
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "no_answer" },
    ]);
  });
});

describe("a session no thread is told of", () => {
  const alone = async () => {
    const at = await work();
    await client.exec("DELETE FROM session_links");
    return at;
  };
  /** The turn's files as its page has them. */
  const under = async (at: Work, turn: Partial<TurnRecord> = {}) => {
    const [read] = await withSentFiles(db, at.sessionId, [
      { turn_id: "1", source_deleted_at: null, ...turn } as TurnRecord,
    ]);
    return read?.sent_files?.map(({ path, state }) => [path, state]);
  };
  const found = {
    "out/a.csv": "clear",
    "out/big.zip": "too_large",
    "out/gone.csv": "missing",
  } as const;

  test("shows the files its agent handed over under the answer, and Slack hears nothing", async () => {
    const at = await alone();
    expect((await send(at, Object.keys(found))).text).toContain(
      "where the person downloads them",
    );
    expect(await under(at)).toBeUndefined();
    await client.exec("DELETE FROM session_sent_files");

    await answered(at, found, { check: false });
    expect(await under(at)).toEqual([
      ["out/a.csv", "preparing"],
      ["out/big.zip", "preparing"],
      ["out/gone.csv", "preparing"],
    ]);
    await checked(at, found);
    expect(await under(at)).toEqual([
      ["out/a.csv", "ready"],
      ["out/big.zip", "too_large"],
      ["out/gone.csv", "missing"],
    ]);
    expect(await kept(at)).toEqual([]);
    expect(await open()).toBe(0);
    await step();
    expect(seen).toEqual([]);
  });

  test("has them as well when the turn left work in the background", async () => {
    const at = await alone();
    await answered(at, found, { checkpoint: false });
    expect(await under(at)).toEqual([
      ["out/a.csv", "ready"],
      ["out/big.zip", "too_large"],
      ["out/gone.csv", "missing"],
    ]);
  });

  test("no longer waits for a file its worker never told of", async () => {
    const at = await alone();
    await answered(at, { "out/a.csv": "clear" }, { check: false });
    await client.exec("UPDATE turns SET ended_at = now() - interval '11 min'");
    expect(await under(at)).toEqual([["out/a.csv", "missing"]]);
  });

  test("gives a file by its id to that session alone, and only what was handed over", async () => {
    const [at, other] = [await alone(), await alone()];
    await answered(at, { "out/a.csv": "clear", "out/gone.csv": "missing" });
    const { rows } = await client.query<{ id: string; path: string }>(
      "SELECT replace(id::text, '-', '') AS id, path FROM session_sent_files",
    );
    const idOf = (path: string) =>
      rows.find((row) => row.path === path)?.id ?? "";
    const store = createPostgresHandedFiles(db);
    // The session's own copy: the checkpoint's goes with its revision, and an
    // older release's cleanup looks in none but the checkpoint directories.
    const { rows: ids } = await client.query<{ id: string }>(
      "SELECT id FROM session_sent_files WHERE path = 'out/a.csv'",
    );
    const key = `sessions/${at.sessionId}/handed-files/${ids[0]?.id}`;
    expect(await store.handed(at.sessionId, idOf("out/a.csv"))).toMatchObject({
      path: "out/a.csv",
      object: { key, version: "v1" },
    });
    expect(new TextDecoder().decode(objects.get(key))).toBe(
      "out/a.csv of turn 1",
    );
    expect(await store.handed(other.sessionId, idOf("out/a.csv"))).toBeNull();
    expect(await store.handed(at.sessionId, idOf("out/gone.csv"))).toBeNull();
    expect((await store.objects(at.sessionId)).map((it) => it.key)).toEqual([
      key,
    ]);
    // A turn that did not finish shows no answer, and gives none of its files.
    await client.exec("UPDATE turns SET status = 'failed'");
    expect(await store.handed(at.sessionId, idOf("out/a.csv"))).toBeNull();
    expect(await under(at)).toBeUndefined();
  });

  test("shows none of a turn whose message was deleted", async () => {
    const at = await alone();
    await answered(at, { "out/a.csv": "clear" });
    expect(
      await under(at, { source_deleted_at: "2026-12-28T00:00:00Z" }),
    ).toBeUndefined();
  });

  test("is one whose thread's link closed", async () => {
    const at = await work();
    await client.exec(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'completed'",
    );
    expect(await files().pick(at, ["out/a.csv"])).toBe("picked");
    expect(await open()).toBe(0);
  });
});

test("a file in the thread is under the answer in the console too", async () => {
  const at = await work();
  await answered(at, { "out/a.csv": "clear" });
  const [read] = await withSentFiles(db, at.sessionId, [
    { turn_id: "1", source_deleted_at: null } as TurnRecord,
  ]);
  expect(read?.sent_files).toMatchObject([
    { path: "out/a.csv", state: "ready" },
  ]);
});

describe("[보안] a stopped or hidden session's files stay out", () => {
  const principal = callerFor(
    {
      kind: "user",
      id: PERSON,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );
  const by = { principal, reason: "made up" };
  const agentStop = () => createPostgresAgentEmergencyStopStore(db);
  const agent = { workspaceId: WORKSPACE, agentId: AGENT, ...by };
  const workspaceStop = () => createPostgresWorkspaceEmergencyStopStore(db);
  const workspace = { workspaceId: WORKSPACE, actorUserId: PERSON, ...by };
  const stops = {
    agent: {
      stop: () => agentStop().stop(agent),
      reenable: () => agentStop().reenable(agent),
    },
    workspace: {
      stop: () => workspaceStop().stop(workspace),
      reenable: () => workspaceStop().reenable(workspace),
    },
    channel: {
      stop: async () =>
        createPostgresSurfaceBindingStore(db).emergencyStop(await channel()),
      reenable: async () => {
        const { outcome } = await createPostgresSurfaceBindingStore(
          db,
        ).endEmergencyStop(await channel());
        return { outcome: outcome === "ended" ? "reenabled" : outcome };
      },
    },
  };
  const channel = async () => {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM surface_bindings WHERE external_surface_id = $1",
      [HERE],
    );
    return { ...agent, bindingId: rows[0]?.id ?? "" };
  };
  const FOUND: Found = { "out/a.csv": "clear", "out/plan.csv": "secret" };

  /** Brings files on to a point, where `what` comes. */
  const TIMES: Record<string, (what: () => Promise<unknown>) => Promise<void>> =
    {
      "before the bytes went": async (what) => {
        await pass();
        await what();
      },
      "between the bytes and the post": async (what) => {
        slack.answers.bytes = [
          async () => {
            await what();
            return new Response("OK");
          },
        ];
        await pass();
        await step();
        expect(methods()).toContain("bytes");
      },
      "while the post waited to go": async (what) => {
        await pass();
        await step();
        expect(methods()).toContain("bytes");
        await what();
      },
    };

  /** No file, and no word of one; what Slack had before stands. */
  const nothingOfFiles = async (at: Work, reason: "stopped" | "no_answer") => {
    expect(posts()[0]).toContain("Here is the report.");
    expect(shown()).toEqual([]);
    expect(posts().join()).not.toContain("파일");
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason },
      { path: "out/plan.csv", reason: "secret" },
    ]);
    expect(await open()).toBe(0);
  };

  for (const [whose, { stop, reenable }] of Object.entries(stops)) {
    // The workspace's stop is read and marked where the agent's is.
    const again = whose === "workspace";
    for (const [when, bring] of Object.entries(TIMES)) {
      if (again && when !== "while the post waited to go") continue;
      test(`an emergency stop of the ${whose} ${when}, and none goes once it ends`, async () => {
        const at = await work();
        await answered(at, FOUND);
        await bring(async () => {
          expect((await stop()).outcome).toBe("stopped");
        });
        const bytes = methods().filter((method) => method === "bytes").length;
        await settle();
        await nothingOfFiles(at, "stopped");
        expect((await reenable()).outcome).toBe("reenabled");
        await settle();
        await nothingOfFiles(at, "stopped");
        expect(methods().filter((method) => method === "bytes")).toHaveLength(
          bytes,
        );
      });

      test(`an emergency stop of the ${whose} ${when} that ended at once`, async () => {
        const at = await work();
        await answered(at, FOUND);
        await bring(async () => {
          await stop();
          expect((await reenable()).outcome).toBe("reenabled");
        });
        await settle();
        await nothingOfFiles(at, "stopped");
      });

      // A channel's is its binding's, which every post is judged by.
      if (whose === "channel") continue;
      test(`an emergency stop of the ${whose} ${when}, by its state alone`, async () => {
        const at = await work();
        await answered(at, FOUND);
        await bring(async () => {
          await stop();
          await client.exec("UPDATE session_sent_files SET stopped_at = NULL");
        });
        await settle();
        await nothingOfFiles(at, "stopped");
      });
    }

    if (again) continue;

    test(`an emergency stop of the ${whose} between two files keeps the bytes of the second`, async () => {
      const at = await work();
      await answered(at, { "out/a.csv": "clear", "out/b.csv": "clear" });
      slack.answers.bytes = [
        async () => {
          await stop();
          return new Response("OK");
        },
      ];
      await settle();
      expect([...slack.uploads.values()]).toEqual(["a.csv"]);
      expect(shown()).toEqual([]);
      expect((await kept(at)).map(({ reason }) => reason)).toEqual([
        "stopped",
        "stopped",
      ]);
    });

    test(`the line on those kept is not told after an emergency stop of the ${whose}`, async () => {
      const at = await work();
      await answered(at, { "out/plan.csv": "secret" });
      await pass();
      await step();
      await stop();
      await settle();
      await reenable();
      await settle();
      expect(posts().join()).not.toContain("파일");
      expect(await kept(at)).toEqual([
        { path: "out/plan.csv", reason: "secret" },
      ]);
    });

    test.each(
      (
        [
          ["neither", false, true, null],
          ["the stop", true, true, "emergency_stopped"],
          ["calls turned off", false, false, "channel_shared"],
          ["both", true, false, "emergency_stopped"],
        ] as const
      ).filter(([, stopped]) => stopped || whose === "agent"),
    )(
      `in a shared channel, with %s of an emergency stop of the ${whose} and calls turned off there, an answer and its files go only with neither`,
      async (_name, stopped, on, code) => {
        await sharedBefore(true);
        const calls = (are: boolean) =>
          client.query(
            "UPDATE workspaces SET settings = settings || $1::jsonb",
            [JSON.stringify({ shared_channel_calls: are })],
          );
        const at = await work();
        await answered(at, { "out/a.csv": "clear" });
        await calls(on);
        if (stopped) expect((await stop()).outcome).toBe("stopped");
        await settle(3);
        const went = code === null ? 1 : 0;
        // A channel's stop says so in one line, where the agent may post.
        const lines = whose === "channel" && stopped && on ? 1 : 0;
        expect([posts().length, shown().length]).toEqual([went + lines, went]);
        // The end of either brings back nothing it kept.
        if (stopped) expect((await reenable()).outcome).toBe("reenabled");
        await calls(true);
        await settle(3);
        expect([posts().length, shown().length]).toEqual([went + lines, went]);
        const { rows } = await client.query<{ error_code: string | null }>(
          "SELECT error_code FROM slack_outbox WHERE dedupe_key = $1",
          [`reply:${at.link}:1`],
        );
        expect(rows).toEqual([{ error_code: code }]);
      },
    );

    test(`an emergency stop of the ${whose} as Slack says who shares the channel keeps the files, however it is shared`, async () => {
      await sharedBefore(true);
      const at = await work();
      await answered(at, { "out/a.csv": "clear" });
      await pass();
      await step();
      expect(methods()).toContain("bytes");
      let stops = 0;
      slack.answers["conversations.info"] = [
        async () => {
          await stop();
          stops += 1;
          return answerOf("conversations.info", { channel: HERE });
        },
      ];
      await settle();
      expect(stops).toBe(1);
      expect(shown()).toEqual([]);
      expect(await kept(at)).toEqual([
        { path: "out/a.csv", reason: "stopped" },
      ]);
    });
  }

  test("files picked after a stop ended go as ever", async () => {
    const at = await work();
    await stops.agent.stop();
    await stops.agent.reenable();
    await answered(at, { "out/a.csv": "clear" });
    await settle();
    expect(shown()).toHaveLength(1);
    expect(await kept(at)).toEqual([]);
  });

  /** The cleanup of sessions long unused tells of the session, then hides it. */
  const hide = async () => {
    const run = async () => {
      await client.exec(
        "UPDATE session_cleanup_sweep SET last_run_at = now() - interval '2 hours'",
      );
      return createPostgresSessionCleanup(db).apply(30);
    };
    await client.exec(`
      UPDATE sessions SET admission_state = 'closed', status = 'stopped',
        created_at = now() - interval '41 days',
        last_turn_at = now() - interval '40 days';
      UPDATE turns SET created_at = now() - interval '40 days',
        started_at = now() - interval '40 days',
        ended_at = now() - interval '40 days'`);
    expect(await run()).toMatchObject({ notified: 1 });
    await client.exec(
      `UPDATE slack_outbox SET status = 'sent', slack_ts = '1.1'
       WHERE dedupe_key LIKE 'session_cleanup_notice:%'`,
    );
    await run();
    await client.exec(
      `UPDATE session_cleanups SET notified_at = notified_at - interval '8 days',
         notice_settled_at = notice_settled_at - interval '8 days',
         delete_after = delete_after - interval '8 days'`,
    );
    expect(await run()).toMatchObject({ deleted: 1 });
  };
  const hiding = () => createPostgresConversationHiding(db, "disabled");
  const admin = () => ({
    workspaceId: WORKSPACE,
    userId: PERSON,
    viewer: { userId: PERSON, apiKeyId: null, agentIds: [AGENT] },
    principal,
    receiptId: randomUUID(),
    reasonWritten: false,
  });
  /** An owner hides the conversation from the console. */
  const hideByAdmin = async (at: Work) => {
    const done = await hiding().hide({
      ...admin(),
      ref: { by: "id", id: at.sessionId },
    });
    if (done.outcome !== "hidden") throw new Error(done.outcome);
    return done.hiddenId;
  };
  for (const [when, bring] of Object.entries(TIMES)) {
    for (const [gone, hides] of Object.entries({
      "its session hidden by the cleanup": hide,
      "its session hidden by an owner": hideByAdmin,
      "its agent deleted": () =>
        client.query(
          `UPDATE agents SET status = 'archived', deleted_at = now(),
             deleted_by = $2 WHERE id = $1`,
          [AGENT, PERSON],
        ),
    })) {
      test(`${gone} ${when}`, async () => {
        const at = await work();
        await answered(at, FOUND);
        await bring(() => hides(at));
        const before = methods().length;
        await settle();
        // The cleanup's own line says how it came out where it stands.
        expect(methods().slice(before)).toEqual(
          hides === hide ? ["chat.update"] : [],
        );
        await nothingOfFiles(at, "no_answer");
      });
    }
  }

  test("an owner's hide and restore while the post waited tells the thread nothing", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await pass();
    await step();
    const hiddenId = await hideByAdmin(at);
    expect((await hiding().restore({ ...admin(), hiddenId })).outcome).toBe(
      "done",
    );
    await settle();
    expect(shown()).toEqual([]);
    expect(posts()).toHaveLength(1);
    expect(await kept(at)).toEqual([
      { path: "out/a.csv", reason: "no_answer" },
    ]);
  });

  const deleted = (asked: {
    team_id: string;
    channel_id: string;
    ts: string;
  }) =>
    client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
         deleted_at) VALUES ($1, $2, $3, $4, now())`,
      [WORKSPACE, asked.team_id, asked.channel_id, asked.ts],
    );

  for (const [when, bring] of Object.entries(TIMES)) {
    test(`the message that asked for them deleted ${when}`, async () => {
      const at = await work();
      const asked = { team_id: "T0SENT", channel_id: HERE, ts: at.thread };
      await answered(
        at,
        { "out/a.csv": "clear", "out/payroll.csv": "secret" },
        { asked },
      );
      await bring(() => deleted(asked));
      await settle();
      expect(shown()).toEqual([]);
      expect(posts()).toHaveLength(1);
      expect(JSON.stringify(seen)).not.toContain("payroll");
    });
  }

  test("the message that asked for them deleted while the line that names them waited to go", async () => {
    const at = await work();
    const asked = { team_id: "T0SENT", channel_id: HERE, ts: at.thread };
    await answered(at, { "out/payroll.csv": "secret" }, { asked });
    await pass();
    await step();
    expect(await waiting()).toEqual([expect.stringContaining("payroll")]);
    await deleted(asked);
    await settle();
    expect(posts()).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain("payroll");
  });
});

describe("files whose steps were cut short", () => {
  test("those Slack has are not handed to it again for one that failed", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear", "out/b.csv": "clear" });
    slack.answers.bytes = [
      () => new Response("OK"),
      () => new Response("", { status: 500 }),
    ];
    await settle();
    expect([...slack.uploads.values()]).toEqual(["a.csv", "b.csv", "b.csv"]);
    expect(shown().map(({ files: posted }) => posted)).toEqual([
      [
        { id: "F0", title: "a.csv" },
        { id: "F2", title: "b.csv" },
      ],
    ]);
  });

  test("bytes Slack took before the post was queued go once, and so does the post", async () => {
    const at = await work();
    await answered(at, { "out/a.csv": "clear" });
    await pass();
    await step();
    // As a role that ended between the two leaves it.
    await client.exec("DELETE FROM slack_outbox WHERE kind = 'file_post'");
    await settle();
    expect(methods().filter((method) => method === "bytes")).toHaveLength(1);
    expect(shown()).toHaveLength(1);
    expect(await kept(at)).toEqual([]);
  });
});

test("a kind of row an image does not know waits, neither ended nor sent", async () => {
  const at = await work();
  await answered(at, { "out/a.csv": "clear" });
  await pass();
  // Last in the file: the database is without the check from here on.
  await client.exec(
    `ALTER TABLE slack_outbox DROP CONSTRAINT slack_outbox_kind_check;
     UPDATE session_sent_files SET next_at = now()`,
  );
  await step();
  // As this image's own rows look to the one before it.
  await client.exec(
    "UPDATE slack_outbox SET kind = 'later_kind' WHERE kind = 'file_post'",
  );
  await pass();
  await pass();
  expect(shown()).toEqual([]);
  await client.exec(
    "UPDATE slack_outbox SET kind = 'file_post' WHERE kind = 'later_kind'",
  );
  await settle();
  expect(shown()).toHaveLength(1);
  expect(await kept(at)).toEqual([]);
});
