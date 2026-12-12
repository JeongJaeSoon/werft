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
import * as schema from "../packages/db/src/schema.ts";
import { recordEgressDenial } from "../packages/db/src/sessions/egress-denials.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresEgressForwardRead,
} from "../packages/db/src/sessions/egress-forward.ts";
import { testWorkerGateway } from "../packages/db/src/testing/gateway.ts";
import { claimedSession } from "../packages/db/src/testing/sessions.ts";
import { testSessionCatalog } from "../packages/db/src/testing/spec-pins.ts";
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
let server: { stop(force?: boolean): void; port: number } | undefined;

beforeEach(async () => {
  client = await migratedPGlite();
});

afterEach(async () => {
  server?.stop(true);
  server = undefined;
  await client.close();
});

const silent = { debug() {}, info() {}, warn() {}, error() {} };

async function scene(refusalMemoryMs?: number) {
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
    `UPDATE worker_credentials SET token_hash = $1
      WHERE attempt_id = $2 AND purpose = 'egress_report'`,
    [hashToken(WORKER_TOKEN), attemptId],
  );

  const forward = createEgressForwardHandler({
    service: createEgressForwardService({
      read: createPostgresEgressForwardRead(db),
      binding: createPostgresEgressForwardBinding(db),
      revoked: () => {},
      credentialRoute: async () => false,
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
    resolve: async () => [],
    now: () => clock,
    ...(refusalMemoryMs === undefined ? {} : { refusalMemoryMs }),
  });
  const unlisted = createUnlisted({
    logger: silent,
    resolve: async () => [],
    reportDenial: () => {},
    forwardAllow,
  });

  /** One refused CONNECT of the attempt, as the proxy hands it on. */
  const knock = () =>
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
      WORKER_TOKEN,
      `egress denied: destination is not allowlisted (${HOST}:${PORT})`,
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

  return {
    knock,
    nextTurn,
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
});
