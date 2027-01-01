import { expect, test } from "bun:test";
import type { ReceiptRead } from "@werft-ai/contracts";
import {
  agentRefsOf,
  maskAgentRefs,
  onAnothersKey,
  targetsHidden,
} from "./receipt-agent-refs.ts";

const AGENT = "019a0000-0000-7000-8000-00000000a0a1";
const RELEASE = "019a0000-0000-7000-8000-00000000b0b1";
const SESSION = "019a0000-0000-7000-8000-00000000e0a1";
const hidden = {
  agentIds: new Set([AGENT]),
  releaseIds: new Set([RELEASE]),
};

const receipt = (over: Partial<ReceiptRead>): ReceiptRead => ({
  id: "4d6d1a3e-1f1c-4c3a-9f3e-2b1c1d1e1f10",
  operation: "operation_from_a_newer_replica",
  target_ref: { session_id: SESSION, turn_id: null, request_id: null },
  status: "succeeded",
  result: { agent_id: AGENT, agent_release_id: RELEASE, note: "kept" },
  error: null,
  created_at: "2026-10-28T00:00:00Z",
  updated_at: "2026-10-28T00:00:00Z",
  ...over,
});

// A newer replica's operation has no table row; it is read as one that may
// carry any id, so a private agent's ids do not leak through it.
test("an operation this build does not know masks the ids its result names", () => {
  const unknown = receipt({});
  expect(agentRefsOf(unknown)).toEqual({
    agentIds: [AGENT],
    releaseIds: [RELEASE],
  });
  expect(maskAgentRefs(unknown, hidden).result).toEqual({
    agent_id: null,
    agent_release_id: null,
    note: "kept",
  });
});

test("an unknown operation is masked under every field the table names", () => {
  const unknown = receipt({
    result: {
      usage_agent_ids: [AGENT, "kept"],
      before: { agents: [AGENT] },
      previous_release_id: RELEASE,
    },
  });
  expect(maskAgentRefs(unknown, hidden).result).toEqual({
    usage_agent_ids: ["kept"],
    before: { agents: [] },
    previous_release_id: null,
  });
});

test("a save's and an activation's settings ids are masked under the names of now and of before", () => {
  for (const [operation, fields] of [
    ["save_agent_settings", ["settings_id"]],
    ["create_agent_release", ["release_id"]],
    ["activate_agent", ["settings_id", "previous_settings_id"]],
    ["activate_agent", ["release_id", "previous_release_id"]],
  ] as const) {
    const named = (value: string | null) =>
      Object.fromEntries(fields.map((field) => [field, value]));
    const written = receipt({ operation, result: named(RELEASE) });
    expect(agentRefsOf(written).releaseIds).toEqual(fields.map(() => RELEASE));
    expect(maskAgentRefs(written, hidden).result).toEqual(named(null));
  }
});

test("each operation's release id is found and masked under the field its receipt writes", () => {
  for (const [operation, named] of [
    ["create_session", (id: string | null) => ({ release_id: id })],
    ["append_message", (id: string | null) => ({ release_id: id })],
    ["reject_session_env", (id: string | null) => ({ release_id: id })],
    ["attach_repository", (id: string | null) => ({ agent_release_id: id })],
    [
      "resolve_push",
      (id: string | null) => ({ approved_by: { agent_release_id: id } }),
    ],
    ["call_mcp", (id: string | null) => ({ release_id: id })],
    ["fetch_github_package", (id: string | null) => ({ release_id: id })],
    ["fetch_package", (id: string | null) => ({ release_id: id })],
  ] as const) {
    const written = receipt({ operation, result: named(RELEASE) });
    expect([operation, agentRefsOf(written).releaseIds]).toEqual([
      operation,
      [RELEASE],
    ]);
    expect([operation, maskAgentRefs(written, hidden).result]).toEqual([
      operation,
      named(null),
    ]);
  }
});

