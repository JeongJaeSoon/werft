import { describe, expect, test } from "bun:test";
import { GITHUB_CEILING_NONE } from "@werft-ai/contracts";
import { agentErrorJson } from "@werft-ai/contracts/agent-error";
import { turnNoApprover } from "../access-control/approvers.ts";
import { switchedOff } from "../action/tools/dispatch.ts";
import { switchOffError } from "../action/tools/tool-error.ts";
import type { GitHubMcpSessionState } from "../github/ports/github-mcp.ts";
import type {
  RegisterPendingInput,
  WorkerPendingStore,
} from "../sessions/ports/pending-requests.ts";
import type {
  ApprovalPlace,
  RequestPlace,
} from "../sessions/ports/session-share-store.ts";
import { UNATTENDED_REFUSAL } from "../sessions/unattended.ts";
import type {
  AnswerMembership,
  ChannelMemberCheckable,
} from "../surface/ports/channel-member-checkable.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway, WorkerGatewayError } from "./worker-gateway.ts";

const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const AGENT = crypto.randomUUID();
const principal = {
  kind: "session",
  sessionId: SESSION,
  attemptId: "att_1",
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
} as const;
const request = {
  session_id: SESSION,
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
  turn_id: "3",
  request_id: "toolu_1",
  input_hash: "a".repeat(64),
  request: { kind: "permission" as const, tool: "Bash", input: {} },
};

function gateway(
  noApprover: (() => Promise<{ place: ApprovalPlace } | null>) | undefined,
) {
  const registered: RegisterPendingInput[] = [];
  const asked: unknown[] = [];
  const instance = createWorkerGateway({
    work: {} as WorkerUnitOfWork,
    catalog: { connections: {}, repositories: {} },
    checkpoints: acceptAllCheckpoints,
    pending: {
      async registerAtomic(input: RegisterPendingInput) {
        registered.push(input);
        return input.noApprover
          ? { outcome: "no_approver" }
          : {
              outcome: "registered",
              expiresAt: new Date("2026-12-01T01:00:00Z"),
              expiresInMs: 3_600_000,
            };
      },
    } as unknown as WorkerPendingStore,
    ...(noApprover === undefined
      ? {}
      : {
          noApprover: async (turn) => {
            asked.push(turn);
            return noApprover();
          },
        }),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
      pendingTtlMs: 3_600_000,
    },
  });
  return { instance, registered, asked };
}

describe("a request no one may answer", () => {
  test("is refused at once as NO_APPROVER, not held for an answer, and the store is told where", async () => {
    const { instance, registered, asked } = gateway(async () => ({
      place: "scheduled",
    }));
    const refused = await instance
      .registerPending(principal, request)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(WorkerGatewayError);
    expect(refused).toMatchObject({ status: 409, code: "NO_APPROVER" });
    expect(asked).toEqual([
      {
        sessionId: SESSION,
        attemptId: "att_1",
        turnId: "3",
        kind: "permission",
      },
    ]);
    expect(registered.map((input) => input.noApprover)).toEqual([
      { place: "scheduled" },
    ]);
  });

  test("with someone to answer it, or no table to read, waits as before", async () => {
    for (const noApprover of [async () => null, undefined]) {
      const { instance, registered } = gateway(noApprover);
      const response = await instance.registerPending(principal, request);
      expect(response).toMatchObject({ expires_in_ms: 3_600_000 });
      expect(registered.map((input) => input.noApprover)).toEqual([undefined]);
    }
  });
});

