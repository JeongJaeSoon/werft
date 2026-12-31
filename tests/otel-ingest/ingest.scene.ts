import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CONVERSATION_RUNTIME_ENROLL_SOCKET,
  type ConversationRuntimeTokens,
  connectMonitoringResponseSchema,
  monitoringResponseSchema,
  testMonitoringResponseSchema,
} from "@werft-ai/contracts";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import { WIRE_VALUES, type WireValueShape } from "@werft-ai/system/wire-values";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  Api,
  bash,
  deleteMadeAgents,
  E2E_AGENT_SLUG,
  e2eOwnerBody,
  e2eOwnerCookie,
  e2eStack,
  poll,
  scripted,
  write,
} from "../e2e/client.ts";

/**
 * What the api sends a monitoring tool, on the stack tests/e2e/run.sh
 * --otel-ingest started, read at the collector it names in the environment
 * ($OTEL_INGEST_OUT/*.jsonl): a session worker's spans arrive through the
 * ingest listener, and the conversation runtime's lane takes a span only
 * under the turn's own lease and a live runtime token. A refused request
 * leaves no span at the collector. That collector is the connection the
 * console starts with; no session waits for it, or has its words sent to it.
 * What an engine writes about itself goes to a second address of it, through
 * the connection an owner makes for that engine.
 */
const env = await e2eStack();
const api = new Api(env);
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;
const spansFile = join(process.env.OTEL_INGEST_OUT ?? "", "spans.jsonl");

type Attribute = { key: string; value: { stringValue?: string } };
type Exported = {
  resource: Record<string, string | undefined>;
  traceId: string;
  spanId: string;
};

/** Every span the collector has written so far, with its resource. */
function exported(): Exported[] {
  let text = "";
  try {
    text = readFileSync(spansFile, "utf8");
  } catch {
    return [];
  }
  const out: Exported[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const request = JSON.parse(line) as {
      resourceSpans?: {
        resource?: { attributes?: Attribute[] };
        scopeSpans?: { spans?: { traceId: string; spanId: string }[] }[];
      }[];
    };
    for (const rs of request.resourceSpans ?? []) {
      const resource = Object.fromEntries(
        (rs.resource?.attributes ?? []).map((a) => [
          a.key,
          a.value.stringValue,
        ]),
      );
      for (const scope of rs.scopeSpans ?? []) {
        for (const span of scope.spans ?? []) {
          out.push({
            resource,
            traceId: span.traceId.toLowerCase(),
            spanId: span.spanId.toLowerCase(),
          });
        }
      }
    }
  }
  return out;
}

const exportedSpan = (spanId: string) =>
  poll(`span ${spanId} at the collector`, 60_000, async () => {
    return exported().find((span) => span.spanId === spanId) ?? null;
  });

/** psql in the stack's postgres container; one row, fields space-separated. */
async function psql(query: string): Promise<string> {
  const out = await docker([
    "exec",
    await serviceContainer("postgres"),
    "sh",
    "-c",
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F " " -c "$1"',
    "sh",
    query,
  ]);
  return out.trim();
}

const hex = (bytes: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");

/** One span of `traceId` as OTLP/JSON, under a span id of its own. */
function traceBody(traceId: string, spanId: string) {
  const now = BigInt(Date.now()) * 1_000_000n;
  return {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            scope: { name: "otel-ingest-scene" },
            spans: [
              {
                traceId,
                spanId,
                name: "otel-ingest-scene",
                kind: 1,
                startTimeUnixNano: String(now - 1_000_000n),
                endTimeUnixNano: String(now),
              },
            ],
          },
        ],
      },
    ],
  };
}

const POST = `const r = await fetch(process.env.SCENE_URL, {
  method: "POST",
  ...(process.env.SCENE_UNIX ? { unix: process.env.SCENE_UNIX } : {}),
  headers: { ...JSON.parse(process.env.SCENE_HEADERS), "content-type": "application/json" },
  body: process.env.SCENE_BODY,
});
console.log(JSON.stringify({ status: r.status, body: await r.text() }));`;

