import { describe, expect, test } from "bun:test";
import { CONVERSATION_TURN_DECISION_VALUES } from "../domain/conversation.ts";
import {
  CONVERSATION_DECISION_TOOL_NAMES,
  CONVERSATION_PROPOSAL_EVIDENCE_MAX,
  CONVERSATION_RUNTIME_ROUTES,
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_TAKES,
  conversationDecisionSchema,
  conversationDecisionTools,
  conversationHeartbeatRequestSchema,
  conversationNextTurnRequestSchema,
  conversationRuntimeTurnSchema,
} from "./conversation-runtime.ts";

describe("conversation decision tools by requester (G2)", () => {
  // Every decision tool there is, as a runtime of this release says it knows.
  const KNOWN = CONVERSATION_TURN_DECISION_VALUES;
  const NOT_AGENT = [
    "user",
    "slack_user",
    "operator",
    "slack_bot",
    "api_key",
    "robot",
    "",
    "toString",
    "__proto__",
  ];

  test("a person's turn and the operator's test turn get reply, route_to_task, spawn_task and no_reply, whatever the runtime knows", () => {
    for (const kind of ["user", "slack_user", "operator"]) {
      for (const place of ["channel", "dm"] as const) {
        for (const knows of [undefined, [], KNOWN]) {
          expect([...conversationDecisionTools(kind, place, knows)]).toEqual([
            "reply",
            "route_to_task",
            "spawn_task",
            "no_reply",
          ]);
        }
      }
    }
  });

  test("propose_task is an agent's own turn's alone: no other kind of requester is given it", () => {
    for (const place of ["channel", "dm"] as const) {
      expect([...conversationDecisionTools("agent", place, KNOWN)]).toEqual([
        "reply",
        "no_reply",
        "propose_task",
      ]);
      for (const kind of NOT_AGENT) {
        expect(conversationDecisionTools(kind, place, KNOWN)).not.toContain(
          "propose_task",
        );
      }
    }
  });

  test("another agent's message, and a kind not known, get reply and no_reply alone", () => {
    for (const kind of NOT_AGENT.slice(3)) {
      for (const place of ["channel", "dm"] as const) {
        expect([...conversationDecisionTools(kind, place, KNOWN)]).toEqual([
          "reply",
          "no_reply",
        ]);
      }
    }
  });

  test("a runtime that did not say it knows propose_task is given reply and no_reply for the agent's own turn", () => {
    for (const knows of [undefined, [], ["reply", "no_reply"], ["propose"]]) {
      expect([...conversationDecisionTools("agent", "channel", knows)]).toEqual(
        ["reply", "no_reply"],
      );
    }
    // Saying it knows a tool gives a requester none that is not its own.
    expect([
      ...conversationDecisionTools("slack_bot", "channel", [
        "propose_task",
        "spawn_task",
      ]),
    ]).toEqual(["reply", "no_reply"]);
  });

  test("every decision has its engine name", () => {
    expect(CONVERSATION_DECISION_TOOL_NAMES).toEqual([
      "mcp__conversation__reply",
      "mcp__conversation__route_to_task",
      "mcp__conversation__spawn_task",
      "mcp__conversation__no_reply",
      "mcp__conversation__propose_task",
    ]);
  });
});

describe("a propose_task decision", () => {
  const proposal = {
    tool: "propose_task",
    body: "The nightly build has failed three times. I can look into it.",
    goal: "Find why the nightly build fails",
    done_when: "The cause is written up in the thread",
    reason: "three people reported the same failure",
  } as const;

  test("takes its words, its draft and the ts of the messages it rests on", () => {
    expect(conversationDecisionSchema.parse(proposal)).toEqual(proposal);
    const evidence = ["1765400000.000100", "1765400001.000200"];
    expect(
      conversationDecisionSchema.parse({
        ...proposal,
        repository: "acme/build",
        evidence,
      }),
    ).toEqual({ ...proposal, repository: "acme/build", evidence });
  });

  test("its evidence is places alone: a ts, never a message's text or any other key", () => {
    for (const evidence of [
      ["the build is red again"],
      [{ ts: "1765400000.000100", text: "the build is red again" }],
      ["1765400000.000100 the build is red again"],
      Array.from(
        { length: CONVERSATION_PROPOSAL_EVIDENCE_MAX + 1 },
        (_, i) => `1765400000.${String(i).padStart(6, "0")}`,
      ),
    ]) {
      expect(
        conversationDecisionSchema.safeParse({ ...proposal, evidence }).success,
      ).toBe(false);
    }
    expect(
      conversationDecisionSchema.safeParse({
        ...proposal,
        evidence_text: ["the build is red again"],
      }).success,
    ).toBe(false);
  });

  test("without its words, its goal or its end it is no decision", () => {
    for (const field of ["body", "goal", "done_when", "reason"] as const) {
      const { [field]: _left, ...rest } = proposal;
      expect(conversationDecisionSchema.safeParse(rest).success).toBe(false);
      expect(
        conversationDecisionSchema.safeParse({ ...proposal, [field]: " " })
          .success,
      ).toBe(field === "reason");
    }
  });
});