describe("a request for a tool whose switch is off", () => {
  const TOOLS = {
    merge: "merge_pull_request",
    actions: "dispatch_workflow",
    review: "submit_review",
  } as const;
  /** The settings now, as the store reads them, behind the gateway. */
  function switched(on: { agent: boolean; workspace: boolean }) {
    const registered: RegisterPendingInput[] = [];
    const every = (value: boolean) => ({
      ...GITHUB_CEILING_NONE,
      merge: value,
      actions: value,
      review: value,
    });
    const state = {
      agentId: AGENT,
      source: "agent",
      github: {
        repositories: ["app"],
        features: every(on.agent),
        actions_allow: [],
      },
      ceiling: every(on.workspace),
    } as unknown as GitHubMcpSessionState;
    const instance = createWorkerGateway({
      work: {} as WorkerUnitOfWork,
      catalog: { connections: {}, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      pending: {
        async registerAtomic(input: RegisterPendingInput) {
          registered.push(input);
          return input.switchedOff
            ? { outcome: "switched_off" }
            : {
                outcome: "registered",
                expiresAt: new Date("2026-12-01T01:00:00Z"),
                expiresInMs: 3_600_000,
              };
        },
      } as unknown as WorkerPendingStore,
      switchedOff: (call) =>
        switchedOff({ sessionState: async () => state }, call, null),
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
        pendingTtlMs: 3_600_000,
      },
    });
    const ask = (tool: string) =>
      instance
        .registerPending(principal, {
          ...request,
          request: { kind: "permission", tool, input: {} },
        })
        .catch((error: unknown) => error);
    return { ask, registered };
  }

  test.each(["merge", "actions", "review"] as const)(
    "%s: is refused as its call would be, on whichever side it is off, and is put to nobody",
    async (feature) => {
      const tool = `mcp__github__${TOOLS[feature]}`;
      for (const [on, offIn] of [
        [{ agent: false, workspace: true }, "agent"],
        [{ agent: true, workspace: false }, "ceiling"],
        [{ agent: false, workspace: false }, "both"],
      ] as const) {
        const { ask, registered } = switched(on);
        const refused = await ask(tool);
        expect(refused).toBeInstanceOf(WorkerGatewayError);
        expect(refused).toMatchObject({
          status: 409,
          code: "GITHUB_REFUSED",
          message: agentErrorJson(
            switchOffError(feature, offIn, {
              consoleOrigin: null,
              agentId: AGENT,
            }),
          ),
        });
        expect(registered.map((input) => input.switchedOff)).toEqual([true]);
      }
      const { ask } = switched({ agent: true, workspace: true });
      expect(await ask(tool)).toMatchObject({ expires_in_ms: 3_600_000 });
    },
  );

  test("another tool waits for its answer, whatever is off", async () => {
    const { ask, registered } = switched({ agent: false, workspace: false });
    for (const tool of ["Bash", "mcp__github__close_other_pull_request"]) {
      expect(await ask(tool)).toMatchObject({ expires_in_ms: 3_600_000 });
    }
    expect(registered.map((input) => input.switchedOff)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("a private channel request, judged by the approver table", () => {
  const REQUESTER = "019a0000-0000-7000-8000-00000000e0c1";
  const ADMIN = "019a0000-0000-7000-8000-00000000e0c2";
  const place: RequestPlace = {
    workspaceId: "019a0000-0000-7000-8000-00000000e0d1",
    agentId: "019a0000-0000-7000-8000-00000000e0d2",
    place: "private_channel",
    requesterUserId: REQUESTER,
    channels: [
      {
        conversationId: "conv-1",
        agentId: "019a0000-0000-7000-8000-00000000e0d2",
        channelId: "C0PRIV",
      },
    ],
  };
  // The requester left the channel; one owner of the workspace remains.
  const viaTable = (answer: AnswerMembership, asked = place) => {
    const of = (userId: string): AnswerMembership =>
      userId === ADMIN ? answer : "not_member";
    const plain = (userId: string) => {
      const got = of(userId);
      return got === "unknowable" ? "unconfirmed" : got;
    };
    const channelMembers: ChannelMemberCheckable = {
      isMember: async (input) => of(input.userId) === "member",
      membership: async (input) => plain(input.userId),
      cachedMembership: async (input) => plain(input.userId),
      answerMembership: async (input) => of(input.userId),
    };
    return gateway(() =>
      turnNoApprover(
        {
          sessions: {
            turnPlace: async () => asked,
            approverCandidatePages: async function* () {
              yield [
                { userId: REQUESTER, role: "member", agentRelation: null },
                { userId: ADMIN, role: "owner", agentRelation: null },
              ];
            },
            guestsAlone: async () => false,
          },
          channelMembers,
          outsiders: {
            setting: { enabled: async () => false },
            linked: undefined,
          },
        },
        {
          sessionId: SESSION,
          attemptId: "att_1",
          turnId: "3",
          kind: "permission",
        },
      ),
    );
  };

  test("an owner with no Slack link is refused at once as NO_APPROVER", async () => {
    const { instance, registered } = viaTable("unknowable");
    const refused = await instance
      .registerPending(principal, request)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: "NO_APPROVER" });
    expect(registered.map((input) => input.noApprover)).toEqual([
      { place: "private_channel" },
    ]);
  });

  test("a routine's work is refused though an owner could answer, and told how to go on", async () => {
    const { instance, registered } = viaTable("member", {
      ...place,
      unattended: true,
    });
    const refused = await instance
      .registerPending(principal, request)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({
      status: 409,
      code: "NO_APPROVER",
      message: UNATTENDED_REFUSAL,
    });
    expect(registered.map((input) => input.noApprover)).toEqual([
      { place: "private_channel", unattended: true },
    ]);
  });

  test("an owner in the channel, or one Slack cannot tell about now, waits", async () => {
    for (const answer of ["member", "unconfirmed"] as const) {
      const { instance, registered } = viaTable(answer);
      const response = await instance.registerPending(principal, request);
      expect(response).toMatchObject({ expires_in_ms: 3_600_000 });
      expect(registered.map((input) => input.noApprover)).toEqual([undefined]);
    }
  });
});
