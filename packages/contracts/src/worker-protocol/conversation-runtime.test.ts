import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_DECISION_TOOL_NAMES,
  conversationDecisionTools,
  conversationRuntimeTurnSchema,
} from "./conversation-runtime.ts";

describe("conversation decision tools by requester (G2)", () => {
  test("a person and the operator's test turn get all four; an agent, and a kind not known, reply and no_reply alone", () => {
    const all = ["reply", "route_to_task", "spawn_task", "no_reply"] as const;
    for (const kind of ["user", "slack_user", "operator"]) {
      expect([...conversationDecisionTools(kind)]).toEqual([...all]);
    }
    for (const kind of [
      "slack_bot",
      "agent",
      "api_key",
      "robot",
      "",
      "toString",
      "__proto__",
    ]) {
      expect([...conversationDecisionTools(kind)]).toEqual([
        "reply",
        "no_reply",
      ]);
    }
    // A DM's turn may open a task, as a channel's: the same tools.
    expect([...conversationDecisionTools("user", "dm")]).toEqual([...all]);
    expect([...conversationDecisionTools("operator", "dm")]).toEqual([...all]);
    expect([...conversationDecisionTools("slack_bot", "dm")]).toEqual([
      "reply",
      "no_reply",
    ]);
    expect(CONVERSATION_DECISION_TOOL_NAMES).toEqual(
      all.map((tool) => `mcp__conversation__${tool}`),
    );
  });
});

describe("the memory folder a conversation turn carries", () => {
  const turn = {
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
    lease_expires_at: "2026-11-24T00:02:30.000Z",
    scope: {
      workspace_id: crypto.randomUUID(),
      agent_id: crypto.randomUUID(),
      conversation_id: crypto.randomUUID(),
      topic_id: crypto.randomUUID(),
    },
    model: "claude-haiku-5",
    provider: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.com",
      auth: {
        kind: "egress_token",
        token: ["wec", "one-call-token"].join("_"),
      },
    },
    call: { max_tokens: 2_048 },
    input: { id: crypto.randomUUID(), text: "hello" },
    fresh_input: { id: crypto.randomUUID(), text: "assembled: hello" },
  };
  const file = { path: "notes/a.md", body: "a\n" };

  test("a turn without it parses, and one with it keeps path and body alone", () => {
    expect(conversationRuntimeTurnSchema.parse(turn)).not.toHaveProperty(
      "memory",
    );
    expect(
      conversationRuntimeTurnSchema.parse({
        ...turn,
        memory: { files: [file] },
      }).memory,
    ).toEqual({ files: [file] });
    // An empty folder is still a folder: memory is on and nothing is kept yet.
    expect(
      conversationRuntimeTurnSchema.parse({ ...turn, memory: { files: [] } })
        .memory,
    ).toEqual({ files: [] });
  });

  test("a path that would leave the folder, or a key the turn does not know, is refused", () => {
    for (const memory of [
      { files: [{ ...file, path: "../a.md" }] },
      { files: [{ ...file, path: "/etc/a.md" }] },
      { files: [{ ...file, revision: 1 }] },
      { files: [file], access: "read_write" },
    ]) {
      expect(() =>
        conversationRuntimeTurnSchema.parse({ ...turn, memory }),
      ).toThrow();
    }
  });
});
