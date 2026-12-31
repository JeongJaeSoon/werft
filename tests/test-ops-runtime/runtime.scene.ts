import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import {
  setUpChat,
  slackUserOf,
} from "../../scripts/seat-load/company-chat.ts";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  deleteAtEnd,
  deleteMadeAgents,
  e2eEnv,
  e2eOwnerCookie,
  poll,
  scripted,
} from "../e2e/client.ts";

/**
 * The conversation runtime of the installation run.sh deployed from a release
 * bundle with no option: mentions in the mock Slack, answered
 * whatever becomes of the runtime that runs them. The tests are one sequence.
 */
const { apiUrl } = e2eEnv({ needsMessages: false });
const project = process.env.E2E_COMPOSE_PROJECT ?? "";
const slackUrl = process.env.E2E_SLACK_URL ?? "";
const envFile = process.env.TEST_OPS_ENV_FILE ?? "";
const TAG = "rt";

type Posted = {
  ts: string;
  method: string;
  threadTs: string | null;
  userId: string | null;
  text: string;
};
type Try = { attempt: number; container: string; state: string; end: string };

let channel: { agentId: string; appId: string; id: string };

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${url}: ${response.status} ${text}`);
  return (text === "" ? null : JSON.parse(text)) as T;
}

async function testOps(...args: string[]) {
  const run = Bun.spawn([process.env.TEST_OPS_SCRIPT ?? "", ...args], {
    stdout: "inherit",
    stderr: "inherit",
  });
  expect(await run.exited).toBe(0);
}

/** The installation's runtime containers that run now, by their hostnames. */
async function runtimes(): Promise<string[]> {
  const ids = await docker([
    "ps",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    "label=com.docker.compose.service=conversation-runtime",
  ]);
  return ids.split("\n").filter((id) => id.trim() !== "");
}

async function sql(query: string): Promise<string[][]> {
  const out = await docker([
    "exec",
    await serviceContainer("postgres"),
    "sh",
    "-c",
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -c "$1"',
    "sh",
    query,
  ]);
  return out
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.split("|"));
}

/** Each turn of the thread's topic, in the order queued. */
async function triesOf(thread: string): Promise<Try[]> {
  const rows = await sql(`SELECT q.attempt, coalesce(r.seat, '-'), q.state,
      coalesce(t.decision, t.end_reason, q.outcome->>'reason', '-')
    FROM conversation_turn_queue q
    JOIN conversation_turns t ON t.id = q.turn_id
    JOIN conversation_topics p ON p.id = q.topic_id
    LEFT JOIN conversation_runtime_tokens r ON r.id = q.runtime_token_id
    WHERE p.slack_thread_ts = '${thread}' ORDER BY q.seq`);
  return rows.map(([attempt, container = "", state = "", end = ""]) => ({
    attempt: Number(attempt),
    container,
    state,
    end,
  }));
}

let mentions = 0;
/** A mention at the top of the channel; its answer is `answer <id>` after `ms`. */
async function mention(id: string, ms = 0): Promise<string> {
  mentions += 1;
  const ts = `${Math.floor(Date.now() / 1000)}.${String(mentions).padStart(6, "0")}`;
  const sent = await json<{ status: number }>(`${slackUrl}/fake/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: `http://api:3000/v1/slack/events/${channel.agentId}`,
      app_id: channel.appId,
      event_id: `Ev${TAG}${mentions}`,
      event: {
        type: "app_mention",
        user: slackUserOf(TAG, 0),
        channel: channel.id,
        ts,
        event_ts: ts,
        text: `<@U${channel.appId}BOT> ${scripted(
          id,
          [
            {
              delayMs: ms,
              tool: "mcp__conversation__reply",
              input: { body: `answer ${id}`, reason: "asked" },
            },
          ],
          "done",
        )}`,
      },
    }),
  });
  expect(sent.status).toBe(200);
  return ts;
}

/** Everything the agent posted, oldest first. */
const posted = async () =>
  (await json<{ messages: Posted[] }>(`${slackUrl}/fake/messages`)).messages;
