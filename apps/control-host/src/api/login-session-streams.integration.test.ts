import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SSE_SCHEMA_VERSION,
  type SseEvent,
  WEB_SESSION_COOKIE_NAME,
} from "@werft-ai/contracts";
import {
  type Database,
  DatabaseIdentityStore,
  issueOperatorPasswordReset,
  memberships,
  users,
  webSessions,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import type {
  EventPage,
  ReadEventsQuery,
  SessionService,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { liveSetupToken } from "../testing/setup-link.ts";
import { createApiApp } from "./app.ts";
import {
  generateWebSessionToken,
  hashPassword,
  hashWebSessionToken,
  WEB_SESSIONS_PER_USER,
} from "./auth.ts";
import { PasswordChecks } from "./password-checks.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import {
  PostgresSessionNotifier,
  type SessionEventWakeup,
} from "./session-notifier.ts";

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];
const BROWSER = { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE };
const MINE = "/v1/auth/me/login-sessions";
// The timed check alone would first look again after half of this, so a
// stream that closes inside the bound below was woken by the revocation.
const KEEPALIVE_MS = 60_000;
const REWAKE_BOUND_MS = 2_000;
const TURN_EVENTS = 3;

// PGlite has no second connection to LISTEN on; its own listen() feeds the
// same waiter contract the API's notifier serves.
class PGliteWakeup implements SessionEventWakeup {
  readonly #waiters = new Map<string, Set<() => void>>();

