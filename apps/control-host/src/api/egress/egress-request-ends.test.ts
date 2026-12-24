import { describe, expect, test } from "bun:test";
import type { EgressRequestEnd } from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { createEgressRequestEndsHandler } from "./egress-request-ends.ts";

const bearer = crypto.randomUUID();
const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  withContext: (_context: object, run: () => void) => run(),
} as unknown as StructuredLogger;

const body = {
  ends: [
    {
      request_id: crypto.randomUUID(),
      status: 200,
      bytes_sent: 1,
      bytes_received: 2,
      end_reason: "done",
      age_ms: 0,
    },
  ],
};

function setUp(end: (ends: EgressRequestEnd[]) => Promise<void>) {
  const handler = createEgressRequestEndsHandler({
    end,
    logger,
    token: bearer,
    deadlineMs: 20,
  });
  return (
    payload: unknown,
    of: { method?: string; authorization?: string } = {},
  ) =>
    handler(
      new Request("http://authorizer/egress-request-ends", {
        method: of.method ?? "POST",
        headers: { authorization: of.authorization ?? `Bearer ${bearer}` },
        ...(of.method === "GET" ? {} : { body: JSON.stringify(payload) }),
      }),
    );
}

describe("the listener's request ends path", () => {
  test("[보안] only the proxy's bearer and a POST of a bounded batch are written", async () => {
    const written: EgressRequestEnd[][] = [];
    const send = setUp(async (ends) => {
      written.push(ends);
    });
    for (const [status, response] of [
      [401, await send(body, { authorization: "Bearer other" })],
      [405, await send(body, { method: "GET" })],
      [413, await send({ ends: body.ends, pad: "a".repeat(65 * 1024) })],
      [400, await send({ ...body, extra: 1 })],
      [400, await send({ ends: [{ ...body.ends[0], path: "/v1" }] })],
    ] as const) {
      expect(response.status).toBe(status);
    }
    expect(written).toEqual([]);
    expect((await send(body)).status).toBe(204);
    expect(written).toHaveLength(1);
  });

  test("a batch that cannot be written, or takes too long, answers 503", async () => {
    for (const end of [
      async () => {
        throw new Error("no rows");
      },
      () => new Promise<void>(() => undefined),
    ]) {
      expect((await setUp(end)(body)).status).toBe(503);
    }
  });
});
