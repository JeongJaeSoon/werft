import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { EgressAccessBatch, EgressAccessBatchOutcome } from "@werft-ai/db";
import { hashToken } from "@werft-ai/platform";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import {
  createEgressAccessHandler,
  EGRESS_ACCESSES_PATH,
} from "./egress-accesses.ts";

const BEARER = randomBytes(24).toString("hex");
const URL_OF = `http://authorizer.internal${EGRESS_ACCESSES_PATH}`;

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const tally = (over: Record<string, unknown> = {}) => ({
  token_hash: hex(hashToken(randomUUID())),
  route: "forward",
  route_ref: null,
  host: "api.example.com",
  port: 443,
  network: "public",
  connections: 2,
  bytes_sent: 10,
  bytes_received: 200,
  ...over,
});

const batch = (over: Record<string, unknown> = {}) => ({
  instance_id: randomUUID(),
  sequence: 7,
  tallies: [tally()],
  ...over,
});

const post = (body: unknown, auth = `Bearer ${BEARER}`) =>
  new Request(URL_OF, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function setup(
  add: () => Promise<EgressAccessBatchOutcome> = async () => ({
    outcome: "added",
    rows: 1,
    skipped: 0,
  }),
  deadlineMs?: number,
) {
  const added: EgressAccessBatch[] = [];
  const { logger, records } = recordingLogger();
  const handler = createEgressAccessHandler({
    add: async (next) => {
      added.push(next);
      return add();
    },
    logger,
    token: BEARER,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return { added, handler, records };
}

describe("refusals", () => {
  test("each refusal keeps its status, in the /v1 shape, and adds nothing", async () => {
    const cases: Array<[number, string, Request]> = [
      [
        405,
        "BAD_REQUEST",
        new Request(URL_OF, {
          method: "GET",
          headers: { authorization: `Bearer ${BEARER}` },
        }),
      ],
      [401, "UNAUTHORIZED", post(batch(), "Bearer wrong")],
      [413, "PAYLOAD_TOO_LARGE", post("x".repeat(64 * 1024 + 1))],
      [400, "BAD_REQUEST", post("not json")],
      [400, "BAD_REQUEST", post({ instance_id: randomUUID() })],
    ];
    for (const [status, code, request] of cases) {
      const { added, handler, records } = setup();
      await expectRefusal(await handler(request), records, status, code);
      expect(added).toEqual([]);
    }
  });

  test("a database that cannot add the batch is a 503 the proxy sends again", async () => {
    const { handler, records } = setup(async () => {
      throw new Error("down");
    });
    const response = await handler(post(batch()));
    await expectRefusal(response, records, 503, "BACKEND_UNAVAILABLE");
    expect(response.headers.get("retry-after")).toBe("1");
  });

  test("a database that answers after the deadline is a 503 the proxy sends again", async () => {
    const { handler, records } = setup(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ outcome: "already_added" }), 100),
        ),
      1,
    );
    await expectRefusal(
      await handler(post(batch())),
      records,
      503,
      "BACKEND_UNAVAILABLE",
    );
  });
});

describe("egress access batches", () => {
  test("a batch from the proxy is added as its tallies say, by token hash", async () => {
    const { added, handler } = setup();
    const first = tally();
    const second = tally({
      route: "repository",
      route_ref: "sample-app",
      host: "github.com",
      network: "private",
    });
    const sent = batch({ tallies: [first, second] });
    const response = await handler(post(sent));
    expect(response.status).toBe(204);
    expect(added).toEqual([
      {
        instanceId: sent.instance_id,
        sequence: 7,
        tallies: [
          {
            tokenHash: Buffer.from(first.token_hash, "hex"),
            route: "forward",
            routeRef: null,
            host: "api.example.com",
            port: 443,
            network: "public",
            connections: 2,
            bytesSent: 10,
            bytesReceived: 200,
          },
          {
            tokenHash: Buffer.from(second.token_hash, "hex"),
            route: "repository",
            routeRef: "sample-app",
            host: "github.com",
            port: 443,
            network: "private",
            connections: 2,
            bytesSent: 10,
            bytesReceived: 200,
          },
        ],
      },
    ]);
  });

  test("the log line says how many tallies went unplaced and nothing a tally holds", async () => {
    const { handler, records } = setup(async () => ({
      outcome: "added",
      rows: 1,
      skipped: 2,
    }));
    const sent = batch();
    await handler(post(sent));
    expect(records.at(-1)?.fields).toEqual({
      instance_id: sent.instance_id,
      sequence: 7,
      outcome: "added",
      rows: 1,
      skipped: 2,
    });
    expect(JSON.stringify(records)).not.toContain(sent.tallies[0]?.token_hash);
  });

  test("a tally that is not a route, a name, a port or a count is refused whole", async () => {
    const { added, handler } = setup();
    const bad = [
      ...[
        { route: "mcp" },
        { host: "example.com/path" },
        { host: "example.com?q=1" },
        { host: "user@example.com" },
        { host: "Example.com" },
        { port: 0 },
        { port: 65_536 },
        { network: "lan" },
        { connections: -1 },
        { bytes_sent: 1.5 },
        { bytes_received: -1 },
        { token_hash: "ab" },
        { route_ref: "" },
        { route_ref: "r".repeat(129) },
        { path: "/x" },
      ].map((over) => batch({ tallies: [tally(), tally(over)] })),
      ...[
        { instance_id: "not-a-uuid" },
        { sequence: -1 },
        { sequence: 1.5 },
        { extra: true },
      ].map((over) => batch(over)),
    ];
    const accepted = [];
    for (const body of bad) {
      if ((await handler(post(body))).status !== 400) accepted.push(body);
    }
    expect(accepted).toEqual([]);
    expect(added).toEqual([]);
  });

  test("a tally at the edge of what is allowed is added", async () => {
    const edge = [
      ...[
        { port: 1 },
        { port: 65_535 },
        { connections: 0, bytes_sent: 0, bytes_received: 0 },
        { host: "::1" },
        { host: "2001:db8::1" },
        { route: "packages" },
        { route: "packages", route_ref: "r".repeat(128) },
        { route: "repository", route_ref: null },
      ].map((over) => batch({ tallies: [tally(over)] })),
      batch({ sequence: 0 }),
    ];
    // Spaces after the JSON bring the body to exactly the byte limit.
    const json = JSON.stringify(batch());
    const full = json + " ".repeat(64 * 1024 - json.length);
    expect(full.length).toBe(64 * 1024);
    const refused = [];
    for (const body of [...edge, full]) {
      const { added, handler } = setup();
      const response = await handler(post(body));
      if (response.status !== 204 || added.length !== 1) {
        refused.push({ status: response.status, body });
      }
    }
    expect(refused).toEqual([]);
  });
});
