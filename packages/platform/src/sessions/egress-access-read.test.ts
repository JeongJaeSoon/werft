import { describe, expect, test } from "bun:test";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/service-errors.ts";
import {
  createEgressAccessReadService,
  egressAccessesAccess,
} from "./egress-access-read.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const AGENT = crypto.randomUUID();
/** Whom the lines' turns are read for: the caller, with what they may use. */
const VIEWER = {
  userId: null,
  apiKeyId: null,
  keyAgentId: null,
  agentIds: [],
  privateChannels: [],
};

const LINE = {
  route: "forward" as const,
  route_ref: null,
  host: "api.example.com",
  port: 443,
  network: "public" as const,
  connections: 2,
  bytes_sent: 10,
  bytes_received: 20,
};

function setup(options: {
  agentId: string | null;
  refuse?: { action: string; reason: string };
}) {
  const asked: { action: string; kind: string; id: string | null }[] = [];
  // The allowed decisions the policy keeps in the audit log: those asked
  // without a record option.
  const recorded: string[] = [];
  const listed: unknown[] = [];
  const summarized: unknown[] = [];
  const authorization = {
    authorize: async (
      request: AuthorizationRequest,
      authorizeOptions?: { record?: false | "deny" },
    ) => {
      asked.push({
        action: request.action,
        kind: request.resource.kind,
        id: request.resource.id,
      });
      if (authorizeOptions?.record === undefined) {
        recorded.push(request.action);
      }
      return (options.refuse?.action === request.action
        ? {
            outcome: "deny",
            reason_code: options.refuse.reason,
            effective_scopes: [],
          }
        : {
            outcome: "allow",
            reason_code: "ok",
          }) as unknown as AuthorizationDecision;
    },
  };
  const read = createEgressAccessReadService({
    authorization,
    store: {
      sessionAgent: async () => options.agentId,
      listOfSession: async (input) => {
        listed.push(input);
        return {
          items: [
            {
              ...LINE,
              first_allowed_at: "2026-12-08T00:00:00.000Z",
              last_at: "2026-12-08T00:05:00.000Z",
              turn_id: "1",
            },
          ],
          nextCursor: "next",
        };
      },
      requests: async () => ({ items: [], nextCursor: null }),
      summaries: async (input) => {
        summarized.push(input);
        return {
          items: [
            {
              ...LINE,
              first_on: "2026-12-07",
              last_on: "2026-12-08",
              agent_id: AGENT,
              turns: 1,
            },
          ],
          nextCursor: null,
        };
      },
    },
  });
  return { authorization, read, asked, recorded, listed, summarized };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SessionServiceError)) throw error;
  return error.code;
}

describe("a session's reached addresses", () => {
  test("reads the session, then the agent's egress_access.read, then the page with the route and cursor", async () => {
    const { read, asked, listed, recorded } = setup({ agentId: AGENT });
    expect(
      await read.listSessionEgressAccesses(testCaller(WORKSPACE), SESSION, {
        route: "repository",
        cursor: "abc",
        limit: 20,
      }),
    ).toEqual({
      items: [
        {
          ...LINE,
          first_allowed_at: "2026-12-08T00:00:00.000Z",
          last_at: "2026-12-08T00:05:00.000Z",
          turn_id: "1",
        },
      ],
      next_cursor: "next",
    });
    expect(asked).toEqual([
      { action: "session.read", kind: "session", id: SESSION },
      { action: "egress_access.read", kind: "agent", id: AGENT },
    ]);
    expect(listed).toEqual([
      { sessionId: SESSION, route: "repository", cursor: "abc", limit: 20 },
    ]);
    expect(recorded).toContain("egress_access.read");
  });

  test("a session without an agent asks on the workspace", async () => {
    const { read, asked } = setup({ agentId: null });
    await read.listSessionEgressAccesses(testCaller(WORKSPACE), SESSION, {
      limit: 50,
    });
    expect(asked[1]).toEqual({
      action: "egress_access.read",
      kind: "workspace",
      id: WORKSPACE,
    });
  });

  test("whoever may read the session but not the agent's records is refused 403, and nothing is listed", async () => {
    const { read, listed } = setup({
      agentId: AGENT,
      refuse: { action: "egress_access.read", reason: "role" },
    });
    expect(
      await failure(
        read.listSessionEgressAccesses(testCaller(WORKSPACE), SESSION, {
          limit: 50,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(listed).toEqual([]);
  });

  test("a session the caller may not read is 404 before the agent is asked", async () => {
    const { read, asked, listed } = setup({
      agentId: AGENT,
      refuse: { action: "session.read", reason: "not_found" },
    });
    expect(
      await failure(
        read.listSessionEgressAccesses(testCaller(WORKSPACE), SESSION, {
          limit: 50,
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(asked).toEqual([
      { action: "session.read", kind: "session", id: SESSION },
    ]);
    expect(listed).toEqual([]);
  });
});

describe("reached addresses folded by agent", () => {
  test("the workspace's lines ask egress_access.read on the workspace and read every agent's", async () => {
    const { read, asked, summarized } = setup({ agentId: null });
    await read.listWorkspaceEgressAccesses(testCaller(WORKSPACE), {
      route: "packages",
      limit: 20,
    });
    expect(asked).toEqual([
      { action: "egress_access.read", kind: "workspace", id: WORKSPACE },
    ]);
    expect(summarized).toEqual([
      { workspaceId: WORKSPACE, viewer: VIEWER, route: "packages", limit: 20 },
    ]);
  });

  test("one agent's lines ask egress_access.read on that agent and read that agent's alone", async () => {
    const { read, asked, summarized } = setup({ agentId: null });
    await read.listAgentEgressAccesses(
      testCaller(WORKSPACE),
      AGENT.toUpperCase(),
      { limit: 50 },
    );
    expect(asked).toEqual([
      { action: "egress_access.read", kind: "agent", id: AGENT },
      { action: "egress_access.read", kind: "workspace", id: WORKSPACE },
    ]);
    expect(summarized).toEqual([
      {
        workspaceId: WORKSPACE,
        viewer: VIEWER,
        agentId: AGENT,
        presentTeamOnly: false,
        limit: 50,
      },
    ]);
  });

  test("refused, nothing is read", async () => {
    const { read, summarized } = setup({
      agentId: null,
      refuse: { action: "egress_access.read", reason: "role" },
    });
    expect(
      await failure(
        read.listWorkspaceEgressAccesses(testCaller(WORKSPACE), { limit: 50 }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await failure(
        read.listAgentEgressAccesses(testCaller(WORKSPACE), AGENT, {
          limit: 50,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(summarized).toEqual([]);
  });
});

describe("a session's detail", () => {
  test("says whether the reader may read the addresses, asked without a record", async () => {
    const allowed = setup({ agentId: null });
    expect(
      await egressAccessesAccess(allowed.authorization, testCaller(WORKSPACE), {
        agent: { id: AGENT },
      }),
    ).toEqual({ egress_accesses_readable: true });
    const refused = setup({
      agentId: null,
      refuse: { action: "egress_access.read", reason: "role" },
    });
    expect(
      await egressAccessesAccess(refused.authorization, testCaller(WORKSPACE), {
        agent: null,
      }),
    ).toEqual({ egress_accesses_readable: false });
    expect(allowed.recorded).toEqual([]);
    expect(allowed.asked).toEqual([
      { action: "egress_access.read", kind: "agent", id: AGENT },
    ]);
    expect(refused.asked).toEqual([
      { action: "egress_access.read", kind: "workspace", id: WORKSPACE },
    ]);
  });
});
