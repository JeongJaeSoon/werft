import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createEgressForwardHandler } from "../apps/control-host/src/api/egress/egress-forward.ts";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "../apps/egress-proxy/src/credential.ts";
import { createForwardAllow } from "../apps/egress-proxy/src/forward-allow.ts";
import { createUnlisted } from "../apps/egress-proxy/src/unlisted.ts";
import { agentError } from "../packages/contracts/src/shared/agent-error.ts";
import { recordEgressDenial } from "../packages/db/src/index.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../packages/db/src/sessions/egress-destinations.ts";
import { createPostgresEgressForwardRead } from "../packages/db/src/sessions/egress-forward.ts";
import { createPostgresEgressForwardBinding } from "../packages/db/src/sessions/egress-token-address.ts";
import { createPostgresEgressForwardMark } from "../packages/db/src/sessions/forward-allowed-turn.ts";
import { testWorkerGateway } from "../packages/db/src/testing/gateway.ts";
import { claimedSession } from "../packages/db/src/testing/sessions.ts";
import { testSessionCatalog } from "../packages/db/src/testing/spec-pins.ts";
import { createLogger } from "../packages/observability/src/index.ts";
import { hashToken } from "../packages/platform/src/token-hash.ts";
import { createEgressForwardService } from "../packages/platform/src/workers/egress-forward-service.ts";
import { testCaller } from "../packages/testkit/src/callers.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

// The proxy remembers a refusal for 5 seconds and does not ask the API while
// it does, so a refusal inside that memory leaves no egress_denials row. The
// real proxy and API modules are joined over PGlite; only the clock is ours.
const CATALOG = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

const HOST = "unlisted.example.com";
const PORT = 443;
const PEER = "172.30.4.7";
const WORKER_TOKEN = "memory-test-worker-egress-token";
const AUTHORIZER_BEARER = "memory-test-authorizer-bearer";

let client: PGlite;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeEach(async () => {
  client = await migratedPGlite();
});

afterEach(async () => {
  server?.stop(true);
  server = undefined;
  await client.close();
});

const silent = createLogger({ sinks: [] });

