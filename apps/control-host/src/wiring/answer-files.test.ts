// A file a thread's work made, from the agent's tool call to the answer people
// read: in a person's own conversation, a team's, the assistant's and Slack's.
// The tool, the worker's check and the step that posts are what the roles are
// wired with; only Slack and the object store stand in.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { AttemptId, SessionId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresChannelMemberStore,
  createPostgresDirectMessageReadStore,
  createPostgresDmTalkReadStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackOutboxStore,
  type Database,
} from "@werft-ai/db";
import { teamTalkScene } from "@werft-ai/db/testing/team-talk";
import { StructuredLogger } from "@werft-ai/observability";
import {
  callerFor,
  createDirectMessageReadService,
  SecretKey,
  sendFilesPart,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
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

const PATH = "out/report.xlsx";
const ANSWER = "Here is the report.";
const BYTES = new TextEncoder().encode("the report");

let client: PGlite;
let db: Database;
let secretKey: SecretKey;
type Scene = Awaited<ReturnType<typeof teamTalkScene>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  secretKey = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
}, 60_000);

afterAll(() => client.close());

/** What Slack was asked, and its answers, all of them well. */
const asked: { method: string; body: Record<string, unknown> }[] = [];
const slackFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(input);
  const method = url.pathname.split("/").at(-1) ?? "";
  const sent = String(init?.body ?? "");
  const body = sent.startsWith("{")
    ? JSON.parse(sent)
    : Object.fromEntries(new URLSearchParams(sent));
  asked.push({ method, body });
  return Response.json({
    ok: true,
    channel: { id: body.channel, is_im: true },
    file_id: "F0REPORT",
    upload_url: "http://slack.invalid/upload/bytes",
  });
}) as typeof fetch;

const wired = () => {
  const deps = {
    db,
    apiUrl: "http://slack.invalid/api/",
    fetch: slackFetch,
    appStore: createPostgresSlackAppStore(db, secretKey),
    secrets: () => createPostgresSecretStore(db, secretKey),
    logger: new StructuredLogger({ sinks: [] }),
  };
  return {
    ...deps,
    access: wireAuthorization(deps),
    consoleOrigin: "https://werft.example",
    secretKey,
  };
};

/** One pass of the slack role over the rows that wait to go. */
async function postsWhatWaits() {
  const deps = wired();
  const slack = createSlackBotApi(slackApiOptions(deps));
  const posting = { slack, botToken: async () => randomUUID() };
  await drainSlackOutbox({
    ...posting,
    outbox: createPostgresSlackOutboxStore(db),
    delivery: createRowDelivery({
      ...posting,
      consoleOrigin: deps.consoleOrigin,
    }),
    sharingOf: slackOutboxSharing({ ...deps, slack }),
    members: wireSlackChannelMembers({
      ...deps,
      store: createPostgresChannelMemberStore(db),
    }),
    ...wireOutboxReadChecks(deps, new AbortController().signal),
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: deps.consoleOrigin,
    batchSize: 30,
    leaseMs: 30_000,
    deadline: Date.now() + 20_000,
  });
}

const objects = new Map<string, Uint8Array>();

/**
 * The first turn of the work runs, hands the file over by the agent's tool,
 * ends with its answer, and its worker has checked the file's bytes.
 */
async function makesReport(scene: Scene, session: string) {
  const sessionId = session as SessionId;
  const attemptId = `att-${session}-1` as AttemptId;
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation,
       desired_state, observed_state)
     VALUES ($2, $1, 'local_docker', 1, 'running', 'running')`,
    [session, `exec-${session}`],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at,
       checks_files)
     VALUES ($3, $1, $2, 0, 1, 0, 'running', now() + interval '1 hour', true)`,
    [session, `exec-${session}`, attemptId],
  );
  await client.query(
    `UPDATE turns SET status = 'running', attempt_id = $2
     WHERE session_id = $1 AND sequence = 1`,
    [session, attemptId],
  );

  const key = `${session}/report`;
  objects.set(key, BYTES);
  const made = {
    path: PATH,
    key,
    bytes: BYTES.byteLength,
    sha256: createHash("sha256").update(BYTES).digest("hex"),
  };
  const { tool, gateway } = wireSentFiles(
    wired(),
    {
      readOutputs: async () =>
        ({ status: "ready", revision: 1, outputs: [made] }) as never,
    },
    {
      stream: async (at) => {
        const bytes = objects.get(at);
        return bytes && new Blob([Buffer.from(bytes)]).stream();
      },
      head: async (at) => {
        const bytes = objects.get(at);
        return bytes && { bytes: bytes.byteLength, version: "v1" };
      },
      putImmutable: async (at, body) => {
        if (body instanceof Uint8Array) throw new Error("a whole body");
        const parts: Uint8Array[] = [];
        for await (const part of body.open()) parts.push(part);
        objects.set(at, new Uint8Array(Buffer.concat(parts)));
        return { outcome: "created", version: "v1" };
      },
    },
  );
  if (!tool.fileSender || !gateway.sentFiles) throw new Error("not wired");
  const [send] = sendFilesPart(tool.fileSender).tools ?? [];
  const call = { sessionId, attemptId, requestId: randomUUID() };
  const said = await send?.call({ paths: [PATH] }, call);
  expect(said?.isError).toBeUndefined();

  await client.query(
    `INSERT INTO checkpoints (session_id, revision, manifest_ref,
       manifest_sha256, turn_id)
     SELECT session_id, 1, 'manifest', 'made-up', id FROM turns
     WHERE session_id = $1 AND sequence = 1`,
    [session],
  );
  await scene.work.ended(session, 1, ANSWER);
  const ran = { sessionId, attemptId, turn: 1 };
  const { files } = await gateway.sentFiles.toCheck(ran);
  await gateway.sentFiles.checked(
    ran,
    files.map(({ id }) => ({ id, found: "clear" })),
  );
}

