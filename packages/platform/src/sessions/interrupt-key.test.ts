import { describe, expect, test } from "bun:test";
import {
  authorizationDecisionSchema,
  type ControlAcceptedResponse,
  type Principal,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import {
  type AgentAuthority,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  type IdentityReader,
} from "../access-control/policy.ts";
import { createInterruptService } from "./interrupt-service.ts";
import type { InterruptTurnInput } from "./ports/turn-interrupts.ts";

// A key cannot answer the question its turn waits on, so it ends that turn
// with an interrupt instead: the interrupt closes the open request.

const WORKSPACE = "019a0000-0000-7000-8000-0000000000b1";
const AGENT = "019a0000-0000-7000-8000-00000000a0b1";
const SESSION = "019a0000-0000-7000-8000-00000000e0b1";
const REQUEST = "toolu_waiting_1";
const KEY = "019a0000-0000-7000-8000-0000000000f2";
const CREATOR = "019a0000-0000-7000-8000-0000000000c6";

const keyPrincipal: Principal = {
  kind: "api_key",
  id: KEY,
  owner_id: WORKSPACE,
  workspace_id: WORKSPACE,
  scopes: [...SESSION_SCOPE_VALUES],
};

const keys: [string, Caller, IdentityReader][] = [
  [
    "a personal key",
    callerFor(keyPrincipal, { kind: "api" }, "r", { creatorId: CREATOR }),
    {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        keyCreator: { userId: CREATOR, role: "member" },
      }),
    },
  ],
  [
    "an agent's key",
    callerFor(keyPrincipal, { kind: "api" }, "r", {
      creatorId: null,
      agentId: AGENT,
    }),
    {
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        keyAgentId: AGENT,
      }),
    },
  ],
];

function policy(identity: IdentityReader) {
  const agents: AgentAuthority = {
    async agentOf() {
      return AGENT;
    },
    async isAdmin() {
      return false;
    },
    async usageOf() {
      return { allowed: true, basis: "public", teamId: null };
    },
  };
  return createAuthorizationPolicy({
    identity,
    agents,
    sessions: {
      async visibleTo() {
        return true;
      },
      // The key started the session and asked for the turn that waits.
      async originOf() {
        return { creatorUserId: null, creatorApiKeyId: KEY };
      },
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      async requestPlace(_ownerId, sessionId, requestId) {
        return sessionId === SESSION && requestId === REQUEST
          ? {
              workspaceId: WORKSPACE,
              agentId: AGENT,
              place: "api",
              requesterUserId: null,
              channels: [],
            }
          : null;
      },
    },
  });
}

const ACCEPTED = {
  receipt_id: "019a0000-0000-7000-8000-0000000000d1",
  receipt_status: "accepted",
} as ControlAcceptedResponse;

describe("a workspace key and the turn that waits on a request", () => {
  for (const [name, caller, identity] of keys) {
    test(`${name} with sessions:control interrupts it, though it cannot answer the request`, async () => {
      const authorization = policy(identity);
      const answered = await authorization.authorize({
        subject: caller.subject,
        action: "session.approve",
        resource: {
          kind: "session",
          id: SESSION,
          owner_scope: WORKSPACE,
          pending_request_id: REQUEST,
        },
        request_id: caller.requestId,
      });
      expect(authorizationDecisionSchema.parse(answered).reason_code).toBe(
        "self_approval",
      );

      const reached: InterruptTurnInput[] = [];
      const interrupts = createInterruptService({
        authorization,
        store: {
          async interruptAtomic(input) {
            reached.push(input);
            return { outcome: "accepted", response: ACCEPTED };
          },
        },
      });
      expect(
        await interrupts.interrupt(caller, SESSION, {
          idempotencyKey: "interrupt-1",
          body: { target_turn_id: "1" },
        }),
      ).toEqual(ACCEPTED);
      expect(reached).toEqual([
        expect.objectContaining({ sessionId: SESSION, targetTurnId: "1" }),
      ]);
    });
  }
});
