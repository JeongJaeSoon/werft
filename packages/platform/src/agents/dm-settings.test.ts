import { describe, expect, test } from "bun:test";
import {
  type AgentDmSettings,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { createDmSettingsService } from "./dm-settings.ts";
import type {
  DmSettingsStore,
  SetAgentDmEnabledResult,
} from "./ports/dm-settings-store.ts";

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const ADMIN = crypto.randomUUID();
const MEMBER = crypto.randomUUID();

const user = (id: string, role: WorkspaceRole): Caller =>
  callerFor(
    userPrincipal(id, WORKSPACE, role),
    { kind: "web" },
    crypto.randomUUID(),
  );
const admin = user(ADMIN, "admin");
const member = user(MEMBER, "member");
// A key an admin made, holding every scope an admin has.
const adminKey = callerFor(
  {
    kind: "api_key",
    id: crypto.randomUUID(),
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("admin")],
  },
  { kind: "api" },
  crypto.randomUUID(),
  { creatorId: ADMIN },
);

function serviceWith(
  result: SetAgentDmEnabledResult = { outcome: "saved", receiptId: null },
) {
  const calls: string[] = [];
  const store: DmSettingsStore = {
    async setDmEnabled(input) {
      calls.push(
        `${input.workspaceId === WORKSPACE}:${input.agentId === AGENT}:${input.enabled}:${input.principal.actor?.userId === ADMIN}`,
      );
      return result;
    },
  };
  return {
    calls,
    service: createDmSettingsService({
      // The admin's key reads as its creator, so the policy lets it manage.
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (subject) => ({
            status: "ok",
            principal: subject.principal,
            ...(subject.principal.kind === "api_key"
              ? { keyCreator: { userId: ADMIN, role: "admin" } }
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

/** A body reader that records whether the service got as far as the body. */
const body = (value: AgentDmSettings, read: AgentDmSettings[]) => async () => {
  read.push(value);
  return value;
};

describe("the one-to-one conversation setting service", () => {
  test("the agent's manager turns it off and is answered with what was saved", async () => {
    const { service, calls } = serviceWith();
    expect(
      await outcome(
        service.putAgentDmSettings(admin, AGENT, async () => ({
          dm_enabled: false,
        })),
      ),
    ).toBe('{"dm_enabled":false}');
    expect(calls).toEqual(["true:true:false:true"]);
  });

  test("a member who does not manage the agent, and an admin's key, are refused before the body is read", async () => {
    const { service, calls } = serviceWith();
    const read: AgentDmSettings[] = [];
    expect(
      await outcome(
        service.putAgentDmSettings(
          member,
          AGENT,
          body({ dm_enabled: false }, read),
        ),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(
      await outcome(
        service.putAgentDmSettings(
          adminKey,
          AGENT,
          body({ dm_enabled: false }, read),
        ),
      ),
    ).toBe('FORBIDDEN {"reason_code":"role"}');
    expect(read).toEqual([]);
    expect(calls).toEqual([]);
  });

  test("each store refusal maps to its error", async () => {
    const cases: [SetAgentDmEnabledResult, string][] = [
      [{ outcome: "not_found" }, "NOT_FOUND null"],
      [{ outcome: "actor_inactive" }, "FORBIDDEN null"],
      [{ outcome: "outranked" }, 'FORBIDDEN {"reason_code":"role"}'],
    ];
    for (const [result, expected] of cases) {
      const { service } = serviceWith(result);
      expect(
        await outcome(
          service.putAgentDmSettings(admin, AGENT, async () => ({
            dm_enabled: true,
          })),
        ),
      ).toBe(expected);
    }
  });
});
