import { expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AgentChannelSearchService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAgentChannelSearchRoutes } from "./channel-search.ts";

const createApiApp = recordRouteErrors("routes/agents/channel-search.test.ts");

const AGENT = crypto.randomUUID();
const headers = {
  Authorization: bearerFor(crypto.randomUUID()),
  "Content-Type": "application/json",
};
const ask = (service: Partial<AgentChannelSearchService>, body?: unknown) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAgentChannelSearchRoutes(
        router,
        service as AgentChannelSearchService,
      ),
  }).request(`/v1/agents/${AGENT}/channel-search`, {
    headers,
    ...(body === undefined
      ? {}
      : { method: "PUT", body: JSON.stringify(body) }),
  });
const reading: AgentChannelSearchService["putAgentChannelSearch"] = async (
  _caller,
  agentId,
  body,
) => ({
  ...(await body()),
  workspace_channel_search: agentId === AGENT,
});

test("reads and saves the switch of the agent in the path", async () => {
  const read = await ask({
    getAgentChannelSearch: async (_caller, agentId) => ({
      channel_search_off: true,
      workspace_channel_search: agentId === AGENT,
    }),
  });
  expect([read.status, await read.json()]).toEqual([
    200,
    { channel_search_off: true, workspace_channel_search: true },
  ]);
  const saved = await ask(
    { putAgentChannelSearch: reading },
    { channel_search_off: true },
  );
  expect([saved.status, await saved.json()]).toEqual([
    200,
    { channel_search_off: true, workspace_channel_search: true },
  ]);
});

test("a body that is not the switch alone is 400, one too large 413", async () => {
  const statuses: number[] = [];
  for (const body of [
    { channel_search_off: "yes" },
    { channel_search_off: true, channel: "all" },
    {},
    { channel_search_off: true, pad: "x".repeat(REQUEST_BODY_MAX_BYTES) },
  ]) {
    statuses.push((await ask({ putAgentChannelSearch: reading }, body)).status);
  }
  expect(statuses).toEqual([400, 400, 400, 413]);
});

test("the service's refusals keep their status and code", async () => {
  const seen: unknown[] = [];
  for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
    const refuse = async () => {
      throw new SessionServiceError(code, "refused");
    };
    for (const answer of [
      await ask({ getAgentChannelSearch: refuse }),
      await ask(
        { putAgentChannelSearch: refuse },
        { channel_search_off: true },
      ),
    ]) {
      const body = (await answer.json()) as { error: { code: string } };
      seen.push([answer.status, body.error.code]);
    }
  }
  expect(seen).toEqual([
    [403, "FORBIDDEN"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [404, "NOT_FOUND"],
  ]);
});
