import { expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import {
  createEgressAuthorizer,
  EGRESS_USAGE_PATH,
} from "./egress-authorizer.ts";
import {
  EGRESS_PROVIDER_ERROR_TYPE_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
} from "./headers.ts";

const bearer = crypto.randomUUID();
const conversationCallId = crypto.randomUUID();

/** One conversation call's report, and what the authorizer did with it. */
async function reported(headers: Record<string, string>, estimated = false) {
  const done: unknown[] = [];
  const slowly = (name: string) => async (said: unknown) => {
    await Bun.sleep(5);
    done.push([name, said]);
  };
  const answer = await createEgressAuthorizer({
    gateway: {
      recordMeteredCallUsage: async () => {
        done.push("settled");
        return { costUsd: 0, pricedBy: "table" };
      },
    } as never,
    logger: createLogger({ sinks: [] }),
    token: bearer,
    recordRefusal: slowly("refused"),
    providerCallWorked: slowly("worked"),
  })(
    new Request(`http://authorizer.invalid${EGRESS_USAGE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearer}`,
        ...headers,
      },
      body: JSON.stringify({
        exchange_id: crypto.randomUUID(),
        conversation_call_id: conversationCallId,
        usage: {
          model: "claude-haiku-5",
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_creation_1h_input_tokens: 0,
          cache_read_input_tokens: 0,
          estimated,
        },
      }),
    }),
  );
  expect(answer.status).toBe(200);
  return done;
}
const status = (value: string) => ({ [EGRESS_PROVIDER_STATUS_HEADER]: value });
const call = { conversationCallId };

test("a provider's 401, and its 403 that names an error type, is kept before the report settles the call", async () => {
  expect(await reported(status("401"))).toEqual([
    ["refused", { call, status: 401 }],
    "settled",
  ]);
  expect(
    await reported({
      ...status("403"),
      [EGRESS_PROVIDER_ERROR_TYPE_HEADER]: "permission_error",
    }),
  ).toEqual([["refused", { call, status: 403 }], "settled"]);
});

test("a 403 that names no error type, a limit and an outage are no refusal, nor an answer", async () => {
  for (const other of ["403", "429", "500", "529"]) {
    expect([other, await reported(status(other))]).toEqual([
      other,
      ["settled"],
    ]);
  }
});

test("a call its provider answered says so before the report settles it; one cut off, whose use is estimated, does not", async () => {
  expect(await reported({})).toEqual([["worked", call], "settled"]);
  expect(await reported({}, true)).toEqual(["settled"]);
});