async function scene(
  refusalMemoryMs?: number,
  resolve: (host: string) => Promise<string[]> = async () => [],
) {
  const db = drizzle(client, { schema });
  const worker = await claimedSession(
    db,
    testWorkerGateway(db, CATALOG),
    testCaller(crypto.randomUUID()),
  );
  const attemptId = worker.scope.attempt_id;
  const sessionId = worker.sessionId;
  await client.query(
    `UPDATE sessions s SET workspace_id = a.workspace_id
       FROM agent_releases r JOIN agents a ON a.id = r.agent_id
      WHERE r.id = s.agent_release_id AND s.id = $1`,
    [sessionId],
  );
  await client.query(
    `UPDATE worker_credentials SET token_hash = $1, binding = $3
      WHERE attempt_id = $2 AND purpose = 'egress_report'`,
    [hashToken(WORKER_TOKEN), attemptId, PEER],
  );

  /** Each address the API let through: the host and the wildcard that did. */
  const accesses: [string, string | undefined][] = [];
  const forward = createEgressForwardHandler({
    service: createEgressForwardService({
      read: createPostgresEgressForwardRead(db),
      binding: createPostgresEgressForwardBinding(db),
      mark: createPostgresEgressForwardMark(db),
      recordAccess: async (access) => {
        accesses.push([access.host, access.allowedBy]);
      },
      shownElsewhere: () => {},
      credentialRoute: async () => false,
      modelEndpoint: async () => false,
      credentialHosts: async () => [],
      installationHosts: async () => ["db.internal"],
      recordDenial: (report) => recordEgressDenial(db, report),
      recordFailed: (error) => {
        throw error;
      },
    }),
    logger: silent,
    token: AUTHORIZER_BEARER,
  });
  let asks = 0;
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      asks += 1;
      return forward(request);
    },
  });
  server = api;

  let clock = 0;
  const forwardAllow = createForwardAllow({
    authorizerUrl: `http://127.0.0.1:${api.port}`,
    token: AUTHORIZER_BEARER,
    logger: silent,
    rules: {
      addressKeys,
      addressMemory,
      denyOf,
      installationHosts,
      installationRefusal,
      privateRefusal,
    },
    resolve,
    now: () => clock,
    ...(refusalMemoryMs === undefined ? {} : { refusalMemoryMs }),
  });
  const unlisted = createUnlisted({
    logger: silent,
    resolve,
    reportDenial: () => {},
    forwardAllow,
  });

  /** One refused CONNECT of the attempt the token is, as the proxy hands it on. */
  const knock = (token = WORKER_TOKEN) =>
    unlisted(
      {
        kind: "connect",
        host: HOST,
        port: PORT,
        proxyAuthorization: () => undefined,
      },
      {
        allowed: false,
        failure: "denied",
        reason: "destination is not allowlisted",
      },
      token,
      agentError("ADDRESS_NOT_ALLOWED", { fill: { host: HOST } }),
      PEER,
      () => 5_000,
    );

  /** Ends the attempt's running turn and starts the next one. */
  async function nextTurn(): Promise<number> {
    await client.query(
      `UPDATE turns SET status = 'completed', ended_at = now()
        WHERE session_id = $1 AND status = 'running'`,
      [sessionId],
    );
    const { rows } = await client.query<{ sequence: number }>(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id, started_at)
       SELECT $1, coalesce(max(sequence), 0) + 1, 'm', 'running', $2, now()
         FROM turns WHERE session_id = $1
       RETURNING sequence`,
      [sessionId, attemptId],
    );
    return Number(rows[0]?.sequence);
  }

  /**
   * Another attempt, of a session of its own, whose worker sends `token`
   * from the same peer, in a running turn.
   */
  async function anotherAttempt(token: string): Promise<string> {
    const other = await claimedSession(
      db,
      testWorkerGateway(db, CATALOG),
      testCaller(crypto.randomUUID()),
    );
    const otherAttempt = other.scope.attempt_id;
    await client.query(
      `UPDATE sessions s SET workspace_id = a.workspace_id
         FROM agent_releases r JOIN agents a ON a.id = r.agent_id
        WHERE r.id = s.agent_release_id AND s.id = $1`,
      [other.sessionId],
    );
    await client.query(
      `UPDATE worker_credentials SET token_hash = $1, binding = $3
        WHERE attempt_id = $2 AND purpose = 'egress_report'`,
      [hashToken(token), otherAttempt, PEER],
    );
    await client.query(
      `UPDATE turns SET status = 'completed', ended_at = now()
        WHERE session_id = $1 AND status = 'running'`,
      [other.sessionId],
    );
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, attempt_id, started_at)
       SELECT $1, coalesce(max(sequence), 0) + 1, 'm', 'running', $2, now()
         FROM turns WHERE session_id = $1`,
      [other.sessionId, otherAttempt],
    );
    return otherAttempt;
  }

  /** How many refusal rows each attempt has, in the order given. */
  const rowsOf = async (...attempts: string[]) => {
    const { rows } = await client.query<{ attempt_id: string }>(
      "SELECT attempt_id FROM egress_denials WHERE attempt_id = ANY($1)",
      [attempts],
    );
    return attempts.map(
      (attempt) => rows.filter((row) => row.attempt_id === attempt).length,
    );
  };

  const rowTurns = async () => {
    const { rows } = await client.query<{ sequence: number | null }>(
      `SELECT t.sequence
         FROM egress_denials d LEFT JOIN turns t ON t.id = d.turn_id
        WHERE d.attempt_id = $1 ORDER BY d.created_at, d.id`,
      [attemptId],
    );
    return rows.map((row) =>
      row.sequence === null ? null : Number(row.sequence),
    );
  };

  /** One refused request to `host`, by CONNECT or as a forwarded URL. */
  const ask = (kind: "connect" | "forward", host: string) =>
    unlisted(
      {
        kind,
        host,
        port: PORT,
        proxyAuthorization: () => undefined,
        ...(kind === "forward" ? { methods: ["GET"], path: "/" } : {}),
      },
      {
        allowed: false,
        failure: "denied",
        reason: "destination is not allowlisted",
      },
      WORKER_TOKEN,
      agentError("ADDRESS_NOT_ALLOWED", { fill: { host } }),
      PEER,
      () => 5_000,
    );

  /** An allowed address of the session's whole workspace, every method. */
  async function allow(host: string): Promise<void> {
    const { rows } = await client.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM sessions WHERE id = $1",
      [sessionId],
    );
    const workspaceId = rows[0]?.workspace_id;
    if (workspaceId === undefined) throw new Error("no workspace");
    await insertEgressBundleEntries(db, [
      {
        id: crypto.randomUUID(),
        bundleId: await placedBundle(db, workspaceId, null),
        workspaceId,
        host,
        port: PORT,
        network: "public",
        methods: null,
      },
    ]);
  }

  return {
    attemptId,
    knock,
    ask,
    accesses,
    allow,
    nextTurn,
    anotherAttempt,
    rowsOf,
    rowTurns,
    asks: () => asks,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("a refusal the proxy remembers", () => {
  test("the same attempt's second refusal of an address within 5 s adds no row; after 5 s it adds one", async () => {
    const s = await scene();

    const first = await s.nextTurn();
    expect(await s.knock()).toMatchObject({ kind: "reply", status: 403 });
    expect(s.asks()).toBe(1);
    expect(await s.rowTurns()).toEqual([first]);

    // The next turn refuses the same address 4 s after the first answer.
    s.advance(4_000);
    await s.nextTurn();
    expect(await s.knock()).toMatchObject({ kind: "reply", status: 403 });
    expect(s.asks()).toBe(1);
    expect(await s.rowTurns()).toEqual([first]);

    // 6 s after the first answer the memory is over, and the next turn counts.
    s.advance(2_000);
    const third = await s.nextTurn();
    await s.knock();
    expect(s.asks()).toBe(2);
    expect(await s.rowTurns()).toEqual([first, third]);
  });

  test("two attempts refused the same address from the same peer within 5 s each leave one row", async () => {
    const s = await scene();
    const token = crypto.randomUUID();
    const other = await s.anotherAttempt(token);

    await s.nextTurn();
    expect(await s.knock()).toMatchObject({ kind: "reply", status: 403 });
    // 1 s later the other attempt's worker, behind the same address, is
    // refused the same host:port: its own memory, so its own row.
    s.advance(1_000);
    expect(await s.knock(token)).toMatchObject({ kind: "reply", status: 403 });
    expect(s.asks()).toBe(2);
    expect(await s.rowsOf(s.attemptId, other)).toEqual([1, 1]);
  });
});

// The API's answer through the proxy's own CONNECT and forwarded-URL paths,
// not the lookup alone: a `*.example.com` row opens the names under it.
describe("a wildcard row, asked about on each of the proxy's paths", () => {
  for (const kind of ["connect", "forward"] as const) {
    test(`[보안] ${kind}: *.example.com opens the names under it, not example.com itself nor a name that only ends the same`, async () => {
      const s = await scene(0, async () => ["93.184.216.34"]);
      await s.allow("*.example.com");
      await s.nextTurn();
      const outcomes: [string, string, number | undefined][] = [];
      for (const host of [
        "docs.example.com",
        "a.b.example.com",
        "example.com",
        "badexample.com",
        "example.com.evil.test",
      ]) {
        const answer = await s.ask(kind, host);
        outcomes.push([
          host,
          answer.kind,
          answer.kind === "reply" ? answer.status : undefined,
        ]);
      }
      expect(outcomes).toEqual([
        ["docs.example.com", "open", undefined],
        ["a.b.example.com", "open", undefined],
        ["example.com", "reply", 403],
        ["badexample.com", "reply", 403],
        ["example.com.evil.test", "reply", 403],
      ]);
      // The access record names the wildcard row that let each through.
      expect(s.accesses).toEqual([
        ["docs.example.com", "*.example.com"],
        ["a.b.example.com", "*.example.com"],
      ]);
    });
  }
});