type Item = {
  kind: string;
  text?: string | null;
  sent_files?: readonly { path: string; state: string }[] | undefined;
};
/** Each answer of a talk as its people read it, with what hangs under it. */
const answers = ({ items }: { items: readonly Item[] }) =>
  items.flatMap(({ kind, text, sent_files }) =>
    kind === "answer"
      ? [[text, sent_files?.map(({ path, state }) => [path, state])]]
      : [],
  );
const UNDER_THE_ANSWER = [[ANSWER, [[PATH, "ready"]]]];

const ownTalk = (scene: Scene, userId: string) =>
  createDirectMessageReadService({
    authorization: scene.authorization,
    store: createPostgresDirectMessageReadStore(db),
    talks: createPostgresDmTalkReadStore(db),
    postTexts: { texts: async () => new Map() },
    agents: { get: async () => null },
    catalog: { connections: {} },
    runtimeKinds: [],
    channelNames: async () => new Set(),
  }).readTalk(
    callerFor(
      userPrincipal(userId, scene.workspaceId, "member"),
      { kind: "web" },
      "r",
    ),
    scene.agentId,
    { limit: 50 },
  );

test.each([
  ["an agent", "agent"],
  ["the assistant", "assistant"],
] as const)(
  "is under the answer in a person's own conversation with %s",
  async (_, kind) => {
    const scene = await teamTalkScene(db, { kind });
    const dm = await scene.person({ linked: false });
    const { sessionId } = await scene.work.askedFor(dm, "make the report");
    await makesReport(scene, sessionId);
    expect(answers(await ownTalk(scene, dm.userId))).toEqual(UNDER_THE_ANSWER);
  },
);

test("is under the answer in a team's conversation, for each of the team", async () => {
  const scene = await teamTalkScene(db);
  const [asker, mate] = [await scene.teammate(), await scene.teammate()];
  const { sessionId } = await scene.work.askedFor(
    await scene.write(asker),
    "make the report",
  );
  await makesReport(scene, sessionId);
  for (const who of [asker, mate])
    expect(answers(await scene.readAs(who))).toEqual(UNDER_THE_ANSWER);
});

test("is under the answer in the Slack thread", async () => {
  const scene = await teamTalkScene(db);
  const dm = await scene.person();
  const { sessionId } = await scene.work.linkedThread(dm, "make the report");
  const app = (
    await client.query<{ id: string }>(
      `UPDATE slack_apps SET bot_scopes = '{chat:write,files:write}'
       WHERE agent_id = $1 RETURNING id`,
      [scene.agentId],
    )
  ).rows[0]?.id;
  if (app === undefined) throw new Error("no app");
  await createPostgresSecretStore(db, secretKey).put(
    {
      workspaceId: scene.workspaceId,
      owner: { kind: "slack_app", id: app },
      purpose: "slack_bot_token",
    },
    randomUUID(),
  );
  await makesReport(scene, sessionId);
  // Slack has the answer.
  const { rows } = await client.query<{ thread: string }>(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
       installation_id, kind, channel_id, thread_ts, body, dedupe_key,
       session_id, session_link_id, status, slack_ts)
     SELECT gen_random_uuid(), l.workspace_id, l.agent_id, $2,
       l.installation_id, 'reply', l.channel_id, l.thread_id, $3,
       'reply:' || l.id || ':1', l.session_id, l.id, 'sent', '950.000001'
     FROM session_links l WHERE l.session_id = $1
     RETURNING thread_ts AS thread`,
    [sessionId, app, JSON.stringify({ text: ANSWER })],
  );
  asked.length = 0;
  const step = wireSentFilesStep(
    wired(),
    { get: async (key: string) => objects.get(key) } as never,
    new AbortController().signal,
  );
  while ((await step()) > 0);
  await postsWhatWaits();
  expect(
    asked.filter(({ method }) => method === "files.completeUploadExternal"),
  ).toEqual([
    {
      method: "files.completeUploadExternal",
      body: {
        channel_id: dm.channelId,
        thread_ts: rows[0]?.thread,
        files: [{ id: "F0REPORT", title: "report.xlsx" }],
      },
    },
  ]);
});
