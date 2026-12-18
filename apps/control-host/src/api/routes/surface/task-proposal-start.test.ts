import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type StartTaskProposalResponse,
  startTaskProposalResponseSchema,
} from "@werft-ai/contracts";
import {
  type ConsoleTaskProposalStart,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerTaskProposalStartRoutes } from "./task-proposal-start.ts";

const createApiApp = recordRouteErrors(
  "routes/surface/task-proposal-start.test.ts",
);

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
const PROPOSAL = randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/task-proposals/${PROPOSAL}/start`;

type Start = ConsoleTaskProposalStart["startTaskProposal"];

const app = (startTaskProposal: Start) =>
  createApiApp({
    registerRoutes: (router) =>
      registerTaskProposalStartRoutes(router, { startTaskProposal }),
  });

describe("POST /v1/agents/{id}/task-proposals/{proposal_id}/start", () => {
  test.each<StartTaskProposalResponse>([
    { result: "started", reason: null },
    { result: "already_started", reason: null },
    { result: "expired", reason: null },
    { result: "refused", reason: "unlinked" },
  ])(
    "answers what the press came to for the agent and proposal named: %o",
    async (answer) => {
      const asked: [string, string][] = [];
      const response = await app(async (_caller, agentId, proposalId) => {
        asked.push([agentId, proposalId]);
        return answer;
      }).request(path, { method: "POST", headers: owner });

      expect(response.status).toBe(200);
      expect(
        startTaskProposalResponseSchema.parse(await response.json()),
      ).toEqual(answer);
      expect(asked).toEqual([[AGENT, PROPOSAL]]);
    },
  );

  test("answers 404 for a proposal id that is no uuid, pressing nothing", async () => {
    let pressed = false;
    const response = await app(async () => {
      pressed = true;
      return { result: "started", reason: null };
    }).request(`/v1/agents/${AGENT}/task-proposals/nope/start`, {
      method: "POST",
      headers: owner,
    });
    expect(response.status).toBe(404);
    expect(pressed).toBe(false);
  });

  test("answers 404 when the service finds no such proposal", async () => {
    const response = await app(async () => {
      throw new SessionServiceError("NOT_FOUND", "not found");
    }).request(path, { method: "POST", headers: owner });
    expect(response.status).toBe(404);
  });

  test("answers 403 when the service refuses the caller", async () => {
    const response = await app(async () => {
      throw new SessionServiceError("FORBIDDEN", "forbidden");
    }).request(path, { method: "POST", headers: owner });
    expect(response.status).toBe(403);
  });

  test("answers 401 without a credential", async () => {
    const response = await app(async () => ({
      result: "started",
      reason: null,
    })).request(path, { method: "POST" });
    expect(response.status).toBe(401);
  });
});
