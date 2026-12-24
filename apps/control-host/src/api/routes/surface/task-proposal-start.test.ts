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
const ROUTINE = randomUUID();
const owner = { Authorization: bearerFor(WORKSPACE) };
const path = `/v1/agents/${AGENT}/task-proposals/${PROPOSAL}/start`;

type Start = ConsoleTaskProposalStart["startTaskProposal"];
type List = TaskProposalListService["list"];

const unlisted: List = async () => {
  throw new Error("not listed");
};

type Skip = TaskProposalListService["skip"];

const unskipped: Skip = async () => {
  throw new Error("not skipped");
};

const app = (
  startTaskProposal: Start,
  list: List = unlisted,
  skip: Skip = unskipped,
) =>
  createApiApp({
    registerRoutes: (router) =>
      registerTaskProposalStartRoutes(
        router,
        { startTaskProposal },
        { list, skip },
      ),
  });

const unpressed: Start = async () => {
  throw new Error("not pressed");
};

describe("GET /v1/task-proposals", () => {
  test("an open proposal names its routine and run: the service's page, the query passed on", async () => {
    const page: ListTaskProposalsResponse = {
      items: [
        {
          id: PROPOSAL,
          agent_id: AGENT,
          agent_name: "Release helper",
          routine: { id: ROUTINE, name: "advisories", run_id: randomUUID() },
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
    }).request(`/v1/task-proposals?limit=5&routine_id=${ROUTINE}`, {
      headers: owner,
    });

    expect(response.status).toBe(200);
    expect(
      listTaskProposalsResponseSchema.parse(await response.json()),
    ).toEqual(page);
    expect(asked).toEqual([{ limit: 5, routine_id: ROUTINE }]);
  });

  test("passes one agent's narrowing on, and refuses an agent id that is no id", async () => {
    const asked: unknown[] = [];
    const response = await app(unpressed, async (_caller, query) => {
      asked.push(query);
      return { items: [], next_cursor: null };
    }).request(`/v1/task-proposals?agent_id=${AGENT}`, { headers: owner });

    expect(response.status).toBe(200);
    expect(asked).toEqual([{ agent_id: AGENT, limit: 50 }]);
    const refused = await app(unpressed).request(
      "/v1/task-proposals?agent_id=nope",
      { headers: owner },
    );
    expect(refused.status).toBe(400);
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
});

describe("POST /v1/task-proposals/{proposal_id}/skip", () => {
  const skipPath = `/v1/task-proposals/${PROPOSAL}/skip`;

  test("answers 204 with no body once the service skips the proposal named", async () => {
    const asked: string[] = [];
    const response = await app(unpressed, unlisted, async (_caller, id) => {
      asked.push(id);
    }).request(skipPath, { method: "POST", headers: owner });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(asked).toEqual([PROPOSAL]);
  });

  test("answers 404 for a proposal id that is no uuid, skipping nothing", async () => {
    let skipped = false;
    const response = await app(unpressed, unlisted, async () => {
      skipped = true;
    }).request("/v1/task-proposals/nope/skip", {
      method: "POST",
      headers: owner,
    });
    expect(response.status).toBe(404);
    expect(skipped).toBe(false);
  });

  test("answers 404 when the service finds no such proposal for the caller", async () => {
    const response = await app(unpressed, unlisted, async () => {
      throw new SessionServiceError("NOT_FOUND", "not found");
    }).request(skipPath, { method: "POST", headers: owner });
    expect(response.status).toBe(404);
  });

  test("answers 403 when the service refuses the caller", async () => {
    const response = await app(unpressed, unlisted, async () => {
      throw new SessionServiceError("FORBIDDEN", "forbidden");
    }).request(skipPath, { method: "POST", headers: owner });
    expect(response.status).toBe(403);
  });

  test("answers 401 without a credential", async () => {
    const response = await app(unpressed).request(skipPath, {
      method: "POST",
    });
    expect(response.status).toBe(401);
  });
});

describe("POST /v1/agents/{id}/task-proposals/{proposal_id}/start", () => {
  test.each<StartTaskProposalResponse>([
    { result: "started", reason: null },
    { result: "started", reason: null, session_id: randomUUID() },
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
