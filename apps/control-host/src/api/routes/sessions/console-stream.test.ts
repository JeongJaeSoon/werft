import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { consoleEventSchema } from "@werft-ai/contracts";
import { ConsoleNotifier } from "../../console-notifier.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import type {
  SessionEventFeed,
  SessionEventWakeup,
} from "../../session-notifier.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerConsoleRoutes } from "./console-stream.ts";

const createApiApp = recordRouteErrors(
  "routes/sessions/console-stream.test.ts",
);

const OWNER = "owner-console";

class FakeFeed implements SessionEventFeed {
  listener: ((id: string | null) => void) | null = null;
  listen(listener: (id: string | null) => void) {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
}

const neverWakes: SessionEventWakeup = {
  wait: (_id, signal) =>
    new Promise((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    ),
};

// Reads the body as text until `match` shows up or the time runs out.
async function readUntil(
  response: Response,
  match: (text: string) => boolean,
  timeoutMs = 2_000,
): Promise<{ text: string; ended: boolean }> {
  if (!response.body) throw new Error("no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  let text = "";
  try {
    while (!match(text)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { text, ended: false };
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(remaining).then(() => null),
      ]);
      if (chunk === null) return { text, ended: false };
      if (chunk.done) return { text, ended: true };
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { text, ended: false };
  } finally {
    reader.releaseLock();
  }
}

function harness(
  options: { keepaliveMs?: number; revoked?: () => boolean } = {},
) {
  const feed = new FakeFeed();
  const owners = new Map<string, string>();
  const closed: string[] = [];
  const notifier = new ConsoleNotifier({
    feed,
    changes: {
      ownersOf: async (ids) => ids.flatMap((id) => owners.get(id) ?? []),
      changesFor: async (ownerId, ids, callers) =>
        callers.map(() =>
          ids
            .filter((id) => owners.get(id) === ownerId)
            .map((id) => ({
              session_id: id,
              status: "needs_input" as const,
              open_request_ids: ["req-1"],
            })),
        ),
    },
    logger: { warn() {} },
  });
  const revoked = options.revoked;
  const app = createApiApp({
    ...(revoked === undefined
      ? {}
      : {
          keyStore: {
            async find() {
              return revoked()
                ? null
                : {
                    id: "key-console",
                    ownerId: OWNER,
                    workspaceId: null,
                    kind: "operator" as const,
                    createdByUserId: null,
                    creatorRole: null,
                    scopes: ["sessions:read" as const],
                  };
            },
          },
        }),
    registerRoutes: (router) =>
      registerConsoleRoutes(router, {
        notifier,
        wakeup: neverWakes,
        ...(options.keepaliveMs === undefined
          ? {}
          : { keepaliveMs: options.keepaliveMs }),
        logger: {
          info(message, fields) {
            if (message === "Console stream closed") {
              closed.push(String(fields?.reason));
            }
          },
        },
      }),
  });
  return { app, feed, owners, notifier, closed };
}

describe("GET /v1/console/stream", () => {
  test("a request without a credential is refused", async () => {
    const { app } = harness();
    const response = await app.request("/v1/console/stream");
    expect(response.status).toBe(401);
  });

  test("a change to a session the caller sees arrives as a frame", async () => {
    const { app, feed, owners } = harness();
    const session = randomUUID();
    owners.set(session, OWNER);
    const controller = new AbortController();
    const response = await app.request("/v1/console/stream", {
      headers: { Authorization: bearerFor(OWNER) },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    try {
      const opened = await readUntil(response, (text) =>
        text.includes(": connected"),
      );
      expect(opened.text).toContain(": connected");

      feed.listener?.(session);
      const { text } = await readUntil(response, (seen) =>
        seen.includes("\n\n"),
      );
      const event = /event: (\w+)/.exec(text)?.[1];
      const data = /data: (.+)/.exec(text)?.[1] ?? "null";
      expect(
        consoleEventSchema.parse({ event, data: JSON.parse(data) }),
      ).toEqual({
        event: "sessions",
        data: {
          items: [
            {
              session_id: session,
              status: "needs_input",
              open_request_ids: ["req-1"],
            },
          ],
        },
      });
    } finally {
      controller.abort();
    }
  });

  test("a stream of another workspace hears nothing of it", async () => {
    const { app, feed, owners, notifier } = harness();
    const session = randomUUID();
    owners.set(session, OWNER);
    const controller = new AbortController();
    const response = await app.request("/v1/console/stream", {
      headers: { Authorization: bearerFor("owner-elsewhere") },
      signal: controller.signal,
    });
    try {
      await readUntil(response, (text) => text.includes(": connected"));
      feed.listener?.(session);
      await notifier.settled();
      const { text } = await readUntil(response, () => false, 200);
      expect(text).toBe("");
    } finally {
      controller.abort();
    }
  });

  test("a revoked credential ends the stream", async () => {
    let revoked = false;
    const { app, closed } = harness({
      keepaliveMs: 200,
      revoked: () => revoked,
    });
    const response = await app.request("/v1/console/stream", {
      headers: { Authorization: bearerFor(OWNER) },
    });
    expect(response.status).toBe(200);
    await readUntil(response, (text) => text.includes(": connected"));
    revoked = true;
    const { ended } = await readUntil(response, () => false, 2_000);
    expect(ended).toBe(true);
    expect(closed).toEqual(["credential_revoked"]);
  });
});
