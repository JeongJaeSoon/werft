import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresWorkerUnitOfWork,
  createProviderLine,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { createLogger, type LogRecord } from "@werft-ai/observability";
import {
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  createWorkerGateway,
  hashConversationCallToken,
  type ProviderLineAnswer,
} from "@werft-ai/platform";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { testCatalog } from "../../testing/catalog.ts";
import { claimed } from "../../testing/claims.ts";
import { authorizerError } from "../../testing/listener-refusal.ts";
import {
  createEgressAuthorizer,
  EGRESS_ASK_AGAIN_HEADER,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_EXCHANGE_ID_HEADER,
  EGRESS_PROVIDER_ASKED_AGAIN_HEADER,
  EGRESS_PROVIDER_LINE_HEADER,
  EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER,
  EGRESS_PROVIDER_RETRY_AFTER_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
  EGRESS_UNCACHED_REQUEST_BYTES_HEADER,
  EGRESS_USAGE_PATH,
  PROVIDER_REQUEST_TOO_LARGE,
} from "./egress-authorizer.ts";

// A model call's grant question while its provider holds calls back: the
// line's own rules are packages/db/src/limits/provider-line.test.ts.

const bearer = randomBytes(32).toString("hex");

type Deps = Parameters<typeof createEgressAuthorizer>[0];

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: ReturnType<typeof createWorkerGateway>;
let records: LogRecord[];

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  records = [];
  gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(db),
    catalog: testCatalog({
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: {
          kind: "api_key",
          value: "catalog-provider-key",
          ref: { stored: "connection:test-connection" },
        },
      },
      repositories: {
        "sample-app": {
          url: "https://git.invalid/agent/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
    },
  });
});

afterEach(async () => {
  await client.close();
});

const authorizer = (line: Partial<Deps>) =>
  createEgressAuthorizer({
    gateway,
    logger: createLogger({
      sinks: [{ write: (record) => void records.push(record) }],
    }),
    token: bearer,
    ...line,
  });

