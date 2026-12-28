import { expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import type { AssistantWebAddresses } from "@werft-ai/platform";
import {
  givenDigests,
  webAddressDigests,
} from "@werft-ai/system/web-addresses";
import { createEgressAuthorizer } from "./egress-authorizer.ts";

const bearer = crypto.randomUUID();
const PAGE = "https://page.example/a?id=1";
const SESSION = { session_id: crypto.randomUUID(), attempt_id: "att-1" };

type Kept = Parameters<AssistantWebAddresses["keepFound"]>[0];

async function asked(
  path: string,
  body: unknown,
  options: {
    keepFound?: (input: Kept) => Promise<void>;
    authorizeMcpEgress?: (request: unknown) => Promise<unknown>;
    headers?: Record<string, string>;
  } = {},
) {
  const logged: unknown[] = [];
  const { keepFound, authorizeMcpEgress, headers } = options;
  const response = await createEgressAuthorizer({
    gateway: { authorizeMcpEgress } as never,
    logger: createLogger({
      sinks: [{ write: (record) => void logged.push(record) }],
    }),
    token: bearer,
    ...(keepFound === undefined ? {} : { webAddresses: { keepFound } }),
  })(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        ...headers,
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, logged: JSON.stringify(logged) };
}

test("what an answer held is kept for the session the grant was for", async () => {
  const kept: Kept[] = [];
  const report = {
    source: "search",
    given: givenDigests({ query: "page" }),
    found: [webAddressDigests(PAGE)],
  };
  const keepFound = async (input: Kept) => void kept.push(input);
  const ref = Buffer.from(JSON.stringify(SESSION)).toString("base64url");
  for (const charged of [SESSION, { billing_ref: ref }]) {
    const body = { ...charged, ...report };
    expect((await asked("/web-addresses", body, { keepFound })).status).toBe(
      200,
    );
  }
  expect(kept).toEqual([
    { sessionId: SESSION.session_id, ...report } as Kept,
    { sessionId: SESSION.session_id, ...report } as Kept,
  ]);
  // An API from before keeps none, and an address itself is no digest.
  expect(
    (await asked("/web-addresses", { ...SESSION, ...report })).status,
  ).toBe(404);
  const plain = { ...SESSION, source: "tool", found: [{ exact: PAGE }] };
  expect((await asked("/web-addresses", plain, { keepFound })).status).toBe(
    400,
  );
  expect(kept).toHaveLength(2);
});

test("[보안] a report that cannot be kept fails, and no digest is logged", async () => {
  const found = [webAddressDigests(PAGE)];
  const { status, logged } = await asked(
    "/web-addresses",
    { ...SESSION, source: "tool", found },
    {
      keepFound: async () => {
        throw new Error("the database is away");
      },
    },
  );
  expect(status).toBeGreaterThanOrEqual(500);
  expect(logged).not.toBe("[]");
  for (const digest of [found[0]?.exact, found[0]?.loose, found[0]?.host]) {
    expect(logged).not.toContain(digest);
  }
});

test("a call says what goes into its tool, however much that is", async () => {
  const given = givenDigests(
    Array.from({ length: 5_000 }, (_, at) => `value ${at}`),
  );
  const questions: unknown[] = [];
  const ask = (headers = {}) =>
    asked(
      "/authorize",
      {
        token: crypto.randomUUID(),
        purpose: "mcp",
        server: "notes",
        rpc: { method: "tools/call", tool: "look" },
        given,
      },
      {
        headers,
        authorizeMcpEgress: async (request) => {
          questions.push(request);
          return { ...SESSION, upstream: {}, notes_addresses: true };
        },
      },
    );
  expect((await ask({ "x-werft-tool-input": "1" })).status).toBe(200);
  expect(questions).toMatchObject([{ given }]);
  // Any other question stays small.
  expect((await ask()).status).toBe(413);
  expect(questions).toHaveLength(1);
});
