import { expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { LogRecord, OtlpResource } from "@werft-ai/observability";
import { LOG_LINES_BYTES } from "@werft-ai/system/log-forward";
import { INSTANCE_HEADER } from "../../ingest/own-process-lane.ts";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import {
  createEgressLogHandler,
  EGRESS_LOGS_PATH,
  routeEgressLogs,
} from "./egress-logs.ts";

const token = randomBytes(24).toString("hex");
const LINE: LogRecord = {
  timestamp: "2026-12-01T00:00:00.000Z",
  level: "info",
  service: "somebody-else",
  version: "1.2.3",
  message: "Connection refused",
};

function setup(wanted = true) {
  const lines: [LogRecord, OtlpResource][] = [];
  const { logger, records } = recordingLogger();
  const handler = createEgressLogHandler({
    lines: {
      wanted: () => wanted,
      write: (record, resource) => void lines.push([record, resource]),
    },
    logger,
    token,
  });
  return { handler, lines, records };
}

const post = (
  body = `${JSON.stringify(LINE)}\n`,
  headers: Record<string, string> = {},
) =>
  new Request(`http://authorizer.internal${EGRESS_LOGS_PATH}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, ...headers },
    body,
  });

test("the proxy's lines go on as its own, whatever service they name", async () => {
  const { handler, lines } = setup();
  const instance = randomUUID();
  expect(
    (await handler(post(undefined, { [INSTANCE_HEADER]: instance }))).status,
  ).toBe(204);
  expect(lines).toMatchObject([
    [
      { message: "Connection refused" },
      {
        "service.name": "werft-egress-proxy",
        "service.version": "1.2.3",
        "service.instance.id": instance,
      },
    ],
  ]);
});

test("[보안] a caller without the proxy's token hands in nothing", async () => {
  for (const authorization of ["", `Bearer ${token}x`, token]) {
    const { handler, lines, records } = setup();
    await expectRefusal(
      await handler(post(undefined, { authorization })),
      records,
      401,
      "UNAUTHORIZED",
    );
    expect(lines).toEqual([]);
  }
});

test("while logs go nowhere the proxy is told when to ask again; too much at once is 413", async () => {
  const off = setup(false);
  const answer = await off.handler(post());
  expect([answer.status, answer.headers.get("retry-after")]).toEqual([
    204,
    "30",
  ]);
  expect(off.lines).toEqual([]);

  const on = setup();
  await expectRefusal(
    await on.handler(post("x".repeat(LOG_LINES_BYTES + 1))),
    on.records,
    413,
    "PAYLOAD_TOO_LARGE",
  );
});

test("every other path of the listener goes on with what it was given", async () => {
  const { handler } = setup();
  const seen: unknown[] = [];
  const route = routeEgressLogs(
    handler,
    async (request, listener: { id: string }) => {
      seen.push([new URL(request.url).pathname, listener.id]);
      return new Response(null, { status: 200 });
    },
  );
  await route(new Request("http://authorizer.internal/authorize"), {
    id: "one",
  });
  expect((await route(post(), { id: "one" })).status).toBe(204);
  expect(seen).toEqual([["/authorize", "one"]]);
});
