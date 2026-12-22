import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { AuthorizationAction } from "@werft-ai/contracts";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import { callerFor } from "../access-control/policy.ts";
import { createAgentProactiveService } from "./agent-proactive-service.ts";
import type { AgentProactiveStore } from "./ports/agent-proactive-store.ts";

const workspaceId = randomUUID();
const agentId = randomUUID();

/** A policy that allows exactly these actions. */
const allowing = (...actions: AuthorizationAction[]) =>
  ({
    authorize: async (request: { action: AuthorizationAction }) => ({
      outcome: actions.includes(request.action) ? "allow" : "deny",
      reason_code: "role",
      effective_scopes: [],
    }),
  }) as unknown as AuthorizationPolicy;

function storeOf(
  calls: string[],
  refusal:
    | "runtime_missing"
    | "not_found"
    | "actor_inactive"
    | "outranked" = "runtime_missing",
): AgentProactiveStore {
  return {
    read: async () => {
      calls.push("read");
      if (refusal === "not_found") return null;
      return {
        state: { state: "on" },
        switchesMentionPath: false,
        runtimeReported: true,
      };
    },
    set: async () => {
      calls.push("set");
      return { outcome: refusal };
    },
  };
}

const person = (surface: "web" | "api") =>
  callerFor(
    {
      kind: "user",
      id: randomUUID(),
      workspace_id: workspaceId,
      role: "admin",
      scopes: [],
    },
    { kind: surface },
    randomUUID(),
  );

const refusalOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: { code: string; details?: { reason_code?: string } }) => ({
      code: error.code,
      reason: error.details?.reason_code,
    }),
  );

describe("the agent proactive service", () => {
  test("an agent the store no longer has is not found", async () => {
    const service = createAgentProactiveService({
      authorization: allowing("agent.settings_read"),
      store: storeOf([], "not_found"),
    });
    expect(await refusalOf(service.read(person("web"), agentId))).toEqual({
      code: "NOT_FOUND",
      reason: undefined,
    });
  });

  test("a reader who may not manage is told so", async () => {
    const service = createAgentProactiveService({
      authorization: allowing("agent.settings_read"),
      store: storeOf([]),
    });
    expect(await service.read(person("web"), agentId)).toMatchObject({
      can_manage: false,
    });
  });

  test("a person on the API surface is turned away before the store is asked", async () => {
    const calls: string[] = [];
    const service = createAgentProactiveService({
      authorization: allowing("agent.settings_read", "binding.manage"),
      store: storeOf(calls),
    });
    const caller = person("api");
    const refused = { code: "FORBIDDEN", reason: "web_session_required" };
    expect(await refusalOf(service.read(caller, agentId))).toEqual(refused);
    expect(await refusalOf(service.set(caller, agentId, false))).toEqual(
      refused,
    );
    expect(calls).toEqual([]);
  });

  test("a change needs the right to manage, not only to read", async () => {
    const calls: string[] = [];
    const service = createAgentProactiveService({
      authorization: allowing("agent.settings_read"),
      store: storeOf(calls),
    });
    expect(await refusalOf(service.set(person("web"), agentId, true))).toEqual({
      code: "FORBIDDEN",
      reason: "role",
    });
    expect(calls).toEqual([]);
  });

  test("a turn on no runtime would answer is a 409 that names why", async () => {
    const service = createAgentProactiveService({
      authorization: allowing("binding.manage"),
      store: storeOf([]),
    });
    expect(await refusalOf(service.set(person("web"), agentId, true))).toEqual({
      code: "REVISION_CONFLICT",
      reason: "conversation_runtime_missing",
    });
  });

  test.each([
    ["not_found", "NOT_FOUND", undefined],
    ["actor_inactive", "FORBIDDEN", undefined],
    ["outranked", "FORBIDDEN", "role"],
  ] as const)(
    "a change the store refuses as %s answers %s",
    async (outcome, code, reason) => {
      const service = createAgentProactiveService({
        authorization: allowing("binding.manage"),
        store: storeOf([], outcome),
      });
      expect(
        await refusalOf(service.set(person("web"), agentId, true)),
      ).toEqual({
        code,
        reason,
      });
    },
  );
});