describe("what a runtime says it knows when it asks for a turn", () => {
  const request = { runtime_id: crypto.randomUUID() };

  test("a runtime from before the field sends none, and one of this release its decision tools by name", () => {
    expect(
      conversationNextTurnRequestSchema.parse(request).known_decision_tools,
    ).toBeUndefined();
    // By name, not by this release's list: a later runtime's tool is no error.
    expect(
      conversationNextTurnRequestSchema.parse({
        ...request,
        known_decision_tools: ["reply", "later_tool"],
      }).known_decision_tools,
    ).toEqual(["reply", "later_tool"]);
  });

  test("a runtime from before the field names no turn field it takes, and a later runtime's name is no error", () => {
    expect(
      conversationNextTurnRequestSchema.parse(request).takes,
    ).toBeUndefined();
    expect(
      conversationNextTurnRequestSchema.parse({
        ...request,
        takes: [...CONVERSATION_TURN_TAKES, "later_field"],
      }).takes,
    ).toEqual(["reads_first", "later_field"]);
    for (const takes of ["reads_first", [""], [7]]) {
      expect(
        conversationNextTurnRequestSchema.safeParse({ ...request, takes })
          .success,
      ).toBe(false);
    }
  });
});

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

describe("a runtime's beat for the leases it holds", () => {
  const lease = () => ({
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
  });
  const beat = { runtime_id: crypto.randomUUID(), leases: [lease(), lease()] };

  test("names each turn and its lease, at least one and no more than 256", () => {
    expect<unknown>(conversationHeartbeatRequestSchema.parse(beat)).toEqual(
      beat,
    );
    for (const leases of [[], Array.from({ length: 257 }, lease)]) {
      expect(
        conversationHeartbeatRequestSchema.safeParse({ ...beat, leases })
          .success,
      ).toBe(false);
    }
    expect(
      conversationHeartbeatRequestSchema.safeParse({
        ...beat,
        leases: Array.from({ length: 256 }, lease),
      }).success,
    ).toBe(true);
  });

  test("carries no time of the runtime's: a beat that names one is refused, on the beat or on a lease", () => {
    const at = "2026-12-13T00:00:00.000Z";
    for (const timed of [
      { ...beat, sent_at: at },
      { ...beat, now: Date.parse(at) },
      { ...beat, leases: [{ ...lease(), lease_expires_at: at }] },
      { ...beat, leases: [{ ...lease(), beat_at: at }] },
    ]) {
      expect(conversationHeartbeatRequestSchema.safeParse(timed).success).toBe(
        false,
      );
    }
  });

  test("is one of the routes the runtime's bearer opens", () => {
    expect(Object.keys(CONVERSATION_RUNTIME_ROUTES)).toEqual([
      "/next-turn",
      "/turn-result",
      "/heartbeat",
      "/read-tool",
      "/decision-tool",
    ]);
    expect(CONVERSATION_TURN_BEAT_LEASE_MS).toBe(30_000);
    expect(CONVERSATION_TURN_BEAT_LEASE_MS).toBeLessThan(
      CONVERSATION_TURN_LEASE_MS,
    );
  });
});

describe("the memory folder a conversation turn carries", () => {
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

describe("the earlier reads a conversation turn carries", () => {
  test("every field a runtime may say it takes is one a turn may leave out", () => {
    for (const field of CONVERSATION_TURN_TAKES) {
      expect(
        conversationRuntimeTurnSchema.shape[field].safeParse(undefined),
      ).toEqual({ success: true, data: undefined });
    }
  });

  test("a turn names the read tools an earlier try used, in order; a first try names none, and an empty list is no turn", () => {
    expect(conversationRuntimeTurnSchema.parse(turn)).not.toHaveProperty(
      "reads_first",
    );
    const names = ["read_thread", "read_turns", "later_read"];
    expect(
      conversationRuntimeTurnSchema.parse({ ...turn, reads_first: names })
        .reads_first,
    ).toEqual(names);
    for (const reads_first of [[], [""], "read_thread", [{ tool: "x" }]]) {
      expect(
        conversationRuntimeTurnSchema.safeParse({ ...turn, reads_first })
          .success,
      ).toBe(false);
    }
  });
});
