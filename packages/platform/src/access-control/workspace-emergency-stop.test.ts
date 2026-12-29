import { describe, expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { type Caller, callerFor, createAuthorizationPolicy } from "./policy.ts";
import type {
  EmergencyStopWorkspaceResult,
  WorkspaceEmergencyStopStore,
} from "./ports/workspace-settings.ts";
import { createWorkspaceEmergencyStopService } from "./workspace-emergency-stop.ts";

const WORKSPACE = crypto.randomUUID();
const ELSEWHERE = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();
const STRANGER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole, workspaceId = WORKSPACE) =>
  callerFor(
    userPrincipal(id, workspaceId, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "owner");
const member = user(MEMBER, "member");
// The owner of another workspace.
const stranger = user(STRANGER, "owner", ELSEWHERE);
// A key the owner made, holding every scope an owner has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

function serviceWith(
  stopped: EmergencyStopWorkspaceResult = {
    outcome: "stopped",
    receiptId: crypto.randomUUID(),
    stopped: { sessions: 2, turns: 3, posts: 1 },
  },
) {
  const calls: string[] = [];
  const said = (
    act: string,
    input: Parameters<WorkspaceEmergencyStopStore["stop"]>[0],
  ) =>
    `${act}:${input.workspaceId === WORKSPACE}:${input.actorUserId === ADMIN}:${input.reason}`;
  const store: WorkspaceEmergencyStopStore = {
    async stop(input) {
      calls.push(said("stop", input));
      return stopped;
    },
    async reenable(input) {
      calls.push(said("reenable", input));
      return { outcome: "reenabled", receiptId: null };
    },
  };
  return {
    calls,
    service: createWorkspaceEmergencyStopService({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(subject.principal.kind === "api_key"
              ? { keyCreator: { userId: ADMIN, role: "owner" } }
              : {}),
          }),
        },
      }),
      store,
    }),
  };
}

const outcome = async (promise: Promise<unknown>) => {
  try {
    return JSON.stringify(await promise);
  } catch (error) {
    const failure = error as { code: string; details?: unknown };
    return `${failure.code} ${JSON.stringify(failure.details ?? null)}`;
  }
};

const both = (caller: Caller, workspaceId = WORKSPACE) => {
  const { service, calls } = serviceWith();
  return Promise.all([
    outcome(
      service.emergencyStopWorkspace(caller, workspaceId, { reason: "leak" }),
    ),
    outcome(
      service.reenableWorkspace(caller, workspaceId, { reason: "closed" }),
    ),
  ]).then((answers) => ({ answers, calls }));
};

describe("the workspace's emergency stop service", () => {
  test("a workspace owner stops it and turns it on, the store handed who acts and why", async () => {
    const { answers, calls } = await both(admin);
    expect(JSON.parse(answers[0] ?? "")).toMatchObject({
      workspace_id: WORKSPACE,
      stopped: { sessions: 2, turns: 3, posts: 1 },
    });
    expect(JSON.parse(answers[1] ?? "")).toEqual({
      workspace_id: WORKSPACE,
      receipt_id: null,
    });
    expect(calls).toEqual(["stop:true:true:leak", "reenable:true:true:closed"]);
  });

  test("a member is refused before the store", async () => {
    const { answers, calls } = await both(member);
    expect(answers).toEqual([
      'FORBIDDEN {"reason_code":"role"}',
      'FORBIDDEN {"reason_code":"role"}',
    ]);
    expect(calls).toEqual([]);
  });

  test("an owner of another workspace is refused before the store, as of a workspace that is not there", async () => {
    const { answers, calls } = await both(stranger);
    expect(answers).toEqual(["NOT_FOUND null", "NOT_FOUND null"]);
    expect(calls).toEqual([]);
  });

  test("an API key of an owner is refused before the store", async () => {
    const { answers, calls } = await both(adminKey);
    expect(answers).toEqual([
      'FORBIDDEN {"reason_code":"role"}',
      'FORBIDDEN {"reason_code":"role"}',
    ]);
    expect(calls).toEqual([]);
  });

  test("a workspace stopped already is a revision conflict; one the store does not find is not found", async () => {
    const cases: [EmergencyStopWorkspaceResult, string][] = [
      [{ outcome: "already_stopped" }, "REVISION_CONFLICT null"],
      [{ outcome: "not_found" }, "NOT_FOUND null"],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(result);
      expect(
        await outcome(
          service.emergencyStopWorkspace(admin, WORKSPACE, { reason: "leak" }),
        ),
      ).toBe(expected);
    }
  });
});
