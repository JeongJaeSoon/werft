import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { TOLD_ERRORS_MAX, type ToldError } from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { hashToken } from "@werft-ai/platform";
import { recordingLogger } from "../../testing/listener-refusal.ts";
import {
  createToldErrorsHandler,
  EGRESS_TOLD_ERRORS_PATH,
} from "./told-errors.ts";

const BEARER = randomBytes(20).toString("hex");
const TOKEN = randomBytes(20).toString("hex");
const TOLD = {
  error: agentError("ADDRESS_NOT_ALLOWED", { fill: { host: "a.example.com" } }),
  names: ["a.example.com"],
};

function setup(keep = async () => true) {
  const kept: Array<[Uint8Array, readonly ToldError[], readonly string[]]> = [];
  const handler = createToldErrorsHandler({
    keep: async (hash, told, reached = []) => {
      kept.push([hash, told, reached]);
      return keep();
    },
    logger: recordingLogger().logger,
    token: BEARER,
  });
  const post = async (body: unknown, bearer = BEARER, method = "POST") =>
    (
      await handler(
        new Request(`http://authorizer.internal${EGRESS_TOLD_ERRORS_PATH}`, {
          method,
          headers: { authorization: `Bearer ${bearer}` },
          ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
        }),
      )
    ).status;
  return { kept, post };
}

test("what the proxy told an agent is kept under the token's hash, whoever the token is of", async () => {
  const { kept, post } = setup(async () => false);
  expect(await post({ token: TOKEN, told: [TOLD] })).toBe(204);
  expect(kept).toEqual([[hashToken(TOKEN), [TOLD], []]]);
});

test("a host reached after all is a report of its own", async () => {
  const { kept, post } = setup();
  const token = crypto.randomUUID();
  const reached = ["a.example.com"];
  expect(await post({ token, told: [], reached })).toBe(204);
  expect(kept).toEqual([[hashToken(token), [], reached]]);
  for (const nothing of [[], [""], Array(5).fill("a.example.com")]) {
    expect(await post({ token, told: [], reached: nothing })).toBe(400);
  }
  expect(kept).toHaveLength(1);
});

test("[보안] nothing is kept for a caller that is not the proxy, or in another shape", async () => {
  const { kept, post } = setup();
  expect(await post({ token: TOKEN, told: [TOLD] }, TOKEN)).toBe(401);
  expect(await post(null, BEARER, "GET")).toBe(405);
  for (const body of [
    { told: [TOLD] },
    { token: TOKEN, told: [] },
    { token: TOKEN, told: Array(TOLD_ERRORS_MAX + 1).fill(TOLD) },
    { token: TOKEN, told: [{ ...TOLD, error: { code: "x" } }] },
    { token: TOKEN, told: [TOLD], session_id: crypto.randomUUID() },
  ]) {
    expect(await post(body)).toBe(400);
  }
  const huge = { ...TOLD, names: ["n".repeat(200_000)] };
  expect(await post({ token: TOKEN, told: [huge] })).toBe(413);
  expect(kept).toEqual([]);
});

test("a store that is down is answered 503", async () => {
  const { post } = setup(() => Promise.reject(new Error("down")));
  expect(await post({ token: TOKEN, told: [TOLD] })).toBe(503);
});
