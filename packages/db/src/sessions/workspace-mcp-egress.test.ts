import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  LEGACY_WORKER_MCP_SERVERS,
  SESSION_WORKSPACE_MCP_SERVERS_MAX,
} from "@werft-ai/contracts";
import { requesterSlackKindOf } from "./attempt-requesters.ts";
import {
  sameWorkspaceMcpServers,
  sessionWorkspaceMcpLeftOutOf,
  workspaceMcpUncarried,
} from "./workspace-mcp-egress.ts";

const slackLink = {
  method: "slack_link",
  installation_id: randomUUID(),
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
};
const push = {
  method: "push_decision",
  push_request_id: randomUUID(),
  decision: "approve",
};
const root = (requesterAuth: unknown) => ({
  requester_kind: "user",
  requester_id: randomUUID(),
  requester_auth: requesterAuth,
  via: [],
});

describe("who a turn's Slack requester is, for the workspace MCP egress", () => {
  test("a push decision follows the requester of the turn it follows", () => {
    expect(
      requesterSlackKindOf({
        ...push,
        root: root({ ...slackLink, slack_user_kind: "guest" }),
      }),
    ).toBe("guest");
    expect(
      requesterSlackKindOf({
        ...push,
        root: root({ method: "web_session", web_session_id: randomUUID() }),
      }),
    ).toBeNull();
  });

  test("a turn a wait a guest armed woke is a guest's: the woken turn reaches no more than the guest's own would", () => {
    const wait = (requesterAuth: unknown) => ({
      method: "wait",
      wait_id: randomUUID(),
      root: root(requesterAuth),
    });
    expect(
      requesterSlackKindOf(wait({ ...slackLink, slack_user_kind: "guest" })),
    ).toBe("guest");
    expect(
      requesterSlackKindOf(wait({ ...slackLink, slack_user_kind: "member" })),
    ).toBe("member");
    expect(requesterSlackKindOf(wait(null))).toBe("unknown");
  });

  test("a push decision with no turn to follow, or one that kept no requester, is unknown", () => {
    expect(requesterSlackKindOf(push)).toBe("unknown");
    expect(requesterSlackKindOf({ ...push, root: root(null) })).toBe("unknown");
  });
});

const servers = (count: number) => Array.from({ length: count }, (_, i) => i);
const leftOut = [
  {
    id: "6f9a2d4e-1b3c-4d5e-8f70-00000000beef",
    name: "wiki",
    tools: 3,
    reason: "session_full" as const,
  },
];
const plain = { workspaceMcpStart: { servers: [] } };
const withLeftOut = { workspaceMcpStart: { servers: [], left_out: leftOut } };
const wide = { workspaceMcp: true, workspaceMcpWide: true } as const;
const ordered = { ...wide, workspaceMcpOrdered: true } as const;

describe("workspaceMcpUncarried", () => {
  test("a worker before workspace_mcp_ordered takes as many servers as it parses, and is told to wait at one more", () => {
    expect(
      workspaceMcpUncarried(
        wide,
        plain,
        servers(SESSION_WORKSPACE_MCP_SERVERS_MAX),
      ),
    ).toBeNull();
    expect(
      workspaceMcpUncarried(
        wide,
        plain,
        servers(SESSION_WORKSPACE_MCP_SERVERS_MAX + 1),
      ),
    ).toEqual({ outcome: "workspace_mcp_ordered_unsupported" });
  });

  test("a worker before workspace_mcp_ordered is told to wait for a session that left a server out, however few it carries", () => {
    expect(workspaceMcpUncarried(wide, withLeftOut, servers(1))).toEqual({
      outcome: "workspace_mcp_ordered_unsupported",
    });
    expect(
      workspaceMcpUncarried({ workspaceMcp: true }, withLeftOut, servers(1)),
    ).toEqual({ outcome: "workspace_mcp_ordered_unsupported" });
  });

  test("a worker that announced workspace_mcp_ordered takes either", () => {
    expect(
      workspaceMcpUncarried(ordered, withLeftOut, servers(300)),
    ).toBeNull();
  });

  test("the older waits come first, as before", () => {
    expect(workspaceMcpUncarried({}, withLeftOut, servers(1))).toEqual({
      outcome: "workspace_mcp_unsupported",
    });
    expect(
      workspaceMcpUncarried(
        { workspaceMcp: true },
        plain,
        servers(LEGACY_WORKER_MCP_SERVERS + 1),
      ),
    ).toEqual({ outcome: "workspace_mcp_wide_unsupported" });
    expect(workspaceMcpUncarried({}, plain, [])).toBeNull();
  });

  test("a worker before workspace_mcp_wide takes 8 servers and waits at 9; one that announced it takes 9", () => {
    const older = { workspaceMcp: true } as const;
    expect(LEGACY_WORKER_MCP_SERVERS).toBe(8);
    expect(workspaceMcpUncarried(older, plain, servers(8))).toBeNull();
    expect(workspaceMcpUncarried(older, plain, servers(9))).toEqual({
      outcome: "workspace_mcp_wide_unsupported",
    });
    expect(workspaceMcpUncarried(wide, plain, servers(8))).toBeNull();
    expect(workspaceMcpUncarried(wide, plain, servers(9))).toBeNull();
  });
});

