import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type StartTaskProposalResponse,
  startTaskProposalResponseSchema,
} from "@werft-ai/contracts";
import {
  type ListTaskProposalsResponse,
  listTaskProposalsResponseSchema,
} from "@werft-ai/contracts/task-proposals-api";
import {
  type ConsoleTaskProposalStart,
  SessionServiceError,
  type TaskProposalListService,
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
type List = TaskProposalListService["list"];

const unlisted: List = async () => {
  throw new Error("not listed");
};

const app = (startTaskProposal: Start, list: List = unlisted) =>
  createApiApp({
    registerRoutes: (router) =>
      registerTaskProposalStartRoutes(router, { startTaskProposal }, { list }),
  });

const unpressed: Start = async () => {
  throw new Error("not pressed");
};

describe("GET /v1/task-proposals", () => {
  test("answers the service's page, the query passed on", async () => {
    const page: ListTaskProposalsResponse = {
      items: [
        {
          id: PROPOSAL,
          agent_id: AGENT,
          agent_name: "Release helper",
          opened_at: "2026-11-24T00:00:09.000Z",
          expires_at: "2026-11-25T00:00:09.000Z",
          title: null,
          goal: null,
          done_when: null,
          words: null,
          reason: null,
          repository_reads: null,
          slack_thread: null,
          withheld: true,
        },
      ],
      next_cursor: null,
    };
    const asked: unknown[] = [];
    const response = await app(unpressed, async (_caller, query) => {
      asked.push(query);
      return page;
    }).request("/v1/task-proposals?limit=5", { headers: owner });

    expect(response.status).toBe(200);
    expect(
      listTaskProposalsResponseSchema.parse(await response.json()),
    ).toEqual(page);
    expect(asked).toEqual([{ limit: 5 }]);
  });

  test("answers 400 for a limit past the page's most", async () => {
    const response = await app(unpressed).request(
      "/v1/task-proposals?limit=101",
      { headers: owner },
    );
    expect(response.status).toBe(400);
  });

  test("answers 403 when the service refuses the caller", async () => {
    const response = await app(unpressed, async () => {
      throw new SessionServiceError("FORBIDDEN", "forbidden");
    }).request("/v1/task-proposals", { headers: owner });
    expect(response.status).toBe(403);
  });

  test("answers 401 without a credential", async () => {
    const response = await app(unpressed).request("/v1/task-proposals");
    expect(response.status).toBe(401);
  });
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