const postsIn = async (thread: string) =>
  (await posted()).filter((post) => post.threadTs === thread);

const answered = (id: string, thread: string, ms = 240_000) =>
  poll(`the answer to ${id}`, ms, async () => {
    const posts = await postsIn(thread);
    return posts.some((post) => post.text.includes(`answer ${id}`))
      ? posts
      : null;
  });

/** The container whose runtime runs the thread's turn now. */
const runningOn = (thread: string) =>
  poll("a runtime with the turn", 60_000, async () => {
    const out = (await triesOf(thread)).find((row) => row.state === "leased");
    return out?.container ?? null;
  });

function show(name: string, posts: Posted[], tries: Try[]) {
  console.log(
    `${name}\n  tries: ${JSON.stringify(tries)}\n  posts: ${JSON.stringify(
      posts.map(({ method, userId, text }) => ({ method, userId, text })),
    )}`,
  );
}

/** The first try was lost with `container`, and another runtime answered next. */
function lostThenAnswered(tries: Try[], container: string) {
  expect(tries.map(({ attempt, end }) => ({ attempt, end }))).toEqual([
    { attempt: 1, end: "lease_expired" },
    { attempt: 2, end: "reply" },
  ]);
  expect(tries[0]?.container).toBe(container);
}

beforeAll(async () => {
  const cookie = await e2eOwnerCookie(apiUrl);
  const headers = {
    cookie,
    "content-type": "application/json",
    "x-requested-with": "werft-web",
  };
  const post = <T>(path: string, body: object) =>
    json<T>(`${apiUrl}${path}`, {
      method: "POST",
      headers: { ...headers, "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
  // The model connection, as an owner makes it; any key will do for the fake.
  const CONNECTIONS = "/v1/installation/settings/connections";
  const connection = { id: "scene", model: "claude-sonnet-5" };
  await post(CONNECTIONS, {
    id: connection.id,
    kind: "anthropic",
    endpoint: "http://fake-messages:4010",
    auth_kind: "api_key",
    value: crypto.randomUUID(),
    acknowledge_private: true,
  });
  await post(`${CONNECTIONS}/${connection.id}/models`, {
    add_models: [connection.model],
  });
  const me = await json<{ user: { id: string }; workspace: { id: string } }>(
    `${apiUrl}/v1/auth/me`,
    { headers },
  );
  const makeAgent = async (slug: string) => {
    const { team } = await post<{ team: { id: string } }>("/v1/teams", {
      name: slug,
    });
    await post(`/v1/teams/${team.id}/members`, { user_id: me.user.id });
    const made = await post<{
      agent: { id: string; activation_revision: number };
      versions: { id: string }[];
    }>("/v1/agents", {
      slug,
      name: slug,
      managing_team_id: team.id,
      monthly_budget_usd: 1_000,
      card: {
        role: "scene",
        instructions: "Do what the scripted prompt says.",
        language: "ko",
        model: connection.model,
        capabilities: { mcp: null },
        rules: [],
      },
    });
    deleteAtEnd(apiUrl, cookie, made.agent.id);
    const { settings } = await post<{ settings: { id: string } }>(
      `/v1/agents/${made.agent.id}/settings`,
      {
        version_id: made.versions[0]?.id,
        connection_id: connection.id,
      },
    );
    await post(`/v1/agents/${made.agent.id}/activate`, {
      settings_id: settings.id,
      expected_revision: made.agent.activation_revision,
    });
    return { agentId: made.agent.id };
  };
  const channels = await setUpChat({
    apiUrl,
    slackUrl,
    owner: { cookie },
    workspaceId: me.workspace.id,
    tag: TAG,
    chat: {
      channels: 1,
      people: 1,
      slots: 1,
      mentions: [],
      posts: [],
      replies: [],
    },
    makeAgent,
    person: () => ({ cookie }),
  });
  channel = channels[0] as typeof channel;
}, 120_000);
afterAll(deleteMadeAgents);

test("a new installation given no option runs one runtime, and it answers a mention", async () => {
  const running = await runtimes();
  console.log(`conversation runtimes after deploy: ${running.join(" ")}`);
  expect(running).toHaveLength(1);
  const thread = await mention("first");
  show("first", await answered("first", thread), await triesOf(thread));
});

test("with one runtime, a mention is answered though its process is killed", async () => {
  const thread = await mention("one-killed", 20_000);
  const container = await runningOn(thread);
  // From outside the container, as the kernel kills one out of memory:
  // Docker starts it again, which it does not after `docker kill`.
  const pid = (
    await docker(["inspect", "--format", "{{.State.Pid}}", container])
  ).trim();
  await docker([
    "run",
    "--rm",
    "--pid=host",
    "--user=0",
    "--cap-add=KILL",
    "--entrypoint=sh",
    (await docker(["inspect", "--format", "{{.Image}}", container])).trim(),
    "-c",
    `kill -9 ${pid}`,
  ]);
  const posts = await answered("one-killed", thread);
  const tries = await triesOf(thread);
  show("one-killed", posts, tries);
  lostThenAnswered(tries, container);
  expect(await runtimes()).toEqual([container]);
  const restarts = await docker([
    "inspect",
    "--format",
    "{{.RestartCount}}",
    container,
  ]);
  expect(restarts.trim()).toBe("1");
});

test("with two runtimes, a mention is answered though the container running it is killed", async () => {
  writeFileSync(
    envFile,
    `${readFileSync(envFile, "utf8")}\nCONVERSATION_RUNTIME_REPLICAS=2\n`,
  );
  await testOps("start");
  const before = await runtimes();
  expect(before).toHaveLength(2);
  const thread = await mention("two-killed", 20_000);
  const container = await runningOn(thread);
  expect(before).toContain(container);
  await docker(["kill", container]);
  const posts = await answered("two-killed", thread);
  const tries = await triesOf(thread);
  show("two-killed", posts, tries);
  lostThenAnswered(tries, container);
  const other = before.filter((id) => id !== container);
  expect(tries[1]?.container).toBe(other[0] as string);
  expect(await runtimes()).toEqual(other);
});

test("turned off there is no runtime, and a mention's thread is told it cannot be answered", async () => {
  await testOps("start", "--no-conversation-runtime");
  expect(await runtimes()).toEqual([]);
  const thread = await mention("turned-off");
  // Everyone in the thread is told that it waits, then that it ends.
  const posts = await poll("the line that it ends", 300_000, async () => {
    const all = await postsIn(thread);
    return all.length > 1 ? all : null;
  });
  // The line that it waited does not stay beside the one that it ended.
  const removed = await poll("the waiting line's removal", 60_000, async () => {
    const { deletions } = await json<{ deletions: { ts: string }[] }>(
      `${slackUrl}/fake/updates`,
    );
    const gone = posts.filter(({ ts }) => deletions.some((d) => d.ts === ts));
    return gone.length > 0 ? gone : null;
  });
  show("turned-off", posts, await triesOf(thread));
  const inThread = (text: string) =>
    expect.objectContaining({
      method: "chat.postMessage",
      userId: null,
      text: expect.stringContaining(text),
    });
  const { mentionWaiting, mentionExpiredShort } = SLACK_NOTICE_MESSAGES.ko;
  expect(posts).toEqual([
    inThread(mentionWaiting),
    inThread(mentionExpiredShort),
  ]);
  expect(removed).toEqual([posts[0] as Posted]);
  // No one is told anything alone, in the thread or beside the mention.
  expect(
    (await posted()).filter((post) => post.method === "chat.postEphemeral"),
  ).toEqual([]);
});

test("turned on again, it answers a mention sent while it was off", async () => {
  const thread = await mention("sent-while-off");
  await testOps("start", "--conversation-runtime");
  expect(await runtimes()).toHaveLength(2);
  const posts = await answered("sent-while-off", thread);
  show("sent-while-off", posts, await triesOf(thread));
  expect(posts).toHaveLength(1);
});
