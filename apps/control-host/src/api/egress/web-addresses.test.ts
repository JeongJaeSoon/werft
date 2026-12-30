import { expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import type { AssistantWebAddresses } from "@werft-ai/platform";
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
  } = {},
) {
  const logged: unknown[] = [];
  const { keepFound } = options;
  const response = await createEgressAuthorizer({
    gateway: {} as never,
    logger: createLogger({
      sinks: [{ write: (record) => void logged.push(record) }],
    }),
    token: bearer,
    ...(keepFound === undefined ? {} : { webAddresses: { keepFound } }),
  })(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, logged: JSON.stringify(logged) };
}

test("what an answer held is kept for the session the grant was for", async () => {
  const kept: Kept[] = [];
  const report = { met: [PAGE], ask: ["https://told.example/"] };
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
  // An API from before keeps none, and what is no address is refused.
  expect(
    (await asked("/web-addresses", { ...SESSION, ...report })).status,
  ).toBe(404);
  for (const wrong of [
    "page.example",
    `${PAGE}&more=${"1".repeat(4_096)}`,
    { exact: PAGE },
  ]) {
    const body = { ...SESSION, met: [], ask: [wrong] };
    const { status } = await asked("/web-addresses", body, { keepFound });
    expect(status).toBe(400);
  }
  expect(kept).toHaveLength(2);
});

test("[보안] a report that cannot be kept fails, and no address is logged", async () => {
  const { status, logged } = await asked(
    "/web-addresses",
    { ...SESSION, met: [], ask: [PAGE] },
    {
      keepFound: async () => {
        throw new Error("the database is away");
      },
    },
  );
  expect(status).toBeGreaterThanOrEqual(500);
  expect(logged).not.toBe("[]");
  expect(logged).not.toContain("page.example");
});

test("a report may be long, and any other question stays small", async () => {
  const ask = Array.from(
    { length: 5_000 },
    (_, at) => `https://a.example/${at}`,
  );
  let kept = 0;
  const keepFound = async (input: Kept) => {
    kept = [...input.ask].length;
  };
  const body = { ...SESSION, met: [], ask };
  expect((await asked("/web-addresses", body, { keepFound })).status).toBe(200);
  expect(kept).toBe(5_000);
  expect((await asked("/authorize", body)).status).toBe(413);
});