/**
 * A POST from inside the api container, as the runtime's requests reach the
 * listeners, and where the enrolment socket is mounted. Headers and body go
 * in by environment, never an argument: a bearer is among them, and neither
 * it nor an answer carrying one is logged.
 */
async function post(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  unix?: string,
): Promise<{ status: number; body: string }> {
  const values: Record<string, string> = {
    SCENE_URL: url,
    SCENE_HEADERS: JSON.stringify(headers),
    SCENE_BODY: JSON.stringify(body),
    ...(unix === undefined ? {} : { SCENE_UNIX: unix }),
  };
  const run = Bun.spawn(
    [
      "docker",
      "exec",
      ...Object.keys(values).flatMap((name) => ["-e", name]),
      await serviceContainer("api"),
      "bun",
      "-e",
      POST,
    ],
    { env: { ...process.env, ...values }, stdout: "pipe", stderr: "pipe" },
  );
  const [out, err] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  if ((await run.exited) !== 0) throw new Error(`POST ${url} failed: ${err}`);
  return JSON.parse(out.trim().split("\n").at(-1) ?? "");
}

/** POST /v1/traces to the ingest listener under `bearer`. */
const ingest = (
  bearer: string,
  headers: Record<string, string>,
  body: unknown,
) =>
  post(
    "http://127.0.0.1:4319/v1/traces",
    { ...headers, authorization: `Bearer ${bearer}` },
    body,
  );

type Runtime = { runtimeId: string; bearer: string; tokenId: string };

/**
 * A runtime enrolled through the Compose socket, as the conversation runtime
 * enrols at start: its bearer is in this answer alone.
 */
async function enroll(seat: string): Promise<Runtime> {
  const runtimeId = crypto.randomUUID();
  const answer = await post(
    "http://api/internal/conversation-runtime/enroll",
    {},
    { runtime_id: runtimeId, seat },
    CONVERSATION_RUNTIME_ENROLL_SOCKET,
  );
  if (answer.status !== 200) {
    throw new Error(`enrolment answered ${answer.status}: ${answer.body}`);
  }
  const enrolled = JSON.parse(answer.body) as {
    token: string;
    token_id: string;
  };
  return { runtimeId, bearer: enrolled.token, tokenId: enrolled.token_id };
}

type Lease = { turnId: string; runtimeId: string; leaseId: string };
const leaseHeaders = (lease: Lease) => ({
  "x-werft-conversation-turn-id": lease.turnId,
  "x-werft-conversation-runtime-id": lease.runtimeId,
  "x-werft-conversation-lease-id": lease.leaseId,
});

/** The next queued turn, leased to `runtime` the way the runtime polls. */
const claim = (runtime: Runtime) =>
  poll("a turn leased to the scene's runtime", 120_000, async () => {
    const answer = await post(
      "http://127.0.0.1:3200/internal/conversation-runtime/next-turn",
      { authorization: `Bearer ${runtime.bearer}` },
      { runtime_id: runtime.runtimeId, wait_ms: 5_000 },
    );
    if (answer.status !== 200) {
      throw new Error(`next-turn answered ${answer.status}: ${answer.body}`);
    }
    const { turn } = JSON.parse(answer.body) as {
      turn: { turn_id: string; lease_id: string } | null;
    };
    return turn === null
      ? null
      : {
          turnId: turn.turn_id,
          runtimeId: runtime.runtimeId,
          leaseId: turn.lease_id,
        };
  });

let cookie: string | undefined;

