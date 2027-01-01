import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  SSE_SCHEMA_VERSION,
  type SseEvent,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  createSessionService,
  type IdentityStore,
  InstallationConfigUnavailableError,
  InvalidCursorError,
  type ReadEventsQuery,
  type ResolvedWebSession,
  type SessionControl,
  type SessionReader,
  type SessionService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { hashWebSessionToken } from "../../auth.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import type { SessionEventWakeup } from "../../session-notifier.ts";
import { createShutdown } from "../../shutdown.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { personOf, registerEventRoutes, SSE_KEEPALIVE_MS } from "./events.ts";

const createApiApp = recordRouteErrors("routes/sessions/events.test.ts");

// SSE never reaches a control transaction.
const unusedControls: SessionControl = {
  terminateAtomic: async () => {
    throw new Error("not reached");
  },
  pauseAtomic: async () => {
    throw new Error("not reached");
  },
  closeAtomic: async () => {
    throw new Error("not reached");
  },
  decideRecoveryAtomic: async () => {
    throw new Error("not reached");
  },
  resumeAtomic: async () => {
    throw new Error("not reached");
  },
  renameAtomic: async () => {
    throw new Error("not reached");
  },
};

const SESSION = "019a0000-0000-7000-8000-000000000001";
const QUIET_SESSION = "019a0000-0000-7000-8000-000000000002";
const OWNER = "owner-a";
const KEY = {
  id: "key-a",
  ownerId: OWNER,
  workspaceId: null,
  kind: "personal" as const,
  createdByUserId: null,
  creatorRole: null,
  scopes: ["sessions:read" as const],
};

function event(id: number, phase = "running"): SseEvent {
  return {
    id: `ev_${id.toString(36)}`,
    event: "status",
    data: {
      schema_version: SSE_SCHEMA_VERSION,
      session_id: SESSION,
      turn_id: "1",
      attempt_id: "a1",
      occurred_at: "2026-09-23T00:00:00.000Z",
      data: { phase },
    },
  } as SseEvent;
}

// An in-memory events table: readEvents pages by id like the Postgres reader.
class FakeStore {
  events: SseEvent[] = [];
  reads: ReadEventsQuery[] = [];
  owner = OWNER;
  // Runs after a page is computed and before it is returned: a commit that
  // lands while the read is in flight.
  onRead: ((query: ReadEventsQuery) => void) | undefined;
  // Awaited before the page is computed: a read that does not come back.
  hold: ((query: ReadEventsQuery) => Promise<void> | undefined) | undefined;

  append(...items: SseEvent[]) {
    this.events.push(...items);
  }

  reader(): SessionReader["readEvents"] {
    return async (ownerId, sessionId, query) => {
      this.reads.push(query);
      await this.hold?.(query);
      if (ownerId !== this.owner) return null;
      // A session of the owner where nothing ever happens.
      if (sessionId === QUIET_SESSION) return { items: [], more: false };
      if (sessionId !== SESSION) return null;
      if (query.after !== undefined && !/^ev_[0-9a-z]+$/.test(query.after)) {
        throw new InvalidCursorError();
      }
      const afterId = query.after
        ? Number.parseInt(query.after.slice(3), 36)
        : 0;
      const rest = this.events.filter(
        (item) => Number.parseInt(item.id.slice(3), 36) > afterId,
      );
      const fetched = rest.slice(0, query.limit);
      // Same cut as the Postgres reader: first row always, then a running
      // byte total against maxBytes.
      const items: SseEvent[] = [];
      let bytes = 0;
      for (const item of fetched) {
        bytes += JSON.stringify(item.data.data).length;
        if (items.length > 0 && bytes > query.maxBytes) break;
        items.push(item);
      }
      this.onRead?.(query);
      return {
        items,
        more: fetched.length === query.limit || items.length < fetched.length,
      };
    };
  }
}

class FakeWakeup implements SessionEventWakeup {
  waiters: Array<{ sessionId: string; resolve: () => void }> = [];

  wait(sessionId: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const entry = { sessionId, resolve };
      this.waiters.push(entry);
      signal.addEventListener(
        "abort",
        () => {
          this.waiters = this.waiters.filter((item) => item !== entry);
          resolve();
        },
        { once: true },
      );
    });
  }

  async armed(): Promise<void> {
    for (let i = 0; i < 50 && this.waiters.length === 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(this.waiters.length).toBeGreaterThan(0);
  }

  notify(sessionId = SESSION) {
    const due = this.waiters.filter((item) => item.sessionId === sessionId);
    this.waiters = this.waiters.filter((item) => item.sessionId !== sessionId);
    for (const item of due) item.resolve();
  }
}