function post(
  authorize: (request: Request) => Promise<Response>,
  body: unknown,
  headers: Record<string, string> = {},
  path = EGRESS_AUTHORIZER_PATH,
) {
  return authorize(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearer}`,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

/** The headers of a grant question from a proxy that holds for the line. */
const holding = (exchangeId: string = crypto.randomUUID()) => ({
  [EGRESS_PROVIDER_LINE_HEADER]: "1",
  [EGRESS_EXCHANGE_ID_HEADER]: exchangeId,
});

/** A claimed session, and its provider's 429 kept on its connection. */
async function heldBack() {
  const claim = await claimed(db, gateway);
  const [target] = await db
    .select({
      connectionId: sql<string>`${schema.sessions.runtimeSpec} -> 'connection' ->> 'id'`,
      model: schema.sessions.model,
    })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, claim.session_id));
  if (!target?.model) throw new Error("the session names no model");
  await createProviderLine(db).recordThrottle({
    call: { sessionId: claim.session_id },
    model: target.model,
    retryAfterSeconds: 30,
  });
  return {
    claim,
    question: {
      token: claim.runtime_config.provider.auth.token,
      purpose: "provider",
    },
  };
}

const lineRows = () => db.select().from(schema.providerCallLine);

describe("a model call's grant question and the provider's line", () => {
  test("a proxy that does not hold for the line is granted as before while the provider's wait runs", async () => {
    const authorize = authorizer(createProviderLine(db));
    const { claim, question } = await heldBack();
    const plain = await post(authorize, question);
    expect(plain.status).toBe(200);
    expect(await plain.json()).toMatchObject({ session_id: claim.session_id });
    // An exchange named, as a proxy before the line already does.
    const named = await post(authorize, question, {
      [EGRESS_EXCHANGE_ID_HEADER]: crypto.randomUUID(),
    });
    expect(named.status).toBe(200);
    expect(await lineRows()).toEqual([]);
  });

  test("a proxy that holds is told to wait, with the call's grade and when to ask again, and is granted once the wait is over", async () => {
    const authorize = authorizer(createProviderLine(db));
    const { claim, question } = await heldBack();
    const waiting = await post(authorize, question, holding());
    expect(waiting.status).toBe(503);
    const [row] = await lineRows();
    expect(await errorOf(waiting)).toEqual(
      authorizerError({
        code: "BACKEND_UNAVAILABLE",
        message: expect.any(String),
        retryable: true,
        details: { reason_code: `provider_line_${row?.grade}` },
      }),
    );
    expect(
      Number(waiting.headers.get(EGRESS_ASK_AGAIN_HEADER)),
    ).toBeGreaterThan(0);
    await db.update(schema.providerThrottles).set({
      throttledUntil: sql`clock_timestamp() - interval '1 second'`,
    });
    const granted = await post(authorize, question, holding());
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({
      session_id: claim.session_id,
      attempt_id: claim.attempt_id,
    });
  });

  test("a conversation turn's call asks the line by its permit before its token is bound", async () => {
    const asked: unknown[] = [];
    const wait: ProviderLineAnswer = {
      go: false,
      grade: "first",
      askAgainMs: 750,
    };
    const authorize = authorizer({
      askProviderLine: async (asker, exchangeId) => {
        asked.push({ asker, exchangeId });
        return wait;
      },
    });
    const token = `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
    const exchangeId = crypto.randomUUID();
    const response = await post(
      authorize,
      { token, purpose: "provider" },
      holding(exchangeId),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get(EGRESS_ASK_AGAIN_HEADER)).toBe("750");
    expect(await errorOf(response)).toMatchObject({
      retryable: true,
      details: { reason_code: "provider_line_first" },
    });
    expect(asked).toEqual([
      {
        asker: { turnPermitTokenHash: hashConversationCallToken(token) },
        exchangeId,
      },
    ]);
  });

  test("a line that cannot be read lets the call go, and the log says so", async () => {
    const authorize = authorizer({
      askProviderLine: async () => {
        throw new Error("line unreadable");
      },
    });
    const { claim, question } = await heldBack();
    const response = await post(authorize, question, holding());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      session_id: claim.session_id,
    });
    expect(records.map((record) => record.message)).toContain(
      "Provider line unreadable; the call goes",
    );
  });

  test("the usage report of an answered call takes it out of the line; a report after the provider's error leaves it there, and a 429's names its exchange", async () => {
    const answered: string[] = [];
    const throttled: unknown[] = [];
    const authorize = authorizer({
      providerCallAnswered: async (exchangeId) =>
        void answered.push(exchangeId),
      recordThrottle: async (throttle) => void throttled.push(throttle),
    });
    const callId = crypto.randomUUID();
    const usage = {
      model: "claude-haiku-5",
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_creation_1h_input_tokens: 0,
      cache_read_input_tokens: 0,
      estimated: false,
    };
    const report = (exchangeId: string) => ({
      exchange_id: exchangeId,
      conversation_call_id: callId,
      usage,
    });
    const [done, refused] = [crypto.randomUUID(), crypto.randomUUID()];
    await post(authorize, report(done), {}, EGRESS_USAGE_PATH);
    await post(
      authorize,
      report(refused),
      {
        [EGRESS_PROVIDER_STATUS_HEADER]: "429",
        [EGRESS_PROVIDER_RETRY_AFTER_HEADER]: "9",
      },
      EGRESS_USAGE_PATH,
    );
    expect(answered).toEqual([done]);
    expect(throttled).toEqual([
      {
        call: { conversationCallId: callId },
        model: usage.model,
        retryAfterSeconds: 9,
        exchangeId: refused,
        askedAgain: false,
      },
    ]);
  });

  test("a conversation call's 429 is kept before its report ends the call, and one the proxy asks again is kept as asked again", async () => {
    const order: string[] = [];
    const authorize = authorizer({
      gateway: {
        ...gateway,
        recordMeteredCallUsage: async () => {
          order.push("ended");
          return { costUsd: 0, pricedBy: "table" };
        },
      },
      recordThrottle: async (throttle) => {
        await Bun.sleep(20);
        order.push(
          `kept askedAgain=${throttle.askedAgain} gives=${throttle.minuteInputTokens}`,
        );
      },
    });
    const report = {
      exchange_id: crypto.randomUUID(),
      conversation_call_id: crypto.randomUUID(),
      usage: {
        model: "claude-haiku-5",
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation_1h_input_tokens: 0,
        cache_read_input_tokens: 0,
        estimated: false,
      },
    };
    const answered = await post(
      authorize,
      report,
      {
        [EGRESS_PROVIDER_STATUS_HEADER]: "429",
        [EGRESS_PROVIDER_RETRY_AFTER_HEADER]: "9",
        [EGRESS_PROVIDER_ASKED_AGAIN_HEADER]: "1",
        [EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER]: "50000",
      },
      EGRESS_USAGE_PATH,
    );
    expect(answered.status).toBe(200);
    expect(order).toEqual(["kept askedAgain=true gives=50000", "ended"]);
  });

  test("a conversation call its provider answered as too large is kept so before its report ends it, and leaves the line", async () => {
    const order: string[] = [];
    const authorize = authorizer({
      gateway: {
        ...gateway,
        recordMeteredCallUsage: async () => {
          order.push("ended");
          return { costUsd: 0, pricedBy: "table" };
        },
      },
      callTooLarge: async (callId) => {
        await Bun.sleep(20);
        order.push(`too large ${callId}`);
      },
      providerCallAnswered: async (exchangeId) =>
        void order.push(`left ${exchangeId}`),
      recordThrottle: async () => void order.push("kept"),
    });
    const report = {
      exchange_id: crypto.randomUUID(),
      conversation_call_id: crypto.randomUUID(),
      usage: {
        model: "claude-haiku-5",
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation_1h_input_tokens: 0,
        cache_read_input_tokens: 0,
        estimated: false,
      },
    };
    const answered = await post(
      authorize,
      report,
      { [EGRESS_PROVIDER_STATUS_HEADER]: "413" },
      EGRESS_USAGE_PATH,
    );
    expect(answered.status).toBe(200);
    expect(order).toEqual([
      `too large ${report.conversation_call_id}`,
      `left ${report.exchange_id}`,
      "ended",
    ]);
  });

  test("a granted call is told the grade it stands in, and a waiting one found too large is refused as that, with the bytes the proxy told", async () => {
    const asked: unknown[] = [];
    let answer: ProviderLineAnswer = { go: true, grade: "second" };
    const authorize = authorizer({
      askProviderLine: async (_asker, _exchangeId, uncachedBytes) => {
        asked.push(uncachedBytes);
        return answer;
      },
    });
    const { claim, question } = await heldBack();
    const granted = await post(authorize, question, holding());
    expect(granted.status).toBe(200);
    expect(await granted.json()).toMatchObject({
      session_id: claim.session_id,
      provider_line: "second",
    });
    // A proxy that does not hold is told no grade: it would ask nothing again.
    const plain = await post(authorize, question);
    expect(await plain.json()).not.toHaveProperty("provider_line");

    answer = { go: false, tooLarge: true };
    const refused = await post(authorize, question, {
      ...holding(),
      [EGRESS_UNCACHED_REQUEST_BYTES_HEADER]: "4096000",
    });
    expect(refused.status).toBe(403);
    expect(await errorOf(refused)).toMatchObject({
      details: { reason_code: PROVIDER_REQUEST_TOO_LARGE },
    });
    expect(asked).toEqual([undefined, 4_096_000]);
  });
});