/** A call to the public API as the e2e owner's console makes it. */
async function web(method: string, path: string, body?: unknown) {
  cookie ??= await e2eOwnerCookie(env.apiUrl);
  const response = await fetch(`${env.apiUrl}${path}`, {
    method,
    headers: {
      cookie,
      "x-requested-with": "werft-web",
      ...(method === "GET" ? {} : { "idempotency-key": crypto.randomUUID() }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  }
  return text === "" ? null : JSON.parse(text);
}

const SIGNALS = ["logs", "metrics", "traces"] as const;
const COLLECTOR = {
  destination: "custom",
  endpoint: "http://otel-collector:4318",
};
const EVERYTHING = { target: COLLECTOR, signals: [...SIGNALS] };

/** All the collector has written of one signal, as text. */
function received(
  signal: (typeof SIGNALS)[number],
  from: "" | "engine-" = "",
): string {
  const file = signal === "traces" ? "spans" : signal;
  try {
    return readFileSync(
      join(dirname(spansFile), `${from}${file}.jsonl`),
      "utf8",
    );
  } catch {
    return "";
  }
}

const allReceived = (from?: "engine-") =>
  SIGNALS.map((signal) => received(signal, from)).join("\n");

const monitoring = async (method: "GET" | "DELETE") =>
  monitoringResponseSchema.parse(await web(method, "/v1/monitoring"))
    .connection;

const ENGINE = "claude_agent_sdk";
const ENGINE_PATH = `/v1/monitoring/engines/${ENGINE}`;
const ENGINE_KEY = hex(24);

async function connectEngine(includeContent: boolean): Promise<void> {
  const seen = await engineConnection();
  const answer = connectMonitoringResponseSchema.parse(
    await web("PUT", ENGINE_PATH, {
      target: { destination: "custom", endpoint: "http://otel-collector:4320" },
      signals: [...SIGNALS],
      credential: `Bearer ${ENGINE_KEY}`,
      include_content: includeContent,
      expected_revision: seen?.revision,
    }),
  );
  expect(answer).toMatchObject({
    outcome: "connected",
    connection: { include_content: includeContent, state: "connected" },
  });
}

const engineConnection = async () =>
  monitoringResponseSchema
    .parse(await web("GET", "/v1/monitoring"))
    .engines.find((one) => one.engine === ENGINE)?.connection;

/** A session's script with a mark at each place it has words in. */
function marked(
  id: string,
  { more = [], finalMs }: { more?: string[]; finalMs?: number } = {},
) {
  const [prompt, command, output, path, file, answer] = [
    "prompt",
    "command",
    "output",
    "path",
    "file",
    "answer",
  ].map((place) => `mark${place}${hex(6)}`) as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  // The output's mark is in no command.
  const reversed = [...output].reverse().join("");
  return {
    marks: { prompt, command, output, path, file, answer },
    // The prompt's is beside the script's id, which the fake model names its
    // tool calls after as no real one would.
    message: scripted(
      id,
      [
        bash(`echo ${command}; echo ${reversed} | rev`),
        bash(`cat /nowhere/${path}`),
        write(`/workspace/${path}.txt`, `${file}\n`),
        ...more.map(bash),
      ],
      `done ${answer}`,
      finalMs,
    ).replace("{", `{"note":"${prompt}",`),
  };
}

const placesIn = (text: string, marks: Record<string, string>) =>
  Object.entries(marks)
    .filter(([, mark]) => text.includes(mark))
    .map(([place]) => place);

async function started(message: string): Promise<string> {
  const created = await api.createSession(message);
  expect(created.status).toBe(201);
  return created.body.session_id;
}

/** A session whose first turn has completed. */
async function completed(message: string): Promise<string> {
  const sessionId = await started(message);
  expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
  return sessionId;
}

let dmAgentId: string | undefined;

/** The suite's agent, opened to direct messages. */
async function dmAgent(): Promise<string> {
  if (dmAgentId !== undefined) return dmAgentId;
  const { items } = (await web("GET", "/v1/agents?limit=100")) as {
    items: { id: string; slug: string }[];
  };
  const agentId = items.find((agent) => agent.slug === E2E_AGENT_SLUG)?.id;
  if (agentId === undefined) throw new Error("e2eStack made no agent");
  await web("PUT", `/v1/agents/${agentId}/dm/settings`, { dm_enabled: true });
  for (const rollout of ["shadow", "on"]) {
    await web("POST", `/v1/agents/${agentId}/slack/conversation/rollout`, {
      rollout,
    });
  }
  dmAgentId = agentId;
  return agentId;
}

/** A direct message on a topic of its own, which the agent answers. */
async function directMessage(id: string, note: string, answer: string) {
  const spec = JSON.stringify({
    note,
    id,
    steps: [
      {
        tool: "mcp__conversation__reply",
        input: { body: answer, reason: "asked directly" },
      },
    ],
    final: "done",
  });
  await web("POST", `/v1/agents/${await dmAgent()}/dm/messages`, {
    topic_id: null,
    client_message_id: `${id}-${hex(4)}`,
    body: `GATE-SPEC ${spec}`,
  });
}

/** A direct message that has been answered, with a mark in each's words. */
async function answeredDm(id: string) {
  const since = await psql("select now()");
  const said = { message: `marksaid${hex(6)}`, reply: `markreply${hex(6)}` };
  await directMessage(id, said.message, said.reply);
  const conversationId = await poll("the turn to end", 180_000, async () => {
    const ended = await psql(
      `select conversation_id from conversation_turns where ended_at is not null and created_at > '${since}'`,
    );
    return ended === "" ? null : ended;
  });
  return { said, conversationId };
}

let lease: Lease | undefined;
let runtime: Runtime | undefined;

test(
  "a session worker's spans reach the collector through the ingest listener",
  async () => {
    const created = await api.createSession(
      scripted("otel-ingest-1", [bash("echo traced")], "traced"),
    );
    expect(created.status).toBe(201);
    const sessionId = created.body.session_id;
    expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
    const traceId = turnTraceId(sessionId, 1);
    // The execution id is stamped on the resource by the ingest listener
    // alone: the api's own spans of the turn carry none.
    const span = await poll(
      "the worker's span of turn 1 at the collector",
      60_000,
      async () =>
        exported().find(
          (one) =>
            one.traceId === traceId &&
            one.resource["werft.execution_id"] !== undefined,
        ) ?? null,
    );
    expect(span.resource["werft.execution_id"]).toBeTruthy();
  },
  TIMEOUT,
);

test(
  "[보안] the environment's collector is sent traces alone until the console adds the rest, and no word of a session is in any of it",
  async () => {
    const carried = await monitoring("GET");
    expect(carried).toMatchObject({
      target: COLLECTOR,
      from_environment: true,
      state: "connected",
    });
    expect(carried?.signals.map((one) => one.signal)).toEqual(["traces"]);
    expect([received("logs"), received("metrics")]).toEqual(["", ""]);

    const answer = connectMonitoringResponseSchema.parse(
      await web("PUT", "/v1/monitoring", {
        ...EVERYTHING,
        expected_revision: carried?.revision,
      }),
    );
    expect(answer).toMatchObject({
      outcome: "connected",
      connection: { from_environment: false, state: "connected" },
    });

    const { marks, message } = marked("otel-ingest-marked");
    const sessionId = await completed(message);

    await poll("logs of the session at the collector", 60_000, async () =>
      received("logs").includes(sessionId) ? true : null,
    );
    for (const service of ["werft-api", "werft-worker", "werft-scheduler"]) {
      await poll(`a line of ${service} at the collector`, 60_000, async () =>
        received("logs").includes(`"${service}"`) ? true : null,
      );
    }
    await poll("the worker's spans at the collector", 60_000, async () =>
      exported().some(
        (one) =>
          one.traceId === turnTraceId(sessionId, 1) &&
          one.resource["werft.execution_id"] !== undefined,
      )
        ? true
        : null,
    );
    // Two turns of the metrics after the session ended.
    const before = received("metrics").split("\n").length;
    await poll("metrics at the collector", 200_000, async () => {
      const text = received("metrics");
      return text.includes('"werft.turns"') &&
        text.split("\n").length >= before + 2
        ? true
        : null;
    });
    expect(placesIn(allReceived(), marks)).toEqual([]);
  },
  TIMEOUT,
);

/** Waits for each signal of an engine under the id the server put on it. */
async function engineSent(key: string, id: string, agentId: string) {
  const stamp = (name: string, value: string) =>
    `{"key":"${name}","value":{"stringValue":"${value}"}}`;
  for (const signal of SIGNALS) {
    const lines = await poll(
      `${signal} of ${key} ${id} at the engine's address`,
      240_000,
      async () => {
        const found = received(signal, "engine-")
          .split("\n")
          .filter((line) => line.includes(stamp(key, id)));
        return found.length > 0 ? found : null;
      },
    );
    expect(lines.join("\n")).toContain(stamp("werft.agent_id", agentId));
  }
}

test(
  "a session saved before the engine was connected goes on and sends",
  async () => {
    const sessionId = await completed(
      scripted("otel-ingest-saved", [bash("echo saved")], "saved"),
    );
    const saved = await api.sessionUntil(
      sessionId,
      "has saved turn 1",
      (s) => s.durability.last_checkpointed_turn_id === "1",
    );
    const pause = await api.control(sessionId, "pause", {
      expected_revision: saved.revision,
      reason: "otel-ingest",
    });
    expect(pause.status).toBe(202);
    const paused = await api.sessionUntil(
      sessionId,
      "is paused",
      (s) => s.admission_state === "paused",
    );
    await connectEngine(false);
    const resume = await api.control(sessionId, "resume", {
      expected_revision: paused.revision,
    });
    expect(resume.status).toBe(202);
    await api.sessionUntil(
      sessionId,
      "is active again",
      (s) => s.admission_state === "active",
    );
    const next = await api.send(
      sessionId,
      scripted("otel-ingest-resumed", [bash("echo on")], "went on"),
    );
    expect((await api.settleAllowing(sessionId, next.turn_id)).status).toBe(
      "completed",
    );
    const [call] = await api.modelCalls("otel-ingest-resumed");
    expect(call?.history).toContain("otel-ingest-saved");
    await engineSent("werft.session_id", sessionId, env.agentId);
  },
  TIMEOUT,
);

test(
  "[보안] an engine's data arrives under the session's or the conversation's id without a word of either, or whose account it is",
  async () => {
    const { marks, message } = marked("otel-ingest-engine");
    const sessionId = await completed(message);
    const { said, conversationId } = await answeredDm("otel-ingest-talk");
    await engineSent("werft.session_id", sessionId, env.agentId);
    await engineSent("werft.conversation_id", conversationId, await dmAgent());
    const all = allReceived("engine-");
    expect(placesIn(all, { ...marks, ...said })).toEqual([]);
    expect(all).not.toMatch(/"key":"(user|organization|host)\./);
    expect(all).not.toContain(e2eOwnerBody("").email);
  },
  TIMEOUT,
);

const { runToken } = WIRE_VALUES;
/** Every token Werft makes that is told by how it starts. */
const TOKEN = new RegExp(
  `(${Object.values<WireValueShape>(WIRE_VALUES)
    .filter(({ masked, prefix }) => masked && /^[a-z-]+[_-]$/.test(prefix))
    .map(({ prefix }) => prefix)
    .join("|")})[A-Za-z0-9_-]{20,}`,
);

/** What `script` prints as root over every process of the container. */
async function asRoot(container: string, script: string, input = "") {
  const run = Bun.spawn(
    [
      ...["docker", "exec", "-i", "--privileged", "-u", "0"],
      ...[container, "sh", "-c", script],
    ],
    { stdin: new Blob([input]), stdout: "pipe", stderr: "ignore" },
  );
  return new Response(run.stdout).text();
}

test(
  "[보안] with conversations and code included a session's every word arrives with tokens masked and a direct message's none, and the container holds neither the connection nor the session's own credential",
  async () => {
    await connectEngine(true);
    const { marks, message } = marked("otel-ingest-content", {
      // The proxy's address has a token of the session in it.
      more: ['echo "through $HTTPS_PROXY"'],
      finalMs: 30_000,
    });
    const sessionId = await started(message);
    const settled = api.settleAllowing(sessionId, "1");
    // The worker and its engine wait for the last answer meanwhile.
    await api.modelCallSeen("otel-ingest-content", 4);
    const container = (
      await docker([
        "ps",
        "-q",
        "--filter",
        `label=werft.session-id=${sessionId}`,
      ])
    ).trim();
    const held = `${ENGINE_KEY}|otel-collector|${runToken.prefix}[A-Za-z0-9_-]{20,}`;
    const processes = await asRoot(
      container,
      "cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline | tr '\\0' '\\n'",
    );
    // The switch and the script's own file show that each look can see.
    expect(processes).toContain("OTEL_LOG_USER_PROMPTS=1");
    expect(new RegExp(held).test(processes)).toBe(false);
    const files = await asRoot(
      container,
      "grep -raohE -f - /home /root /run /tmp /var /workspace | sort -u",
      `${held}|${marks.file}`,
    );
    expect(files.trim() === marks.file).toBe(true);
    const lines = await docker(["logs", container]);
    expect(lines).toContain(sessionId);
    expect(new RegExp(held).test(lines)).toBe(false);
    expect((await settled).status).toBe("completed");

    await poll("every word at the engine's address", 240_000, async () =>
      placesIn(allReceived("engine-"), marks).length ===
      Object.keys(marks).length
        ? true
        : null,
    );
    const { said, conversationId } = await answeredDm("otel-ingest-talk-on");
    await engineSent("werft.conversation_id", conversationId, await dmAgent());
    const all = allReceived("engine-");
    expect(placesIn(all, said)).toEqual([]);
    expect(all).toMatch(/through https?:\/\/[^\s"]*\[REDACTED/);
    expect(TOKEN.test(all)).toBe(false);
  },
  TIMEOUT,
);

test(
  "the runtime lane takes a span under the turn's lease and refuses another lease (403)",
  async () => {
    // The stack's own runtime has to have enrolled by itself: the scene's
    // enrolment below would pass without the socket mounted on it.
    const container = await serviceContainer("conversation-runtime");
    const seat = (await docker(["exec", container, "hostname"])).trim();
    await poll("the stack's runtime to enrol", 60_000, async () => {
      const { tokens } = (await web(
        "GET",
        "/v1/conversation-runtime-tokens",
      )) as ConversationRuntimeTokens;
      return (
        tokens.find(
          (one) => one.seat === seat && one.enrolled_via === "socket",
        ) ?? null
      );
    });
    // The scene is the runtime that leases the DM turn: the stack's own
    // runtime would take it first, and its bearer never leaves its memory.
    await docker(["stop", container]);
    runtime = await enroll("otel-ingest-scene");
    await directMessage("otel-ingest-dm", "leased", "traced answer");
    lease = await claim(runtime);
    const row = await psql(
      `select q.runtime_id from conversation_turn_queue q where q.turn_id = '${lease.turnId}' and q.lease_id = '${lease.leaseId}'`,
    );
    expect(row).toBe(runtime.runtimeId);
    const traceId = conversationTurnTraceId(lease.turnId);

    const held = hex(8);
    const taken = await ingest(
      runtime.bearer,
      leaseHeaders(lease),
      traceBody(traceId, held),
    );
    expect(taken).toEqual({ status: 200, body: "{}" });
    const span = await exportedSpan(held);
    expect(span.traceId).toBe(traceId);
    expect(span.resource["werft.conversation_runtime_id"]).toBe(
      runtime.runtimeId,
    );

    const foreign = hex(8);
    const refused = await ingest(
      runtime.bearer,
      leaseHeaders({ ...lease, leaseId: crypto.randomUUID() }),
      traceBody(traceId, foreign),
    );
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body).error.code).toBe("FORBIDDEN");
    // Enrolled, but holding no lease of the turn.
    const other = await enroll("otel-ingest-scene-other");
    const unleased = hex(8);
    const stranger = await ingest(
      other.bearer,
      leaseHeaders({ ...lease, runtimeId: other.runtimeId }),
      traceBody(traceId, unleased),
    );
    expect(stranger.status).toBe(403);
    expect(JSON.parse(stranger.body).error.code).toBe("FORBIDDEN");
    // The export queue keeps order: once a span sent after them is out, a
    // refused span that had got in would be out too.
    const after = hex(8);
    expect(
      (
        await ingest(
          runtime.bearer,
          leaseHeaders(lease),
          traceBody(traceId, after),
        )
      ).status,
    ).toBe(200);
    await exportedSpan(after);
    expect(
      exported().filter((one) => [foreign, unleased].includes(one.spanId)),
    ).toEqual([]);
  },
  TIMEOUT,
);

test(
  "a runtime token taken back is refused (401)",
  async () => {
    if (lease === undefined || runtime === undefined) {
      throw new Error("the lease test did not run");
    }
    await web(
      "POST",
      `/v1/conversation-runtime-tokens/${runtime.tokenId}/revoke`,
    );
    const traceId = conversationTurnTraceId(lease.turnId);
    const revoked = hex(8);
    const refused = await ingest(
      runtime.bearer,
      leaseHeaders(lease),
      traceBody(traceId, revoked),
    );
    expect(refused.status).toBe(401);
    expect(JSON.parse(refused.body).error.code).toBe("UNAUTHORIZED");
    // Nothing after it to wait on in this lane: the accepted span above came
    // out within a second, so 15 s is ample.
    await Bun.sleep(15_000);
    expect(exported().filter((one) => one.spanId === revoked)).toEqual([]);
  },
  TIMEOUT,
);

test(
  "a collector that is gone holds up no session, is said to fail and is sent to again once back; disconnected, it is sent nothing",
  async () => {
    const turn = (id: string) =>
      completed(scripted(`otel-ingest-${id}`, [bash("echo on")], "on"));
    const collector = await serviceContainer("otel-collector");
    await docker(["stop", collector]);
    await turn("away");
    const failing = await poll(
      "the card to say it fails",
      120_000,
      async () => {
        const connection = await monitoring("GET");
        return connection?.state === "failing" ? connection : null;
      },
    );
    for (const one of failing.signals) {
      expect(["unreachable", "timed_out"]).toContain(one.failure?.reason ?? "");
      expect(one.last_sent_at).not.toBeNull();
    }
    await poll("the engine's card to say so too", 120_000, async () =>
      (await engineConnection())?.state === "failing" ? true : null,
    );
    // A change that does not go through leaves the connection as it is.
    expect(
      connectMonitoringResponseSchema.parse(
        await web("PUT", "/v1/monitoring", {
          ...EVERYTHING,
          signals: ["traces"],
          expected_revision: failing.revision,
        }),
      ).outcome,
    ).not.toBe("connected");
    expect((await monitoring("GET"))?.signals).toHaveLength(3);

    await docker(["start", collector]);
    await poll("a test to go through", 60_000, async () => {
      const { results } = testMonitoringResponseSchema.parse(
        await web("POST", "/v1/monitoring/test"),
      );
      return results.every((one) => one.failure === null) ? true : null;
    });
    const back = await turn("back");
    await poll("the logs to go on", 120_000, async () =>
      received("logs").includes(back) ? true : null,
    );
    expect((await monitoring("GET"))?.state).toBe("connected");
    await engineSent("werft.session_id", back, env.agentId);

    expect(await monitoring("DELETE")).toBeNull();
    await web("DELETE", ENGINE_PATH);
    expect(await engineConnection()).toBeNull();
    const after = await turn("disconnected");
    // The lines of the session before were out within seconds.
    await Bun.sleep(15_000);
    expect(allReceived()).not.toContain(after);
    expect(allReceived("engine-")).not.toContain(after);
  },
  TIMEOUT,
);