  wake(id: string): void {
    for (const done of [...(this.#waiters.get(id) ?? [])]) done();
  }

  wait(id: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = this.#waiters.get(id) ?? new Set();
      this.#waiters.set(id, waiters);
      const done = () => {
        waiters.delete(done);
        if (waiters.size === 0) this.#waiters.delete(id);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

// An event stream's body as it arrives: how many events, and whether the
// server ended it.
class OpenStream {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  #text = "";
  ended = false;

  constructor(response: Response) {
    if (!response.body) throw new Error("no body");
    this.#reader = response.body.getReader();
  }

  get events(): number {
    return this.#text.match(/^event: /gm)?.length ?? 0;
  }

  get connected(): boolean {
    return this.#text.includes(": connected");
  }

  async readUntil(done: () => boolean, deadline: number): Promise<void> {
    while (!done() && !this.ended) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      const chunk = await Promise.race([
        this.#reader.read(),
        Bun.sleep(remaining).then(() => null),
      ]);
      if (chunk === null) return;
      if (chunk.done) this.ended = true;
      else this.#text += new TextDecoder().decode(chunk.value);
    }
  }

  cancel(): Promise<void> {
    return this.#reader.cancel();
  }
}

type Browser = {
  id: string;
  send: (method: string, path: string) => Promise<Response>;
  stream: () => Promise<OpenStream>;
};

for (const engine of ENGINES) {
  describe(`an ended sign-in closes its open event streams at once (${engine})`, () => {
    let db: Database;
    let app: ReturnType<typeof createApiApp>;
    let close = async () => {};
    let workspaceId: string;
    const agentSessionId = randomUUID();
    const turn: SseEvent[] = [];
    const opened: OpenStream[] = [];

    // Only the event read is reached: a turn is what the worker appends and
    // raises on the channel, which is all the stream sees of it.
    const service = {
      readEvents: async (
        _caller: unknown,
        _sessionId: string,
        query: ReadEventsQuery,
      ): Promise<EventPage> => {
        const from = query.after === undefined ? 0 : Number(query.after);
        return {
          items: turn.slice(from, from + query.limit),
          more: turn.length > from + query.limit,
        };
      },
    } as unknown as SessionService;

    async function newTurn() {
      for (let i = 0; i < TURN_EVENTS; i += 1) {
        turn.push({
          id: String(turn.length + 1),
          event: "status",
          data: {
            schema_version: SSE_SCHEMA_VERSION,
            session_id: agentSessionId,
            turn_id: "1",
            attempt_id: "a1",
            occurred_at: new Date().toISOString(),
            data: { phase: "running" },
          },
        } as SseEvent);
      }
      await db.execute(
        sql`SELECT pg_notify('session_events', ${agentSessionId})`,
      );
    }

    beforeEach(async () => {
      turn.length = 0;
      let wakeup: SessionEventWakeup;
      if (engine === "PGlite") {
        const client: PGlite = await migratedPGlite();
        db = drizzle(client, { schema }) as unknown as Database;
        const pglite = new PGliteWakeup();
        await client.listen("session_events", (payload) =>
          pglite.wake(payload),
        );
        wakeup = pglite;
        close = () => client.close();
      } else {
        const database = await createTempDatabase({ prefix: "signin_streams" });
        const pool = new Pool({ connectionString: database.url, max: 4 });
        db = drizzlePostgres(pool, { schema });
        const notifier = new PostgresSessionNotifier(
          database.url,
          createLogger({ sinks: [new MemoryLogSink()] }),
        );
        await notifier.start();
        for (let i = 0; i < 200 && !notifier.listening; i += 1)
          await Bun.sleep(10);
        expect(notifier.listening).toBe(true);
        wakeup = notifier;
        close = async () => {
          await notifier.close();
          await pool.end();
          await database.drop();
        };
      }
      workspaceId = randomUUID();
      await db
        .insert(workspaces)
        .values({ id: workspaceId, slug: "acme", name: "Acme" });
      const identity = new DatabaseIdentityStore(db);
      const auth = { identity, passwords: new PasswordChecks() };
      app = createApiApp({
        identity,
        keyStore: { find: async () => null },
        registerPublicRoutes: (router) =>
          registerPublicAuthRoutes(router, auth),
        registerRoutes: (router) => {
          registerAuthRoutes(router, auth);
          registerEventRoutes(router, service, {
            wakeup,
            keepaliveMs: KEEPALIVE_MS,
            logger: { info() {}, warn() {} },
          });
        },
      });
    }, 60_000);

    afterEach(async () => {
      for (const stream of opened.splice(0)) await stream.cancel();
      await close();
    });

    async function person(
      name: string,
      role: "owner" | "member" = "member",
      workspace = workspaceId,
    ) {
      const userId = randomUUID();
      await db.insert(users).values({
        id: userId,
        email: `${name}@example.com`,
        displayName: name,
      });
      await db
        .insert(memberships)
        .values({ workspaceId: workspace, userId, role });
      return userId;
    }

    async function signIn(userId: string): Promise<Browser> {
      const token = generateWebSessionToken();
      const id = randomUUID();
      await db.insert(webSessions).values({
        id,
        userId,
        tokenHash: hashWebSessionToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        userAgent: "Mozilla/5.0",
      });
      return { id, ...browserOf(`${WEB_SESSION_COOKIE_NAME}=${token}`) };
    }

    const browserOf = (cookie: string): Pick<Browser, "send" | "stream"> => ({
      send: async (method, path) =>
        app.request(path, {
          method,
          headers: { ...BROWSER, Cookie: cookie },
        }),
      stream: async () => {
        const response = await app.request(
          `/v1/sessions/${agentSessionId}/events`,
          { headers: { Cookie: cookie } },
        );
        expect(response.status).toBe(200);
        const stream = new OpenStream(response);
        opened.push(stream);
        await stream.readUntil(() => stream.connected, Date.now() + 5_000);
        expect(stream.connected).toBe(true);
        return stream;
      },
    });

    const postJson = async (
      path: string,
      body: unknown,
      headers: HeadersInit = {},
    ) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    // Revokes, then starts a new turn at once, as the verification did: the
    // ended sign-in's stream must carry none of it and close well before the
    // timed check, and the kept sign-in's stream gets the whole turn.
    async function endsAtOnce(
      ended: Pick<Browser, "send" | "stream">,
      kept: Pick<Browser, "send" | "stream">,
      revoke: () => Promise<Response>,
    ) {
      const endedStream = await ended.stream();
      const keptStream = await kept.stream();
      const startedAt = Date.now();
      const answer = await revoke();
      expect(answer.status).toBeLessThan(300);
      await newTurn();
      await endedStream.readUntil(() => false, startedAt + REWAKE_BOUND_MS);
      const closedAfterMs = Date.now() - startedAt;
      await keptStream.readUntil(
        () => keptStream.events >= TURN_EVENTS,
        Date.now() + 5_000,
      );
      expect({
        events: endedStream.events,
        ended: endedStream.ended,
      }).toEqual({ events: 0, ended: true });
      expect(closedAfterMs).toBeLessThan(REWAKE_BOUND_MS);
      expect({ events: keptStream.events, ended: keptStream.ended }).toEqual({
        events: TURN_EVENTS,
        ended: false,
      });
      expect((await ended.send("GET", "/v1/auth/me")).status).toBe(401);
      expect((await kept.send("GET", "/v1/auth/me")).status).toBe(200);
    }

    test("ending one session from another closes that session's stream at once", async () => {
      const ada = await person("ada");
      const lost = await signIn(ada);
      const here = await signIn(ada);
      await endsAtOnce(lost, here, () =>
        here.send("DELETE", `${MINE}/${lost.id}`),
      );
    });

    test("ending every other session closes their streams at once and keeps the asking one", async () => {
      const ada = await person("ada");
      const lost = await signIn(ada);
      const here = await signIn(ada);
      await endsAtOnce(lost, here, () =>
        here.send("POST", `${MINE}/revoke-others`),
      );
    });

    test("ending the session that asks closes its own stream at once", async () => {
      const ada = await person("ada");
      const here = await signIn(ada);
      const other = await signIn(ada);
      await endsAtOnce(here, other, () =>
        here.send("DELETE", `${MINE}/${here.id}`),
      );
    });

    test("logging out closes that session's stream at once", async () => {
      const ada = await person("ada");
      const here = await signIn(ada);
      const other = await signIn(ada);
      await endsAtOnce(here, other, () => here.send("POST", "/v1/auth/logout"));
    });

    test("a password reset closes the user's streams at once and not another user's", async () => {
      const ada = await person("ada", "owner");
      const adas = await signIn(ada);
      const bobs = await signIn(await person("bob"));
      const token = generateWebSessionToken();
      const issued = await issueOperatorPasswordReset(db, {
        id: randomUUID(),
        email: "ada@example.com",
        tokenHash: hashWebSessionToken(token),
        ttlMs: 60 * 60 * 1000,
        receiptId: randomUUID(),
      });
      expect(issued.outcome).toBe("issued");
      await endsAtOnce(adas, bobs, () =>
        postJson("/v1/auth/password-reset", {
          token,
          password: `reset-${randomUUID()}`,
        }),
      );
    });

    test("a login past the per-user limit closes the oldest login's stream at once and not the others'", async () => {
      const ada = await person("ada");
      const password = randomUUID();
      await db
        .update(users)
        .set({ passwordHash: await hashPassword(password) })
        .where(eq(users.id, ada));
      const login = () =>
        postJson(
          "/v1/auth/login",
          { email: "ada@example.com", password },
          BROWSER,
        );
      const signedIn = async () => {
        const response = await login();
        expect(response.status).toBe(200);
        return browserOf(
          (response.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "",
        );
      };
      const oldest = await signedIn();
      for (let i = 0; i < WEB_SESSIONS_PER_USER - 2; i += 1) await signedIn();
      const newest = await signedIn();
      // The next login is the one past the limit: it ends the oldest.
      await endsAtOnce(oldest, newest, login);
    });

    test("recovering the owner closes the workspace's streams at once and not another workspace's", async () => {
      // No live owner: the state recovery is for.
      const adas = await signIn(await person("ada"));
      const elsewhere = randomUUID();
      await db.insert(workspaces).values({
        id: elsewhere,
        slug: "elsewhere",
        name: "Elsewhere",
        createdAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      const carols = await signIn(await person("carol", "member", elsewhere));
      const setupToken = await liveSetupToken(db, "rescue@example.com");
      await endsAtOnce(adas, carols, () =>
        postJson("/v1/auth/bootstrap", {
          setup_token: setupToken,
          email: "rescue@example.com",
          password: `rescue-${randomUUID()}`,
          display_name: "Rescue",
          workspace_name: "Acme",
          workspace_slug: "acme",
        }),
      );
    });
  });
}