function harness(
  options: {
    keepaliveMs?: number;
    batchSize?: number;
    replayBatchBytes?: () => Promise<number>;
    concurrentReplays?: number;
    noLongerRead?: readonly string[];
    stopWaiting?: AbortSignal;
    logger?: {
      info(message: string, fields?: object): void;
      warn(...line: unknown[]): void;
    };
    store?: FakeStore;
    authorization?: ReturnType<typeof createAuthorizationPolicy>;
  } = {},
) {
  const { store: given, authorization, ...routeOptions } = options;
  const store = given ?? new FakeStore();
  const wakeup = new FakeWakeup();
  const service = createSessionService({
    place: { observe: async () => {} },
    limits: {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    authorization: authorization ?? createAuthorizationPolicy(),
    controls: unusedControls,
    catalog: { connections: {}, repositories: {} },
    inputs: {
      acceptInputAtomic: async () => {
        throw new Error("not reached");
      },
      appendInputAtomic: async () => {
        throw new Error("not reached");
      },
    },
    reader: {
      listSessions: async () => ({ items: [], next_cursor: null }),
      countSessions: async () => {
        throw new Error("not reached");
      },
      getSession: async () => null,
      listTurns: async () => null,
      carriedTurns: async () => [],
      getTurn: async () => null,
      getReceipt: async () => null,
      memoryFileShown: () => Promise.reject(new Error("not reached")),
      auditHiddenTitles: async () => null,
      auditStoredTexts: async () => new Map(),
      auditToolCalls: async () => new Map(),
      auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
      auditAnsweredInSlack: async () => new Map(),
      routineAgent: async () => null,
      hiddenAgentRefs: async () => ({
        agentIds: new Set<string>(),
        releaseIds: new Set<string>(),
      }),
      readEvents: store.reader(),
    },
  });
  let handle: ReturnType<typeof registerEventRoutes> | undefined;
  const app = createApiApp({
    registerRoutes: (router) => {
      handle = registerEventRoutes(router, service, {
        wakeup,
        logger: { info() {}, warn() {} },
        ...routeOptions,
      });
    },
  });
  if (!handle) throw new Error("routes not registered");
  return { app, store, wakeup, handle };
}

type Frame = { id?: string; event?: string; data?: string; comment?: string };

// Reads SSE frames off the body as they arrive; a frame ends at a blank line.
class FrameReader {
  #reader: ReadableStreamDefaultReader<Uint8Array>;
  #buffer = "";
  #frames: Frame[] = [];
  #done = false;
  // Kept past a timeout, so the chunk it brings is read by the next call.
  #pending:
    | ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>
    | undefined;

  constructor(response: Response) {
    if (!response.body) throw new Error("no body");
    this.#reader = response.body.getReader();
  }

  async next(timeoutMs = 2_000): Promise<Frame | null> {
    const deadline = Date.now() + timeoutMs;
    while (this.#frames.length === 0 && !this.#done) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("timed out waiting for a frame");
      const pending = this.#pending ?? this.#reader.read();
      this.#pending = pending;
      const chunk = await Promise.race([
        pending,
        Bun.sleep(remaining).then(() => null),
      ]);
      if (chunk === null) continue;
      this.#pending = undefined;
      if (chunk.done) {
        this.#done = true;
        break;
      }
      if (!chunk.value) continue;
      this.#buffer += new TextDecoder().decode(chunk.value);
      let end = this.#buffer.indexOf("\n\n");
      while (end !== -1) {
        const frame = parseFrame(this.#buffer.slice(0, end));
        // The comment every stream opens with; its own test reads it.
        if (frame.comment !== "connected") this.#frames.push(frame);
        this.#buffer = this.#buffer.slice(end + 2);
        end = this.#buffer.indexOf("\n\n");
      }
    }
    return this.#frames.shift() ?? null;
  }

  async ended(timeoutMs = 2_000): Promise<boolean> {
    const frame = await this.next(timeoutMs);
    return frame === null && this.#done;
  }

  cancel() {
    return this.#reader.cancel();
  }
}

function parseFrame(raw: string): Frame {
  const frame: Frame = {};
  for (const line of raw.split("\n")) {
    if (line.startsWith(":")) {
      frame.comment = line.slice(1).trim();
    } else {
      const separator = line.indexOf(":");
      const field = line.slice(0, separator);
      const value = line.slice(separator + 1).trimStart();
      if (field === "id" || field === "event" || field === "data") {
        frame[field] = value;
      }
    }
  }
  return frame;
}

function open(
  app: ReturnType<typeof createApiApp>,
  headers: Record<string, string> = {},
  init: RequestInit = {},
) {
  return app.request(`/v1/sessions/${SESSION}/events`, {
    headers: { Authorization: bearerFor(OWNER), ...headers },
    ...init,
  });
}

describe("GET /v1/sessions/{id}/events", () => {
  test("replays from the beginning as text/event-stream frames", async () => {
    const { app, store } = harness();
    store.append(event(1, "queued"), event(2, "running"));
    const response = await open(app);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    expect(response.headers.get("X-Accel-Buffering")).toBe("no");

    const frames = new FrameReader(response);
    const first = await frames.next();
    expect(first).toEqual({
      id: "ev_1",
      event: "status",
      data: JSON.stringify(event(1, "queued").data),
    });
    const second = await frames.next();
    expect(second?.id).toBe("ev_2");
    expect(JSON.parse(second?.data ?? "{}").data).toEqual({
      phase: "running",
    });
    expect(store.reads[0]).toEqual({ limit: 100, maxBytes: 1024 * 1024 });
    await frames.cancel();
  });

  test("resumes after Last-Event-ID and pages through the backlog", async () => {
    const { app, store } = harness({ batchSize: 2 });
    store.append(event(1), event(2), event(3), event(4), event(5));
    const response = await open(app, { "Last-Event-ID": "ev_1" });
    const frames = new FrameReader(response);
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await frames.next())?.id ?? "");
    expect(ids).toEqual(["ev_2", "ev_3", "ev_4", "ev_5"]);
    for (let i = 0; i < 50 && store.reads.length < 3; i += 1) {
      await Bun.sleep(5);
    }
    // Three pages: after ev_1, after ev_3 (full), after ev_5 (short, then wait).
    expect(store.reads.map((read) => read.after)).toEqual([
      "ev_1",
      "ev_3",
      "ev_5",
    ]);
    await frames.cancel();
  });

  test("a page cut by the byte bound keeps replaying instead of waiting", async () => {
    const big = (id: number) =>
      ({
        ...event(id),
        data: { ...event(id).data, data: { phase: "x".repeat(400) } },
      }) as SseEvent;
    const { app, store, wakeup } = harness({
      batchSize: 10,
      replayBatchBytes: async () => 1_000,
    });
    // 5 events of ~410 bytes: pages of 2, never a full row-limit page.
    store.append(big(1), big(2), big(3), big(4), big(5));
    const response = await open(app);
    const frames = new FrameReader(response);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push((await frames.next())?.id ?? "");
    expect(ids).toEqual(["ev_1", "ev_2", "ev_3", "ev_4", "ev_5"]);
    await wakeup.armed();
    expect(store.reads.map((read) => read.after)).toEqual([
      undefined,
      "ev_2",
      "ev_4",
    ]);
    await frames.cancel();
  });

  test("each stream reads the replay page setting when it opens, and pages by it", async () => {
    let bytes = 1_048_576;
    let reads = 0;
    const { app, store } = harness({
      replayBatchBytes: async () => {
        reads += 1;
        return bytes;
      },
    });
    store.append(event(1));
    const first = new FrameReader(await open(app));
    expect((await first.next())?.id).toBe("ev_1");
    bytes = 2_000;
    const second = new FrameReader(await open(app));
    expect((await second.next())?.id).toBe("ev_1");
    expect(reads).toBe(2);
    expect(store.reads.map((read) => read.maxBytes)).toEqual([
      1_048_576, 2_000,
    ]);
    await first.cancel();
    await second.cancel();
  });

  test("while the replay page setting is unavailable a stream is answered a retryable 503 and reads nothing", async () => {
    const { app, store } = harness({
      replayBatchBytes: async () => {
        throw new InstallationConfigUnavailableError(
          "event_replay_batch_bytes",
        );
      },
    });
    store.append(event(1));
    const response = await open(app);
    expect(response.status).toBe(503);
    const error = await errorOf(response);
    expect([error.code, error.retryable]).toEqual([
      "BACKEND_UNAVAILABLE",
      true,
    ]);
    expect(store.reads).toEqual([]);
  });

  test("an uppercase session id still wakes on the lowercase NOTIFY", async () => {
    const { app, store, wakeup } = harness();
    store.append(event(1));
    const response = await app.request(
      `/v1/sessions/${SESSION.toUpperCase()}/events`,
      { headers: { Authorization: bearerFor(OWNER) } },
    );
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();
    expect(wakeup.waiters[0]?.sessionId).toBe(SESSION);
    store.append(event(2));
    wakeup.notify(SESSION);
    expect((await frames.next())?.id).toBe("ev_2");
    await frames.cancel();
  });

  test("a NOTIFY that lands during a read is not lost", async () => {
    const { app, store, wakeup } = harness({ keepaliveMs: 5_000 });
    store.append(event(1));
    // The commit fires while the caught-up read is in flight: the waiter
    // must already exist, or the stream idles until the keepalive.
    store.onRead = (query) => {
      if (query.after === "ev_1" && store.events.length === 1) {
        store.append(event(2));
        expect(wakeup.waiters).toHaveLength(1);
        wakeup.notify();
      }
    };
    const response = await open(app);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();
    wakeup.notify();
    // Read after ev_1 returns a short page, but the mid-read notify already
    // resolved the armed waiter, so ev_2 arrives well before the keepalive.
    expect((await frames.next(1_000))?.id).toBe("ev_2");
    await frames.cancel();
  });

  test("a share narrowed while a page is in flight stops the page", async () => {
    const { app, store, wakeup } = harness({ keepaliveMs: 5_000 });
    store.append(event(1), event(2), event(3));
    // The narrowing commits while the first page is being read: from then on
    // the session is out of this caller's sight.
    store.onRead = (query) => {
      if (query.after === undefined) {
        wakeup.notify();
        store.owner = "someone-else";
      }
    };
    const response = await open(app);
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect(await frames.ended()).toBe(true);
  });

  test("a stream leaves one decision row, its first read's allow, however many pages it reads, and the refusal a later read meets", async () => {
    const kept: [string, string, boolean | undefined][] = [];
    let visible = true;
    const { app, store, wakeup } = harness({
      keepaliveMs: 5_000,
      batchSize: 1,
      authorization: createAuthorizationPolicy({
        decisions: {
          async record({ request, decision, ordinary }) {
            kept.push([request.request_id, decision.outcome, ordinary]);
          },
        },
        sessions: {
          visibleTo: async () => visible,
          originOf: async () => ({
            creatorUserId: null,
            creatorApiKeyId: null,
          }),
          cleanedUp: async () => null,
          hiddenByAdmin: async () => false,
        },
      }),
    });
    store.append(event(1), event(2), event(3));
    const response = await open(app);
    const frames = new FrameReader(response);
    for (const id of ["ev_1", "ev_2", "ev_3"]) {
      expect((await frames.next())?.id).toBe(id);
    }
    // Three full pages and the short one that found the stream caught up.
    for (let i = 0; i < 50 && store.reads.length < 4; i += 1) {
      await Bun.sleep(5);
    }
    expect(store.reads).toHaveLength(4);
    expect(kept.map(([, outcome, ordinary]) => [outcome, ordinary])).toEqual([
      ["allow", true],
    ]);

    visible = false;
    store.append(event(4));
    await wakeup.armed();
    wakeup.notify();
    expect(await frames.ended()).toBe(true);
    expect(kept.map(([, outcome, ordinary]) => [outcome, ordinary])).toEqual([
      ["allow", true],
      ["deny", false],
    ]);
    // Both rows are the one request's.
    expect(new Set(kept.map(([requestId]) => requestId)).size).toBe(1);
    expect(store.reads).toHaveLength(4);
  });

  test("a revoked credential ends a stream that is still replaying", async () => {
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    // Every page is full: the backlog never drains, so the only chance to
    // notice the revocation is the clock check during replay.
    for (let i = 1; i <= 5_000; i += 1) store.append(event(i));
    let valid = true;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: async (ownerId, sessionId, query) => {
          await Bun.sleep(2);
          return store.reader()(ownerId, sessionId, query);
        },
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          return valid ? KEY : null;
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 20,
          batchSize: 10,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const response = await open(app, { Authorization: "Bearer csp_test" });
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    valid = false;
    let received = 1;
    for (;;) {
      const frame = await frames.next();
      if (frame === null) break;
      received += 1;
    }
    expect(received).toBeLessThan(5_000);
    expect(await frames.ended()).toBe(true);
  });

  test("switches to live on NOTIFY without skipping or repeating", async () => {
    const { app, store, wakeup } = harness();
    store.append(event(1));
    const response = await open(app);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");

    await wakeup.armed();
    store.append(event(2), event(3));
    wakeup.notify();
    expect((await frames.next())?.id).toBe("ev_2");
    expect((await frames.next())?.id).toBe("ev_3");
    // A NOTIFY for another session does not wake this stream.
    await wakeup.armed();
    const reads = store.reads.length;
    wakeup.notify("019a0000-0000-7000-8000-00000000ffff");
    await Bun.sleep(20);
    expect(store.reads).toHaveLength(reads);
    expect(wakeup.waiters).toHaveLength(1);
    // Its own NOTIFY re-reads from the last id sent.
    wakeup.notify();
    for (let i = 0; i < 50 && store.reads.length === reads; i += 1) {
      await Bun.sleep(5);
    }
    expect(store.reads.at(-1)?.after).toBe("ev_3");
    await frames.cancel();
  });

  test("a stream with nothing to replay sends its first bytes at once, not at the keepalive", async () => {
    const { app, store } = harness({ keepaliveMs: 5_000 });
    store.append(event(1));
    const response = await open(app, { "Last-Event-ID": "ev_1" });
    expect(response.status).toBe(200);
    if (!response.body) throw new Error("no body");
    const reader = response.body.getReader();
    const started = Date.now();
    const first = await reader.read();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(new TextDecoder().decode(first.value)).toBe(": connected\n\n");
    await reader.cancel();
  });

  test("a stream with events to replay starts with them, not the comment", async () => {
    const { app, store } = harness({ keepaliveMs: 5_000 });
    store.append(event(1));
    const response = await open(app);
    if (!response.body) throw new Error("no body");
    const reader = response.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).not.toContain(": connected");
    expect(first).toContain("id: ev_1\n");
    await reader.cancel();
  });

  test("sends a keepalive comment on the clock while idle", async () => {
    const { app } = harness({ keepaliveMs: 40 });
    const response = await open(app);
    const frames = new FrameReader(response);
    const started = Date.now();
    expect((await frames.next())?.comment).toBe("keepalive");
    expect(Date.now() - started).toBeGreaterThanOrEqual(35);
    expect((await frames.next())?.comment).toBe("keepalive");
    await frames.cancel();
  });

  test("an event whose notice never arrives is sent at the next keepalive, 15 s by default", async () => {
    expect(SSE_KEEPALIVE_MS).toBe(15_000);
    const { app, store, wakeup } = harness({ keepaliveMs: 40 });
    store.append(event(1));
    const response = await open(app);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    // Committed with its notice lost (the sending connection was down, or
    // the process died between the commit and the send): nothing wakes the
    // stream, and the read every keepalive makes finds the event.
    await wakeup.armed();
    store.append(event(2));
    expect((await frames.next())?.comment).toBe("keepalive");
    expect((await frames.next())?.id).toBe("ev_2");
    await frames.cancel();
  });

  test("ends the stream once the credential no longer authenticates", async () => {
    const { store, wakeup } = harness();
    let valid = true;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: store.reader(),
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          return valid ? KEY : null;
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 30,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const response = await open(app, { Authorization: "Bearer csp_test" });
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect((await frames.next())?.comment).toBe("keepalive");
    valid = false;
    // The next tick re-checks the key and closes; nothing else is written.
    expect(await frames.ended()).toBe(true);
  });

  test("ends the stream once the key no longer holds sessions:read", async () => {
    const { store, wakeup } = harness();
    let scopes: Array<"sessions:read" | "sessions:write"> = ["sessions:read"];
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: store.reader(),
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          return { ...KEY, scopes };
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 30,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const response = await open(app, { Authorization: "Bearer csp_test" });
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect((await frames.next())?.comment).toBe("keepalive");
    scopes = ["sessions:write"];
    // Still the same live key, but no longer one that may read.
    expect(await frames.ended()).toBe(true);
  });

  test("a read refused for a revoked key closes as a revocation, not a failed read", async () => {
    const { store, wakeup } = harness();
    let revoked = false;
    // The key store stays silent once the key is revoked, so the only check
    // that can answer is the one the refused read asks for, at its bound.
    let releaseFind: () => void = () => {};
    const silent = new Promise<null>((resolve) => {
      releaseFind = () => resolve(null);
    });
    const readEvents = store.reader();
    const records: Array<{
      message: string;
      fields?: Record<string, unknown>;
    }> = [];
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        // What the stored-key policy answers for a revoked key: the read
        // itself is refused, before the watchdog has said anything.
        readEvents: async (...args) => {
          if (revoked) {
            throw new SessionServiceError(
              "FORBIDDEN",
              "This principal does not hold sessions:read",
            );
          }
          return readEvents(...args);
        },
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          return revoked ? silent : KEY;
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          // Long enough that the watchdog's first check is still ahead when
          // the NOTIFY below makes the loop read.
          keepaliveMs: 1_000,
          logger: {
            info(message, fields) {
              records.push({ message, ...(fields ? { fields } : {}) });
            },
            warn(message, fields) {
              records.push({ message, ...(fields ? { fields } : {}) });
            },
          },
        });
      },
    });
    try {
      const response = await open(app, { Authorization: "Bearer csp_test" });
      expect(response.status).toBe(200);
      const frames = new FrameReader(response);
      await wakeup.armed();
      revoked = true;
      wakeup.notify();
      expect(await frames.ended()).toBe(true);
      const closed = records.find(
        (record) => record.message === "SSE stream closed",
      );
      expect(closed?.fields?.reason).toBe("credential_revoked");
      expect(records.some((r) => r.message === "SSE stream failed")).toBe(
        false,
      );
    } finally {
      releaseFind();
    }
  });

  test("a revoked credential ends a stream whose writes are blocked", async () => {
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    for (let i = 1; i <= 300; i += 1) store.append(event(i));
    let valid = true;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: store.reader(),
      },
    });
    let handle: ReturnType<typeof registerEventRoutes> | undefined;
    const app = createApiApp({
      keyStore: {
        async find() {
          return valid ? KEY : null;
        },
      },
      registerRoutes: (router) => {
        handle = registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 50,
          logger: { info() {}, warn() {} },
        });
      },
    });
    // Nobody reads the body: backpressure blocks the writes mid-page.
    const response = await open(app, { Authorization: "Bearer csp_test" });
    expect(response.status).toBe(200);
    await Bun.sleep(30);
    expect(handle?.activeStreams()).toBe(1);
    valid = false;
    for (let i = 0; i < 100 && handle?.activeStreams() !== 0; i += 1) {
      await Bun.sleep(10);
    }
    // Two keepalives at most: one for the stalled write, one for the check.
    expect(handle?.activeStreams()).toBe(0);
    await response.body?.cancel().catch(() => {});
  });

  test("a key revoked while the initial read is blocked gets 401, not a stream", async () => {
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    store.append(event(1), event(2));
    let valid = true;
    let releaseRead: (() => void) | undefined;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: async (ownerId, sessionId, query) => {
          if (query.after === undefined) {
            // The first page waits on "the pool" longer than a keepalive.
            await new Promise<void>((resolve) => {
              releaseRead = resolve;
            });
          }
          return store.reader()(ownerId, sessionId, query);
        },
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          return valid ? KEY : null;
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 20,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const pending = open(app, { Authorization: "Bearer csp_test" });
    for (let i = 0; i < 100 && !releaseRead; i += 1) await Bun.sleep(5);
    valid = false;
    // Past one keepalive the watchdog has seen the revocation even though
    // the read is still pending; releasing it afterwards must not stream.
    await Bun.sleep(60);
    releaseRead?.();
    // The watchdog fired while the read was blocked, so the response never
    // becomes a stream: it is the same 401 the middleware would have sent.
    const response = await pending;
    expect(response.status).toBe(401);
  });

  test("a revoked key closes a stream whose read never returns", async () => {
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    store.append(event(1));
    let valid = true;
    let releaseRead: (() => void) | undefined;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: async (ownerId, sessionId, query) => {
          if (query.after === "ev_1") {
            // The live read hangs on "the pool" past the revocation window.
            await new Promise<void>((resolve) => {
              releaseRead = resolve;
            });
          }
          return store.reader()(ownerId, sessionId, query);
        },
      },
    });
    let handle: ReturnType<typeof registerEventRoutes> | undefined;
    const app = createApiApp({
      keyStore: {
        async find() {
          return valid ? KEY : null;
        },
      },
      registerRoutes: (router) => {
        handle = registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 40,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const response = await open(app, { Authorization: "Bearer csp_test" });
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();
    wakeup.notify();
    for (let i = 0; i < 100 && !releaseRead; i += 1) await Bun.sleep(5);
    valid = false;
    const revokedAt = Date.now();
    // The body ends while the read is still pending: the watchdog closed it.
    expect(await frames.ended(1_000)).toBe(true);
    expect(Date.now() - revokedAt).toBeLessThan(200);
    expect(handle?.activeStreams()).toBe(1);
    releaseRead?.();
    for (let i = 0; i < 100 && handle?.activeStreams() !== 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle?.activeStreams()).toBe(0);
  });

  test("a stalled re-verification cannot stretch the revocation window", async () => {
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    store.append(event(1));
    // The middleware's lookup answers; every later lookup hangs, as a slow
    // key store would after a revocation. The stream must still end within
    // one keepalive of the last check that answered.
    let lookups = 0;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        readEvents: store.reader(),
      },
    });
    const app = createApiApp({
      keyStore: {
        find() {
          lookups += 1;
          return lookups === 1 ? Promise.resolve(KEY) : new Promise(() => {});
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 100,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const openedAt = Date.now();
    const response = await open(app, { Authorization: "Bearer csp_test" });
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    // Live events keep arriving; none may be written past the expiry.
    const feeder = setInterval(() => {
      store.append(event(store.events.length + 1));
      wakeup.notify();
    }, 10);
    let last: Frame | null = null;
    let lastAt = openedAt;
    for (;;) {
      const frame = await frames.next(1_000);
      if (frame === null) break;
      last = frame;
      lastAt = Date.now();
    }
    clearInterval(feeder);
    expect(last?.id).not.toBeNull();
    expect(lastAt - openedAt).toBeLessThan(100 + 30);
    // The frame cut-off above is the contract; the close itself only has to
    // follow, and under a loaded test runner it can trail by a few ticks.
    expect(Date.now() - openedAt).toBeLessThan(500);
    expect(lookups).toBe(2);
  });

  test("a watchdog timer starved past expiry does not close a valid stream", async () => {
    const { app, store, wakeup } = harness({ keepaliveMs: 100 });
    store.append(event(1));
    const response = await open(app);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();
    // Block the event loop for three keepalives: the half-interval check
    // fires late, after `verifiedUntil`. The key is still valid, so the
    // late check must refresh the window rather than count as a revocation.
    const until = Date.now() + 300;
    while (Date.now() < until) {
      /* busy */
    }
    store.append(event(2));
    wakeup.notify();
    expect((await frames.next())?.id).toBe("ev_2");
    await frames.cancel();
  });

  test("a first read that fails while a check is in flight does not leave the watchdog running", async () => {
    const wakeup = new FakeWakeup();
    let lookups = 0;
    const service = createSessionService({
      place: { observe: async () => {} },
      limits: {
        storageLimitBytes: 1e15,
        sessionCostLimitUsd: 1_000,
        sessionTokenLimit: null,
      },
      authorization: createAuthorizationPolicy(),
      controls: unusedControls,
      catalog: { connections: {}, repositories: {} },
      inputs: {
        acceptInputAtomic: async () => {
          throw new Error("not reached");
        },
        appendInputAtomic: async () => {
          throw new Error("not reached");
        },
      },
      reader: {
        listSessions: async () => ({ items: [], next_cursor: null }),
        countSessions: async () => {
          throw new Error("not reached");
        },
        getSession: async () => null,
        listTurns: async () => null,
        carriedTurns: async () => [],
        getTurn: async () => null,
        getReceipt: async () => null,
        memoryFileShown: () => Promise.reject(new Error("not reached")),
        auditHiddenTitles: async () => null,
        auditStoredTexts: async () => new Map(),
        auditToolCalls: async () => new Map(),
        auditMcpAccounts: async () => ({ tools: [], beforeOrIn: false }),
        auditAnsweredInSlack: async () => new Map(),
        routineAgent: async () => null,
        hiddenAgentRefs: async () => ({
          agentIds: new Set<string>(),
          releaseIds: new Set<string>(),
        }),
        // The first read fails at 70 ms: after the half-interval check has
        // started (50 ms) and before it answers (90 ms).
        readEvents: async () => {
          await Bun.sleep(70);
          throw new Error("database gone");
        },
      },
    });
    const app = createApiApp({
      keyStore: {
        async find() {
          lookups += 1;
          if (lookups > 1) await Bun.sleep(40);
          return KEY;
        },
      },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs: 100,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const response = await open(app, { Authorization: "Bearer csp_test" });
    expect(response.status).toBe(500);
    await Bun.sleep(400);
    // Middleware plus the one check already in flight; a re-armed watchdog
    // would have added several more by now.
    expect(lookups).toBe(2);
  });

  test("a removed stream count setting still set is named in one warning each, never its value", () => {
    const warned: unknown[][] = [];
    harness({
      noLongerRead: ["SSE_MAX_STREAMS", "SSE_MAX_STREAMS_PER_OWNER"],
      logger: {
        info() {},
        warn: (...line: unknown[]) => warned.push(line),
      },
    });
    expect(warned).toEqual([
      ["SSE_MAX_STREAMS is no longer read; remove it"],
      ["SSE_MAX_STREAMS_PER_OWNER is no longer read; remove it"],
    ]);
  });

  test("a person's ninth stream opens and the one that sent its last event longest ago rests", async () => {
    const { app, store, wakeup, handle } = harness();
    store.append(event(1));
    const controllers: AbortController[] = [];
    const openOn = async (
      session: string,
      headers: Record<string, string> = {},
    ) => {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await app.request(`/v1/sessions/${session}/events`, {
        headers: { Authorization: bearerFor(OWNER), ...headers },
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      return new FrameReader(response);
    };
    // Opened first, and the only one an event reaches later.
    const busy = await openOn(SESSION, { "Last-Event-ID": "ev_1" });
    await Bun.sleep(2);
    // Opened after it, and never sends anything.
    const idlest = await openOn(QUIET_SESSION);
    await Bun.sleep(2);
    const quiet: FrameReader[] = [];
    for (let i = 3; i <= 8; i += 1) quiet.push(await openOn(QUIET_SESSION));
    await Bun.sleep(2);
    store.append(event(2));
    wakeup.notify(SESSION);
    expect((await busy.next())?.id).toBe("ev_2");
    expect(handle.activeStreams()).toBe(8);

    const ninth = await openOn(SESSION);
    expect((await ninth.next())?.id).toBe("ev_1");
    expect(await idlest.next()).toEqual({ comment: "rested" });
    expect(await idlest.ended()).toBe(true);
    for (let i = 0; i < 100 && handle.activeStreams() > 8; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(8);
    // The others stay open: the next event reaches the first and the ninth.
    store.append(event(3));
    wakeup.notify(SESSION);
    expect((await busy.next())?.id).toBe("ev_3");
    expect((await ninth.next())?.id).toBe("ev_2");
    expect((await ninth.next())?.id).toBe("ev_3");
    await expect(quiet[0]?.next(50)).rejects.toThrow("timed out");
    for (const controller of controllers) controller.abort();
    for (let i = 0; i < 100 && handle.activeStreams() > 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(0);
  });

  test("a rested stream reopened with its last id gets what came meanwhile, once and in order", async () => {
    const { app, store } = harness();
    store.append(event(1));
    const controllers: AbortController[] = [];
    const openAfter = async (lastEventId?: string) => {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await open(
        app,
        lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId },
        { signal: controller.signal },
      );
      expect(response.status).toBe(200);
      return new FrameReader(response);
    };
    const first = await openAfter();
    expect((await first.next())?.id).toBe("ev_1");
    for (let i = 2; i <= 9; i += 1) await openAfter("ev_1");
    expect(await first.next()).toEqual({ comment: "rested" });
    expect(await first.ended()).toBe(true);

    store.append(event(2), event(3), event(4));
    const back = await openAfter("ev_1");
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await back.next())?.id ?? "");
    expect(ids).toEqual(["ev_2", "ev_3", "ev_4"]);
    await expect(back.next(100)).rejects.toThrow("timed out");
    for (const controller of controllers) controller.abort();
  });

  test("another person of the same workspace opening a ninth stream rests one of theirs, never mine", async () => {
    // Two people signed in to the same workspace.
    const workspaceId = crypto.randomUUID();
    const logins = new Map<string, ResolvedWebSession>();
    const signIn = (displayName: string) => {
      const token = crypto.randomUUID();
      logins.set(Buffer.from(hashWebSessionToken(token)).toString("hex"), {
        sessionId: crypto.randomUUID(),
        userId: crypto.randomUUID(),
        email: `${displayName.toLowerCase()}@example.com`,
        displayName,
        locale: null,
        workspaceId,
        role: "owner",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      return `${WEB_SESSION_COOKIE_NAME}=${token}`;
    };
    const identity = {
      resolveWebSession: async (tokenHash: Uint8Array) =>
        logins.get(Buffer.from(tokenHash).toString("hex")) ?? null,
      renewWebSession: async () => null,
    } as unknown as IdentityStore;
    const read = new FakeStore().reader();
    const service = {
      readEvents: (
        _caller: unknown,
        sessionId: string,
        query: ReadEventsQuery,
      ) => read(OWNER, sessionId, query),
    } as unknown as SessionService;
    let handle: ReturnType<typeof registerEventRoutes> | undefined;
    const app = createApiApp({
      identity,
      keyStore: { find: async () => null },
      registerRoutes: (router) => {
        handle = registerEventRoutes(router, service, {
          wakeup: new FakeWakeup(),
          logger: { info() {}, warn() {} },
        });
      },
    });
    const mine = signIn("Ana");
    const theirs = signIn("Ben");
    const controllers: AbortController[] = [];
    const openAs = async (cookie: string) => {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await app.request(
        `/v1/sessions/${QUIET_SESSION}/events`,
        { headers: { Cookie: cookie }, signal: controller.signal },
      );
      expect(response.status).toBe(200);
      return new FrameReader(response);
    };
    // Mine are opened first, so any count across the workspace would pick
    // one of them to rest.
    const myStreams: FrameReader[] = [];
    for (let i = 0; i < 8; i += 1) myStreams.push(await openAs(mine));
    const theirStreams: FrameReader[] = [];
    for (let i = 0; i < 9; i += 1) theirStreams.push(await openAs(theirs));

    expect(await theirStreams[0]?.next()).toEqual({ comment: "rested" });
    expect(await theirStreams[0]?.ended()).toBe(true);
    for (let i = 0; i < 100 && (handle?.activeStreams() ?? 0) > 16; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle?.activeStreams()).toBe(16);
    for (const stream of myStreams) {
      await expect(stream.next(30)).rejects.toThrow("timed out");
    }
    for (const stream of theirStreams.slice(1)) {
      await expect(stream.next(30)).rejects.toThrow("timed out");
    }
    for (const controller of controllers) controller.abort();
  });

  test("a stream put to rest while its first page is read ends as rested, not 401", async () => {
    const { app, store, handle } = harness();
    store.append(event(1));
    let releaseRead: (() => void) | undefined;
    store.hold = () => {
      if (releaseRead !== undefined) return undefined;
      return new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
    };
    const controllers: AbortController[] = [];
    const first = new AbortController();
    controllers.push(first);
    const pending = open(app, {}, { signal: first.signal });
    for (let i = 0; i < 100 && releaseRead === undefined; i += 1) {
      await Bun.sleep(5);
    }
    // Eight more of the same person's: the one still reading is the idlest.
    for (let i = 0; i < 8; i += 1) {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await app.request(
        `/v1/sessions/${QUIET_SESSION}/events`,
        {
          headers: { Authorization: bearerFor(OWNER) },
          signal: controller.signal,
        },
      );
      expect(response.status).toBe(200);
    }
    releaseRead?.();
    const response = await pending;
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect(await frames.next()).toEqual({ comment: "rested" });
    expect(await frames.ended()).toBe(true);
    for (const controller of controllers) controller.abort();
    for (let i = 0; i < 100 && handle.activeStreams() > 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(0);
  });

  test("a closed stream leaves its person's count: eight open after a close rest none, a ninth rests the idlest", async () => {
    const { app, handle } = harness();
    const controllers: AbortController[] = [];
    const openQuiet = async () => {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await app.request(
        `/v1/sessions/${QUIET_SESSION}/events`,
        {
          headers: { Authorization: bearerFor(OWNER) },
          signal: controller.signal,
        },
      );
      expect(response.status).toBe(200);
      return new FrameReader(response);
    };
    const streams: FrameReader[] = [];
    for (let i = 0; i < 8; i += 1) streams.push(await openQuiet());
    // The newest closes, not the idlest: only a count that still held it
    // would rest someone when the next one opens.
    controllers[7]?.abort();
    for (let i = 0; i < 100 && handle.activeStreams() > 7; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(7);

    await openQuiet();
    for (const stream of streams.slice(0, 7)) {
      await expect(stream.next(30)).rejects.toThrow("timed out");
    }

    await openQuiet();
    expect(await streams[0]?.next()).toEqual({ comment: "rested" });
    expect(await streams[0]?.ended()).toBe(true);
    for (let i = 0; i < 100 && handle.activeStreams() > 8; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(8);
    for (const controller of controllers) controller.abort();
  });

  test("a first page refused with 404 gives its replay place back: 33 unknown sessions later a stream still opens", async () => {
    const { app, store } = harness();
    store.append(event(1));
    // One more than the 32 replay places.
    for (let i = 0; i < 33; i += 1) {
      const refused = await Promise.race([
        app.request(`/v1/sessions/${crypto.randomUUID()}/events`, {
          headers: { Authorization: bearerFor(OWNER) },
        }),
        Bun.sleep(1_000).then(() => null),
      ]);
      expect(refused?.status).toBe(404);
    }
    const controller = new AbortController();
    const response = await Promise.race([
      open(app, {}, { signal: controller.signal }),
      Bun.sleep(1_000).then(() => null),
    ]);
    expect(response?.status).toBe(200);
    if (response) {
      const frames = new FrameReader(response);
      expect((await frames.next())?.id).toBe("ev_1");
    }
    controller.abort();
  });

  test("replays wait their place: no more pages are read at once than there are places, and every stream reaches the end", async () => {
    const { app, store, handle } = harness({
      concurrentReplays: 2,
      batchSize: 1,
    });
    for (let i = 1; i <= 5; i += 1) store.append(event(i));
    let reading = 0;
    let most = 0;
    store.hold = async () => {
      reading += 1;
      most = Math.max(most, reading);
      await Bun.sleep(5);
      reading -= 1;
    };
    const controllers = Array.from({ length: 6 }, () => new AbortController());
    const responses = await Promise.all(
      controllers.map((controller) =>
        open(app, {}, { signal: controller.signal }),
      ),
    );
    const received = await Promise.all(
      responses.map(async (response) => {
        expect(response.status).toBe(200);
        const frames = new FrameReader(response);
        const ids: string[] = [];
        for (let i = 0; i < 5; i += 1)
          ids.push((await frames.next())?.id ?? "");
        return ids;
      }),
    );
    for (const ids of received) {
      expect(ids).toEqual(["ev_1", "ev_2", "ev_3", "ev_4", "ev_5"]);
    }
    expect(most).toBe(2);
    for (const controller of controllers) controller.abort();
    for (let i = 0; i < 100 && handle.activeStreams() > 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(0);
  });

  test("a blocked keepalive write closes the stream within the bound", async () => {
    const { app, handle } = harness({ keepaliveMs: 40 });
    // No events and nobody reads the body: the first keepalive write blocks.
    const response = await open(app);
    expect(response.status).toBe(200);
    await Bun.sleep(20);
    expect(handle.activeStreams()).toBe(1);
    for (let i = 0; i < 100 && handle.activeStreams() !== 0; i += 1) {
      await Bun.sleep(10);
    }
    expect(handle.activeStreams()).toBe(0);
    await response.body?.cancel().catch(() => {});
  });

  test("releases its handle when the client disconnects", async () => {
    const { app, wakeup, handle } = harness();
    const controller = new AbortController();
    const response = await open(app, {}, { signal: controller.signal });
    const frames = new FrameReader(response);
    await wakeup.armed();
    expect(handle.activeStreams()).toBe(1);
    controller.abort();
    for (let i = 0; i < 100 && handle.activeStreams() > 0; i += 1) {
      await Bun.sleep(5);
    }
    expect(handle.activeStreams()).toBe(0);
    expect(wakeup.waiters).toHaveLength(0);
    await frames.cancel().catch(() => {});
  });

  test("answers 404 for a session of another owner", async () => {
    const { app, store } = harness();
    store.append(event(1));
    const response = await open(app, { Authorization: bearerFor("owner-b") });
    expect(response.status).toBe(404);
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "NOT_FOUND",
    );
  });

  test("answers 400 for a malformed cursor before streaming", async () => {
    const { app } = harness();
    const response = await open(app, { "Last-Event-ID": "not-a-cursor" });
    expect(response.status).toBe(400);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(apiErrorResponseSchema.parse(await response.json()).error.code).toBe(
      "BAD_REQUEST",
    );
  });

  test("treats an empty Last-Event-ID as absent", async () => {
    const { app, store } = harness();
    store.append(event(1));
    const response = await open(app, { "Last-Event-ID": "" });
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    expect((await frames.next())?.id).toBe("ev_1");
    await frames.cancel();
  });
});

describe("GET /v1/sessions/{id}/events on shutdown", () => {
  function recordingLogger() {
    const closes: unknown[] = [];
    return {
      closes,
      logger: {
        info(message: string, fields?: object) {
          if (message === "SSE stream closed") closes.push(fields);
        },
        warn() {},
      },
    };
  }

  test("ends an open stream as shutting_down and the reconnect misses nothing", async () => {
    const stop = new AbortController();
    const { closes, logger } = recordingLogger();
    const { app, store, wakeup, handle } = harness({
      stopWaiting: stop.signal,
      logger,
      keepaliveMs: 5_000,
    });
    store.append(event(1));
    const frames = new FrameReader(await open(app));
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();

    stop.abort();
    // Well inside one keepalive: the abort ends it, not the clock.
    expect(await frames.ended(1_000)).toBe(true);
    expect(closes).toEqual([
      expect.objectContaining({ reason: "shutting_down", events_sent: 1 }),
    ]);
    expect(handle.activeStreams()).toBe(0);
    expect(wakeup.waiters).toHaveLength(0);

    // Written while no process served the stream; the next one replays it.
    store.append(event(2), event(3));
    const next = harness({ store });
    const resumed = new FrameReader(
      await open(next.app, { "Last-Event-ID": "ev_1" }),
    );
    expect((await resumed.next())?.id).toBe("ev_2");
    expect((await resumed.next())?.id).toBe("ev_3");
    await resumed.cancel();
  });

  test("ends a stream whose read never returns", async () => {
    const stop = new AbortController();
    const { app, store, wakeup } = harness({
      stopWaiting: stop.signal,
      keepaliveMs: 5_000,
    });
    store.append(event(1));
    const frames = new FrameReader(await open(app));
    expect((await frames.next())?.id).toBe("ev_1");
    await wakeup.armed();
    store.hold = () => new Promise(() => {});
    const reads = store.reads.length;
    wakeup.notify();
    for (let i = 0; i < 50 && store.reads.length === reads; i += 1) {
      await Bun.sleep(5);
    }
    expect(store.reads.length).toBe(reads + 1);

    stop.abort();
    expect(await frames.ended(1_000)).toBe(true);
  });

  test("a stream asked for once shutdown has started ends at once", async () => {
    const stop = new AbortController();
    stop.abort();
    const { closes, logger } = recordingLogger();
    const { app, store, handle } = harness({
      stopWaiting: stop.signal,
      logger,
    });
    store.append(event(1));
    const response = await open(app);
    // Not a 401: the closed stream is the shutdown's, not a revocation.
    expect(response.status).toBe(200);
    expect(await new FrameReader(response).ended(1_000)).toBe(true);
    expect(closes).toEqual([
      expect.objectContaining({ reason: "shutting_down", events_sent: 0 }),
    ]);
    expect(handle.activeStreams()).toBe(0);
  });

  const DRAIN_MS = 2_000;

  async function drainWithOpenStream(wired: boolean) {
    const steps: string[] = [];
    const exits: number[] = [];
    const shutdown = createShutdown({
      logger: {
        info: (message: string) => steps.push(message),
        warn: (message: string) => steps.push(message),
        error: (message: string) => steps.push(message),
      },
      exit: (code) => exits.push(code),
      farewellMs: 0,
      drainMs: DRAIN_MS,
      closeMs: 1_000,
    });
    const { app, store, wakeup } = harness({
      keepaliveMs: 5_000,
      ...(wired ? { stopWaiting: shutdown.stopWaiting } : {}),
    });
    store.append(event(1));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: app.fetch,
    });
    try {
      const frames = new FrameReader(
        await fetch(
          `http://127.0.0.1:${server.port}/v1/sessions/${SESSION}/events`,
          { headers: { Authorization: bearerFor(OWNER) } },
        ),
      );
      expect((await frames.next())?.id).toBe("ev_1");
      await wakeup.armed();
      const startedAt = Date.now();
      await shutdown.run("SIGTERM", [server], []);
      const tookMs = Date.now() - startedAt;
      await frames.cancel().catch(() => {});
      return { steps, exits, tookMs };
    } finally {
      // Already stopped by the shutdown on the way here; a second stop on a
      // stopped Bun server never resolves, so it is not awaited.
      void server.stop(true);
    }
  }

  test("an open stream no longer holds the drain to its bound", async () => {
    // Before: the stream is cut only when the drain bound passes.
    const held = await drainWithOpenStream(false);
    expect(held.steps).toContain(
      "Drain deadline passed; closing open connections",
    );
    expect(held.tookMs).toBeGreaterThanOrEqual(DRAIN_MS);

    const ended = await drainWithOpenStream(true);
    expect(ended.steps).toContain("In-flight requests drained");
    expect(ended.steps).not.toContain(
      "Drain deadline passed; closing open connections",
    );
    expect(ended.tookMs).toBeLessThan(DRAIN_MS / 2);
    expect(ended.exits).toEqual([0]);
  });
});

describe("GET /v1/sessions/{id}/events on a sign-in cookie", () => {
  // The cookie's session check: the middleware's first call answers at once,
  // every later one waits for the test to answer it.
  function signedIn(keepaliveMs = 60_000) {
    const login: ResolvedWebSession = {
      sessionId: crypto.randomUUID(),
      userId: crypto.randomUUID(),
      email: "ada@example.com",
      displayName: "Ada",
      locale: null,
      workspaceId: crypto.randomUUID(),
      role: "owner",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    };
    const answers: Array<(live: boolean) => void> = [];
    let checks = 0;
    const identity = {
      resolveWebSession: async () => {
        checks += 1;
        if (checks === 1) return login;
        return new Promise<ResolvedWebSession | null>((resolve) => {
          answers.push((live) => resolve(live ? login : null));
        });
      },
      renewWebSession: async () => null,
    } as unknown as IdentityStore;
    const store = new FakeStore();
    const wakeup = new FakeWakeup();
    const read = store.reader();
    const service = {
      readEvents: (
        _caller: unknown,
        sessionId: string,
        query: ReadEventsQuery,
      ) => read(OWNER, sessionId, query),
    } as unknown as SessionService;
    const app = createApiApp({
      identity,
      keyStore: { find: async () => null },
      registerRoutes: (router) => {
        registerEventRoutes(router, service, {
          wakeup,
          keepaliveMs,
          logger: { info() {}, warn() {} },
        });
      },
    });
    const waitFor = async (done: () => boolean, tries = 100) => {
      for (let i = 0; i < tries && !done(); i += 1) await Bun.sleep(5);
      expect(done()).toBe(true);
    };
    return {
      app,
      store,
      wakeup,
      login,
      waitFor,
      answers,
      cookie: `${WEB_SESSION_COOKIE_NAME}=token`,
    };
  }

  // The cookie alone: `open` would add a key, which authenticates first.
  const openSignedIn = (app: ReturnType<typeof createApiApp>, cookie: string) =>
    app.request(`/v1/sessions/${SESSION}/events`, {
      headers: { Cookie: cookie },
    });

  test("a wake for its sign-in holds every frame until the re-check answers; a no ends the stream with none sent", async () => {
    const { app, store, wakeup, login, waitFor, answers, cookie } = signedIn();
    const response = await openSignedIn(app, cookie);
    expect(response.status).toBe(200);
    const frames = new FrameReader(response);
    await waitFor(() =>
      wakeup.waiters.some((item) => item.sessionId === login.sessionId),
    );

    wakeup.notify(login.sessionId);
    await waitFor(() => answers.length === 1);
    // A new turn lands while the re-check is still out: its frame must wait.
    store.append(event(1));
    wakeup.notify(SESSION);
    await Bun.sleep(200);
    answers[0]?.(false);

    expect(await frames.ended()).toBe(true);
  });

  test("a wake whose re-check says yes lets the held frame out and keeps watching the sign-in", async () => {
    const { app, store, wakeup, login, waitFor, answers, cookie } = signedIn();
    const frames = new FrameReader(await openSignedIn(app, cookie));
    await waitFor(() =>
      wakeup.waiters.some((item) => item.sessionId === login.sessionId),
    );

    wakeup.notify(login.sessionId);
    await waitFor(() => answers.length === 1);
    store.append(event(1));
    wakeup.notify(SESSION);
    answers[0]?.(true);
    expect((await frames.next())?.id).toBe(event(1).id);

    await waitFor(() =>
      wakeup.waiters.some((item) => item.sessionId === login.sessionId),
    );
    wakeup.notify(login.sessionId);
    await waitFor(() => answers.length === 2);
    answers[1]?.(false);
    expect(await frames.ended()).toBe(true);
  });

  test("a timed check that started before a wake cannot vouch for the stream past it", async () => {
    // The timed check first starts at half a keepalive.
    const { app, store, wakeup, login, waitFor, answers, cookie } =
      signedIn(1_000);
    const frames = new FrameReader(await openSignedIn(app, cookie));
    await waitFor(() => answers.length === 1, 400);
    // The sign-in ends and a check after it starts, while the first is out.
    wakeup.notify(login.sessionId);
    await waitFor(() => answers.length === 2);
    // The earlier check answers yes: it read the row before the end.
    answers[0]?.(true);
    await Bun.sleep(20);
    store.append(event(1));
    wakeup.notify(SESSION);
    await expect(frames.next(300)).rejects.toThrow("timed out");

    answers[1]?.(false);
    expect(await frames.ended()).toBe(true);
  });
});

describe("personOf", () => {
  test("streams count per person, not per workspace, and an agent's key on its own", () => {
    const workspaceId = crypto.randomUUID();
    const ana = crypto.randomUUID();
    const ben = crypto.randomUUID();
    const signedIn = (id: string) =>
      callerFor(
        {
          kind: "user",
          id,
          workspace_id: workspaceId,
          role: "owner",
          scopes: ["sessions:read"],
        },
        { kind: "web" },
        crypto.randomUUID(),
      );
    const key = (id: string) => ({
      kind: "api_key" as const,
      id,
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: ["sessions:read" as const],
    });
    // The partition the old count used is the same for both.
    expect(signedIn(ana).ownerId).toBe(signedIn(ben).ownerId);
    expect(personOf(signedIn(ana))).not.toBe(personOf(signedIn(ben)));
    const personalKey = crypto.randomUUID();
    expect(
      personOf(
        callerFor(key(personalKey), { kind: "api" }, crypto.randomUUID(), {
          creatorId: ana,
        }),
      ),
    ).toBe(personOf(signedIn(ana)));
    const agentKey = crypto.randomUUID();
    expect(
      personOf(
        callerFor(key(agentKey), { kind: "api" }, crypto.randomUUID(), {
          creatorId: ana,
          agentId: crypto.randomUUID(),
        }),
      ),
    ).toBe(`key:${agentKey}`);
  });
});
