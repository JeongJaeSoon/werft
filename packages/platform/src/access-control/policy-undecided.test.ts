import { describe, expect, test } from "bun:test";
import type { AuthorizationRequest, Principal } from "@werft-ai/contracts";
import { scopesForRole } from "@werft-ai/contracts";
import type { ChannelMemberCheckable } from "../surface/ports/channel-member-checkable.ts";
import {
  callerFor,
  createAuthorizationPolicy,
  type IdentityReading,
} from "./policy.ts";
import { AuthorizationUndecidedError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000c1";
const SESSION = "019a0000-0000-7000-8000-0000000000e1";
const AGENT = "019a0000-0000-7000-8000-0000000000f1";

const person: Principal = {
  kind: "user",
  id: USER,
  workspace_id: WORKSPACE,
  role: "member",
  scopes: [...scopesForRole("member")],
};
const web = callerFor(person, { kind: "web" }, "req-undecided");
const asksToRead: AuthorizationRequest = {
  subject: web.subject,
  action: "session.read",
  resource: { kind: "session", id: SESSION, owner_scope: WORKSPACE },
  request_id: web.requestId,
};

// What pg raises when the server is shut down under a query.
const down = Object.assign(new Error("terminating connection"), {
  code: "57P01",
});
const isDown = (error: unknown) => error === down;

const allowedUse = async () =>
  ({ allowed: true, basis: "public", teamId: null }) as const;

describe("a private channel's member check met by a store that cannot be read", () => {
  test("leaves the read undecided and never reaches the share check with the channel shown", async () => {
    const shown: unknown[] = [];
    const channelMembers = {
      isMember: async () => {
        throw down;
      },
    } as unknown as ChannelMemberCheckable;
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (subject): Promise<IdentityReading> => ({
          status: "ok",
          principal: subject.principal,
        }),
      },
      agents: {
        agentOf: async () => AGENT,
        relationTo: async () => null,
        usageOf: allowedUse,
      },
      channelMembers,
      sessions: {
        privateChannels: async () => [
          { conversationId: "C-1", agentId: AGENT, channelId: "C0PRIVATE" },
        ],
        visibleTo: async (_scope, _id, viewer) => {
          shown.push(viewer.privateChannels);
          return true;
        },
        originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
      },
      storageUnavailable: isDown,
    });
    const outcome = await policy.authorize(asksToRead).catch((e) => e);
    expect(outcome).toBeInstanceOf(AuthorizationUndecidedError);
    expect((outcome as AuthorizationUndecidedError).cause).toBe(down);
    expect(shown).toEqual([]);
  });
});

describe("a decision retried after its store could not be read", () => {
  test("reads who the person is again on every attempt, so a membership removed in between refuses the retry", async () => {
    let reads = 0;
    let member = true;
    let storeUp = false;
    const policy = createAuthorizationPolicy({
      identity: {
        reread: async (subject): Promise<IdentityReading> => {
          reads += 1;
          return member
            ? { status: "ok", principal: subject.principal }
            : { status: "disabled" };
        },
      },
      agents: {
        agentOf: async () => AGENT,
        relationTo: async () => null,
        usageOf: allowedUse,
      },
      sessions: {
        visibleTo: async () => {
          if (!storeUp) throw down;
          return true;
        },
        originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
        cleanedUp: async () => null,
        hiddenByAdmin: async () => false,
      },
      storageUnavailable: isDown,
    });

    const first = await policy.authorize(asksToRead).catch((e) => e);
    expect(first).toBeInstanceOf(AuthorizationUndecidedError);
    expect(reads).toBe(1);

    storeUp = true;
    member = false;
    expect(await policy.authorize(asksToRead)).toMatchObject({
      outcome: "deny",
      reason_code: "disabled",
    });
    expect(reads).toBe(2);
  });
});
