import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { conversationTurnTraceId, turnTraceId } from "@werft-ai/observability";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  Api,
  bash,
  deleteMadeAgents,
  E2E_AGENT_SLUG,
  e2eOwnerCookie,
  e2eStack,
  poll,
  scripted,
} from "../e2e/client.ts";

/**
 * Trace ingest on the stack tests/e2e/run.sh --otel-ingest started, read at
 * the collector the api exports to ($OTEL_INGEST_OUT/spans.jsonl): a session
 * worker's spans arrive through the ingest listener, and the conversation
 * runtime's lane takes a span only under the turn's own lease and a live
 * runtime token. A refused request leaves no span at the collector.
 */
const env = await e2eStack();
const api = new Api(env);
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;
const spansFile = join(process.env.OTEL_INGEST_OUT ?? "", "spans.jsonl");
const project = process.env.E2E_COMPOSE_PROJECT ?? "";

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

/**
 * POST /v1/traces to the ingest listener from inside the api container, as
 * the runtime's requests reach it; the bearer and body go in by environment,
 * never an argument.
 */
async function ingest(
  token: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; body: string }> {
  const script = `const r = await fetch("http://127.0.0.1:4319/v1/traces", {
    method: "POST",
    headers: { ...JSON.parse(process.env.SCENE_HEADERS), authorization: "Bearer " + process.env.SCENE_TOKEN, "content-type": "application/json" },
    body: process.env.SCENE_BODY,
  });
  console.log(JSON.stringify({ status: r.status, body: await r.text() }));`;
  const run = Bun.spawn(
    [
      "docker",
      "exec",
      "-e",
      "SCENE_TOKEN",
      "-e",
      "SCENE_HEADERS",
      "-e",
      "SCENE_BODY",
      await serviceContainer("api"),
      "bun",
      "-e",
      script,
    ],
    {
      env: {
        ...process.env,
        SCENE_TOKEN: token,
        SCENE_HEADERS: JSON.stringify(headers),
        SCENE_BODY: JSON.stringify(body),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, err] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  if ((await run.exited) !== 0) throw new Error(`ingest failed: ${err}`);
  return JSON.parse(out.trim().split("\n").at(-1) ?? "");
}

type Lease = { turnId: string; runtimeId: string; leaseId: string };
const leaseHeaders = (lease: Lease) => ({
  "x-werft-conversation-turn-id": lease.turnId,
  "x-werft-conversation-runtime-id": lease.runtimeId,
  "x-werft-conversation-lease-id": lease.leaseId,
});

let lease: Lease | undefined;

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
  "the runtime lane takes a span under the turn's lease and refuses another lease (403)",
  async () => {
    const cookie = await e2eOwnerCookie(env.apiUrl);
    const web = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${env.apiUrl}${path}`, {
        method,
        headers: {
          cookie,
          "x-requested-with": "werft-web",
          ...(method === "GET"
            ? {}
            : { "idempotency-key": crypto.randomUUID() }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? null : JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `${method} ${path} answered ${response.status}: ${text}`,
        );
      }
      return text === "" ? null : JSON.parse(text);
    };
    const { items } = (await web("GET", "/v1/agents?limit=100")) as {
      items: { id: string; slug: string }[];
    };
    const agentId = items.find((agent) => agent.slug === E2E_AGENT_SLUG)?.id;
    if (agentId === undefined) throw new Error("e2eStack made no agent");
    await web("PUT", `/v1/agents/${agentId}/dm/settings`, { dm_enabled: true });
    await web("POST", `/v1/agents/${agentId}/slack/notice/rollout`, {
      rollout: "shadow",
    });
    await web("POST", `/v1/agents/${agentId}/slack/notice/rollout`, {
      rollout: "on",
    });
    const spec = JSON.stringify({
      id: "otel-ingest-dm",
      steps: [
        {
          tool: "mcp__conversation__reply",
          input: { body: "traced answer", reason: "asked directly" },
        },
      ],
      final: "done",
    });
    await web("POST", `/v1/agents/${agentId}/dm/messages`, {
      topic_id: null,
      client_message_id: `otel-ingest-${hex(4)}`,
      body: `GATE-SPEC ${spec}`,
    });
    const row = await poll("the DM turn's lease", 120_000, async () => {
      const line = await psql(
        `select q.turn_id, q.runtime_id, q.lease_id from conversation_turn_queue q join conversation_turns t on t.id = q.turn_id where t.agent_id = '${agentId}' and q.lease_id is not null order by q.seq desc limit 1`,
      );
      return line === "" ? null : line;
    });
    const [turnId = "", runtimeId = "", leaseId = ""] = row.split(" ");
    lease = { turnId, runtimeId, leaseId };
    const traceId = conversationTurnTraceId(turnId);
    const token = process.env.CONVERSATION_RUNTIME_TOKEN ?? "";

    const held = hex(8);
    const taken = await ingest(
      token,
      leaseHeaders(lease),
      traceBody(traceId, held),
    );
    expect(taken).toEqual({ status: 200, body: "{}" });
    const span = await exportedSpan(held);
    expect(span.traceId).toBe(traceId);
    expect(span.resource["werft.conversation_runtime_id"]).toBe(runtimeId);

    const foreign = hex(8);
    const refused = await ingest(
      token,
      leaseHeaders({ ...lease, leaseId: crypto.randomUUID() }),
      traceBody(traceId, foreign),
    );
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body).error.code).toBe("FORBIDDEN");
    // The export queue keeps order: once a span sent after it is out, a
    // refused span that had got in would be out too.
    const after = hex(8);
    expect(
      (await ingest(token, leaseHeaders(lease), traceBody(traceId, after)))
        .status,
    ).toBe(200);
    await exportedSpan(after);
    expect(exported().filter((one) => one.spanId === foreign)).toEqual([]);
  },
  TIMEOUT,
);

test(
  "a runtime token rotated out is refused (401)",
  async () => {
    if (lease === undefined) throw new Error("the lease test did not run");
    // The api's host port moves when it is made again, and the agents are
    // deleted through it.
    await deleteMadeAgents();
    const old = process.env.CONVERSATION_RUNTIME_TOKEN ?? "";
    const [listed] = JSON.parse(
      (await docker(["compose", "ls", "--all", "--format", "json"])).trim(),
    ).filter((one: { Name: string }) => one.Name === project) as {
      ConfigFiles: string;
    }[];
    if (listed === undefined) throw new Error(`no compose project ${project}`);
    const files = listed.ConfigFiles.split(",").flatMap((file) => ["-f", file]);
    // The api adopts the bearers it starts with and revokes the rest.
    const up = Bun.spawn(
      [
        "docker",
        "compose",
        "-p",
        project,
        ...files,
        "--profile",
        "apps",
        "up",
        "-d",
        "--no-deps",
        "--wait",
        "api",
      ],
      {
        env: {
          ...process.env,
          CONVERSATION_RUNTIME_TOKEN: `otel-ingest-${hex(16)}`,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const upErr = await new Response(up.stderr).text();
    if ((await up.exited) !== 0)
      throw new Error(`api restart failed: ${upErr}`);

    const traceId = conversationTurnTraceId(lease.turnId);
    const rotated = hex(8);
    const refused = await ingest(
      old,
      leaseHeaders(lease),
      traceBody(traceId, rotated),
    );
    expect(refused.status).toBe(401);
    expect(JSON.parse(refused.body).error.code).toBe("UNAUTHORIZED");
    // Nothing after it to wait on in this lane: the accepted span above came
    // out within a second, so 15 s is ample.
    await Bun.sleep(15_000);
    expect(exported().filter((one) => one.spanId === rotated)).toEqual([]);
  },
  TIMEOUT,
);
