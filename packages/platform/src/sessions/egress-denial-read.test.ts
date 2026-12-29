import { describe, expect, test } from "bun:test";
import type {
  AuthorizationDecision,
  AuthorizationRequest,
} from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/service-errors.ts";
import { createEgressDenialReadService } from "./egress-denial-read.ts";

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

const SUMMARY = {
  agent_id: AGENT,
  host: "api.example.com",
  port: 443,
  first_denied_on: "2026-12-08",
  last_denied_on: "2026-12-08",
  denied_turns: 2,
};

function service(options: {
  agentId: string | null;
  refuse?: { action: string; reason: string };
  /** The agent the store does not know as one of the workspace's. */
  unknownAgent?: true;
}) {
  const asked: { action: string; kind: string; id: string | null }[] = [];
  // The allowed decisions the policy keeps in the audit log: those asked
  // without a record option.
  const recorded: string[] = [];
  const listed: { cursor?: string; limit: number }[] = [];
  const summarized: unknown[] = [];
  const read = createEgressDenialReadService({
    authorization: {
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
    },
    store: {
      sessionAgent: async () => options.agentId,
      listOfSession: async (input) => {
        listed.push({
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          limit: input.limit,
        });
        return {
          items: [
            {
              turn_id: "1",
              host: "api.example.com",
              port: 443,
              created_at: "2026-12-08T00:00:00.000Z",
            },
          ],
          nextCursor: "next",
        };
      },
      summaries: async (input) => {
        summarized.push(input);
        return input.agentId !== undefined && options.unknownAgent
          ? null
          : { items: [SUMMARY], nextCursor: null };
      },
    },
  });
  return { read, asked, recorded, listed, summarized };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SessionServiceError)) throw error;
  return error.code;
}

describe("a session's refused destinations", () => {
  test("reads the session, then the agent's egress_denial.read, then the page", async () => {
    const { read, asked, listed } = service({ agentId: AGENT });
    expect(
      await read.listSessionEgressDenials(testCaller(WORKSPACE), SESSION, {
        cursor: "abc",
        limit: 20,
      }),
    ).toEqual({
      items: [
        {
          turn_id: "1",
          host: "api.example.com",
          port: 443,
          created_at: "2026-12-08T00:00:00.000Z",
        },
      ],
      next_cursor: "next",
    });
    expect(asked).toEqual([
      { action: "session.read", kind: "session", id: SESSION },
      { action: "egress_denial.read", kind: "agent", id: AGENT },
    ]);
    expect(listed).toEqual([{ cursor: "abc", limit: 20 }]);
  });

  test("each read leaves one egress_denial.read decision in the audit log", async () => {
    const { read, recorded } = service({ agentId: AGENT });
    for (let i = 0; i < 3; i++) {
      await read.listSessionEgressDenials(testCaller(WORKSPACE), SESSION, {
        limit: 50,
      });
    }
    expect(
      recorded.filter((action) => action === "egress_denial.read"),
    ).toEqual([
      "egress_denial.read",
      "egress_denial.read",
      "egress_denial.read",
    ]);
  });

  test("a session without an agent asks on the workspace", async () => {
    const { read, asked } = service({ agentId: null });
    await read.listSessionEgressDenials(testCaller(WORKSPACE), SESSION, {
      limit: 50,
    });
    expect(asked[1]).toEqual({
      action: "egress_denial.read",
      kind: "workspace",
      id: WORKSPACE,
    });
  });

  test("whoever may read the session but not the agent's records is refused 403, and nothing is listed", async () => {
    const { read, listed } = service({
      agentId: AGENT,
      refuse: { action: "egress_denial.read", reason: "role" },
    });
    expect(
      await failure(
        read.listSessionEgressDenials(testCaller(WORKSPACE), SESSION, {
          limit: 50,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(listed).toEqual([]);
  });

  test("a session the caller may not read is 404 before the agent is asked", async () => {
    const { read, asked, listed } = service({
      agentId: AGENT,
      refuse: { action: "session.read", reason: "not_found" },
    });
    expect(
      await failure(
        read.listSessionEgressDenials(testCaller(WORKSPACE), SESSION, {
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

describe("refused destinations folded by agent", () => {
  test("the workspace's lines ask egress_denial.read on the workspace and read every agent's", async () => {
    const { read, asked, summarized } = service({ agentId: null });
    expect(
      await read.listWorkspaceEgressDenials(testCaller(WORKSPACE), {
        cursor: "abc",
        limit: 20,
      }),
    ).toEqual({ items: [SUMMARY], next_cursor: null });
    expect(asked).toEqual([
      { action: "egress_denial.read", kind: "workspace", id: WORKSPACE },
    ]);
    expect(summarized).toEqual([
      { workspaceId: WORKSPACE, viewer: VIEWER, cursor: "abc", limit: 20 },
    ]);
  });

  test("one agent's lines ask egress_denial.read on that agent and read that agent's alone", async () => {
    const { read, asked, recorded, summarized } = service({ agentId: null });
    await read.listAgentEgressDenials(
      testCaller(WORKSPACE),
      AGENT.toUpperCase(),
      { limit: 50 },
    );
    // The second only asks whether they read every agent's, and leaves no record.
    expect(asked).toEqual([
      { action: "egress_denial.read", kind: "agent", id: AGENT },
      { action: "egress_denial.read", kind: "workspace", id: WORKSPACE },
    ]);
    expect(recorded).toEqual(["egress_denial.read"]);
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
    const { read, summarized } = service({
      agentId: null,
      refuse: { action: "egress_denial.read", reason: "role" },
    });
    expect(
      await failure(
        read.listWorkspaceEgressDenials(testCaller(WORKSPACE), { limit: 50 }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await failure(
        read.listAgentEgressDenials(testCaller(WORKSPACE), AGENT, {
          limit: 50,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(summarized).toEqual([]);
  });

  test("an agent the workspace does not have is 404", async () => {
    const { read } = service({ agentId: null, unknownAgent: true });
    expect(
      await failure(
        read.listAgentEgressDenials(testCaller(WORKSPACE), AGENT, {
          limit: 50,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});