test("a skill switch that moved the skill masks the agents it took it from", () => {
  const moved = receipt({
    operation: "set_skill_repository_switch",
    result: {
      action: "on",
      detached: { required: [AGENT, "kept"], optional: [AGENT] },
    },
  });
  expect(agentRefsOf(moved).agentIds).toEqual([AGENT, "kept", AGENT]);
  expect(maskAgentRefs(moved, hidden).result).toEqual({
    action: "on",
    detached: { required: ["kept"], optional: [] },
  });
});

test("a person's key is another's to all but its owner, and to all when no owner is named", () => {
  const [owner, other] = ["user-owner", "user-other"];
  const onKey = (over: Partial<ReceiptRead>) =>
    receipt({
      operation: "revoke_api_key",
      target_ref: {
        resource: { kind: "api_key", id: "key-1" },
        workspace_id: null,
      },
      ...over,
    });
  const by = (id: string) => ({
    principal: { kind: "user" as const, id },
    actor_user_id: id,
    agent_id: null,
  });
  const own = onKey({ actor: by(owner), result: { agent_id: null } });
  const byAdmin = onKey({
    actor: by(other),
    result: { agent_id: null, owner_user_id: owner },
  });
  const nobodys = onKey({ result: null });
  const agents = onKey({ actor: by(other), result: { agent_id: AGENT } });
  const told = [own, byAdmin, nobodys, agents].map((one) =>
    [owner, other, null].map((reader) => !onAnothersKey(one, reader)),
  );
  expect(told).toEqual([
    [true, false, false],
    [true, false, false],
    [false, false, false],
    [true, true, true],
  ]);
});

test("a result that is not an object comes back as it is", () => {
  for (const result of [["kept"], "ok", 42, true, null]) {
    expect(maskAgentRefs(receipt({ result }), hidden).result).toEqual(result);
  }
});

test("an unknown operation aimed at a hidden agent or release is not there", () => {
  for (const [kind, id] of [
    ["agent", AGENT],
    ["agent_release", RELEASE],
  ] as const) {
    const aimed = receipt({
      target_ref: { resource: { kind, id }, workspace_id: null },
    });
    expect(targetsHidden(aimed, hidden)).toBe(true);
  }
});

test("a receipt on a hidden agent's MCP connection is not there; one on the workspace's is", () => {
  const workspace = crypto.randomUUID();
  for (const operation of [
    "set_workspace_mcp_credential",
    "connect_workspace_mcp_server",
    "disconnect_workspace_mcp_server",
  ]) {
    const onAgent = receipt({
      operation,
      target_ref: {
        resource: { kind: "agent", id: AGENT },
        workspace_id: workspace,
      },
      result: { server_id: SESSION, subject: `agent:${AGENT}` },
    });
    expect(agentRefsOf(onAgent).agentIds).toEqual([AGENT]);
    expect(targetsHidden(onAgent, hidden)).toBe(true);
    const onWorkspace = receipt({
      operation,
      target_ref: {
        resource: { kind: "workspace", id: workspace },
        workspace_id: workspace,
      },
      result: { server_id: SESSION, subject: "workspace" },
    });
    expect(agentRefsOf(onWorkspace).agentIds).toEqual([]);
    expect(targetsHidden(onWorkspace, hidden)).toBe(false);
  }
});

test("a comment on GitHub that called a hidden agent is not there, and on a session does not name it", () => {
  const operation = "github_mention" as const;
  const on = (kind: "agent" | "workspace", id: string) =>
    receipt({
      operation,
      target_ref: { resource: { kind, id }, workspace_id: SESSION },
    });
  expect(targetsHidden(on("agent", AGENT), hidden)).toBe(true);
  expect(targetsHidden(on("workspace", SESSION), hidden)).toBe(false);
  const result = { agent_id: AGENT, number: 7 };
  expect(maskAgentRefs(receipt({ operation, result }), hidden).result).toEqual({
    agent_id: null,
    number: 7,
  });
});

test("a known operation that carries no ids is left as it is", () => {
  const known = receipt({ operation: "pause" });
  expect(agentRefsOf(known)).toEqual({ agentIds: [], releaseIds: [] });
  expect(maskAgentRefs(known, hidden)).toEqual(known);
});