describe("sameWorkspaceMcpServers, which a turn boundary moves a session on", () => {
  const wiki = {
    id: randomUUID(),
    name: "wiki",
    url: "https://wiki.example.invalid/mcp",
    tools: ["mcp__wiki__read", "mcp__wiki__search"],
  };
  const start = (server: Partial<typeof wiki>) => ({
    servers: [{ ...wiki, ...server }],
  });

  test("the same servers and tools are the same whatever each left out", () => {
    expect(
      sameWorkspaceMcpServers(start({}), {
        ...start({}),
        left_out: leftOut,
      }),
    ).toBe(true);
  });

  test("another server to sign in to again is another snapshot, another connection to it the same", () => {
    const signedOut = (id: string, generation: number) => ({
      ...start({}),
      sign_in_again: [{ id, name: "mail", generation }],
    });
    const id = randomUUID();
    expect(sameWorkspaceMcpServers(start({}), signedOut(id, 1))).toBe(false);
    expect(sameWorkspaceMcpServers(signedOut(id, 1), signedOut(id, 2))).toBe(
      true,
    );
  });

  test("a tool more or less, another URL or another server is another snapshot", () => {
    expect(
      sameWorkspaceMcpServers(start({}), start({ tools: ["mcp__wiki__read"] })),
    ).toBe(false);
    expect(
      sameWorkspaceMcpServers(
        start({}),
        start({ url: "https://moved.example.invalid/mcp" }),
      ),
    ).toBe(false);
    expect(
      sameWorkspaceMcpServers(start({}), start({ id: randomUUID() })),
    ).toBe(false);
    expect(sameWorkspaceMcpServers(null, start({}))).toBe(false);
  });

  test("none, no servers and a snapshot this image cannot read all name none", () => {
    expect(sameWorkspaceMcpServers(null, { servers: [] })).toBe(true);
    expect(sameWorkspaceMcpServers({ servers: "later" }, null)).toBe(true);
  });
});

describe("sessionWorkspaceMcpLeftOutOf", () => {
  test("the snapshot's list, or nothing for one without it or one a later release wrote", () => {
    expect(sessionWorkspaceMcpLeftOutOf(withLeftOut)).toEqual(leftOut);
    expect(sessionWorkspaceMcpLeftOutOf(plain)).toBeUndefined();
    expect(
      sessionWorkspaceMcpLeftOutOf({
        workspaceMcpStart: { servers: [], left_out: [] },
      }),
    ).toBeUndefined();
    expect(
      sessionWorkspaceMcpLeftOutOf({
        workspaceMcpStart: {
          servers: [],
          left_out: [{ ...leftOut[0], reason: "later" }],
        },
      }),
    ).toBeUndefined();
    expect(
      sessionWorkspaceMcpLeftOutOf({ workspaceMcpStart: null }),
    ).toBeUndefined();
  });
});
