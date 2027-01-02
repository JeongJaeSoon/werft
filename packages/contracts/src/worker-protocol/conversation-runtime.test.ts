import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  conversationRepositoryReadSchema,
} from "../conversations/repository-reads.ts";
import { CHANNEL_READ_REFUSAL_VALUES } from "../domain/channel-reads.ts";
import { CONVERSATION_TURN_DECISION_VALUES } from "../domain/conversation.ts";
import {
  CONVERSATION_INSTRUCTIONS_MAX_BYTES,
  CONVERSATION_TURN_FRESH_TEXT_MAX,
} from "../shared/conversation-bounds.ts";
import {
  CHANNEL_REPORT_DECISIONS,
  CONVERSATION_DECISION_TOOL_NAMES,
  CONVERSATION_PROPOSAL_EVIDENCE_MAX,
  CONVERSATION_READ_TOOL_REFUSAL_VALUES,
  CONVERSATION_RUNTIME_ROUTES,
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
  CONVERSATION_TURN_TAKES,
  conversationDecisionSchema,
  conversationDecisionTools,
  conversationDecisionToolsKnown,
  conversationFollowUpToolRequestSchema,
  conversationFollowUpToolResponseSchema,
  conversationHeartbeatRequestSchema,
  conversationNextTurnRequestSchema,
  conversationReadToolRequestSchema,
  conversationReadToolResponseSchema,
  conversationRepositoryReadTools,
  conversationRuntimeTurnSchema,
} from "./conversation-runtime.ts";

describe("conversation decision tools by requester", () => {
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
          expect(
            conversationDecisionTools(kind, place, knows).slice(0, 4),
          ).toEqual(["reply", "route_to_task", "spawn_task", "no_reply"]);
        }
      }
    }
  });

  test("a person in a Slack channel may also draft a routine, once its runtime says it knows how", () => {
    for (const kind of ["user", "slack_user"]) {
      expect([...conversationDecisionTools(kind, "channel", KNOWN)]).toEqual([
        "reply",
        "route_to_task",
        "spawn_task",
        "no_reply",
        "propose_routine",
      ]);
      expect([
        ...conversationDecisionTools(kind, "channel", ["propose_routine"]),
      ]).toContain("propose_routine");
      for (const knows of [undefined, [], ["propose_task"], ["routine"]]) {
        expect(conversationDecisionTools(kind, "channel", knows)).not.toContain(
          "propose_routine",
        );
      }
    }
  });

  test("a routine is never drafted in a DM, by the operator's test turn, or by an agent", () => {
    for (const kind of ["user", "slack_user"]) {
      expect(conversationDecisionTools(kind, "dm", KNOWN)).not.toContain(
        "propose_routine",
      );
    }
    for (const kind of ["operator", "agent", ...NOT_AGENT.slice(3)]) {
      for (const place of ["channel", "dm"] as const) {
        expect(conversationDecisionTools(kind, place, KNOWN)).not.toContain(
          "propose_routine",
        );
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

  test("the agent's own turn in a channel that hears mentions alone may reply or stay quiet, not propose", () => {
    for (const listen of ["mention", "off"] as const) {
      expect([
        ...conversationDecisionTools("agent", "channel", KNOWN, listen),
      ]).toEqual(["reply", "no_reply"]);
    }
    expect([
      ...conversationDecisionTools("agent", "channel", KNOWN, "free"),
    ]).toEqual(["reply", "no_reply", "propose_task"]);
    // A person's turn is not narrowed by the channel's listening.
    expect([
      ...conversationDecisionTools("slack_user", "channel", KNOWN, "mention"),
    ]).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
      "propose_routine",
    ]);
  });

  test("[보안] the agent's own turn may start or hand on a task only when something a person asked for woke it, and no one else's turn gains by it", () => {
    const given = (kind: string, woken?: boolean) => [
      ...conversationDecisionTools(kind, "channel", KNOWN, "mention", woken),
    ];
    expect(given("agent", true)).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    expect(given("agent", false)).toEqual(["reply", "no_reply"]);
    for (const kind of NOT_AGENT) {
      expect(given(kind, true)).toEqual(given(kind));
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

  test("a runtime that does not name report_channel is given a channel report's turn without it", () => {
    const given = (knows?: readonly string[]) =>
      conversationDecisionToolsKnown(CHANNEL_REPORT_DECISIONS, knows);
    expect(given()).toEqual(["no_reply"]);
    expect(given(["propose_routine"])).toEqual(["no_reply"]);
    expect(given(["report_channel"])).toEqual(["report_channel", "no_reply"]);
  });

  test("every decision has its engine name", () => {
    expect(CONVERSATION_DECISION_TOOL_NAMES).toEqual([
      "mcp__conversation__reply",
      "mcp__conversation__route_to_task",
      "mcp__conversation__spawn_task",
      "mcp__conversation__no_reply",
      "mcp__conversation__propose_task",
      "mcp__conversation__propose_routine",
      "mcp__conversation__introduce",
      "mcp__conversation__report_channel",
    ]);
  });
});

describe("a propose_routine decision", () => {
  const draft = {
    tool: "propose_routine",
    body: "Here is the routine you asked for.",
    name: "Nightly report",
    instructions: "Sum up the day's failed builds.",
    schedule: { kind: "weekly", days: [1, 3] as number[], time: "09:00" },
    time_zone: "Asia/Seoul",
    reason: "the person asked for a report every Monday and Wednesday",
  } as const;

  test("takes its words, the routine's name, task, schedule and zone, and a per-run token maximum when one was given", () => {
    expect(conversationDecisionSchema.parse(draft)).toEqual(draft);
    expect(
      conversationDecisionSchema.parse({ ...draft, run_token_max: 50_000 }),
    ).toEqual({ ...draft, run_token_max: 50_000 });
  });

  test("a look-around names each place it watches by its kind and name", () => {
    const sources = [
      { kind: "code", repository: "acme/app" },
      { kind: "issues", repository: "acme/app" },
      { kind: "ci", repository: "app" },
      // None named: the server settles it.
      { kind: "code" },
      { kind: "past_tasks" },
      { kind: "connector", server: "sentry" },
    ];
    expect(conversationDecisionSchema.parse({ ...draft, sources })).toEqual({
      ...draft,
      sources,
    } as never);
    for (const bad of [
      [],
      [{ kind: "connector" }],
      [{ kind: "past_tasks", repository: "acme/app" }],
      [{ kind: "wiki", repository: "acme/app" }],
    ]) {
      expect(
        conversationDecisionSchema.safeParse({ ...draft, sources: bad })
          .success,
      ).toBe(false);
    }
  });

  test("without its words, name, task or schedule it is no decision; without a zone it is, the server's to settle", () => {
    for (const field of ["body", "name", "instructions", "schedule"] as const) {
      const { [field]: _left, ...rest } = draft;
      expect(conversationDecisionSchema.safeParse(rest).success).toBe(false);
    }
    const { time_zone: _zone, ...unzoned } = draft;
    expect(conversationDecisionSchema.safeParse(unzoned).success).toBe(true);
    for (const field of ["body", "name", "instructions"] as const) {
      expect(
        conversationDecisionSchema.safeParse({ ...draft, [field]: " " })
          .success,
      ).toBe(false);
    }
  });

  test("a schedule not of the routine's shapes, a token maximum under one, or a key of its own is refused", () => {
    for (const bad of [
      { schedule: { kind: "weekly", days: [], time: "09:00" } },
      { schedule: { kind: "daily", time: "25:00" } },
      { schedule: { kind: "every_minute", time: "09:00" } },
      { run_token_max: 0 },
      { run_token_max: 1.5 },
      { channel_id: "C0OPS" },
    ]) {
      expect(
        conversationDecisionSchema.safeParse({ ...draft, ...bad }).success,
      ).toBe(false);
    }
  });
});

describe("an introduce decision", () => {
  const task = (title: string) => ({
    title,
    goal: `${title}, end to end`,
    done_when: "it is written up in the channel",
  });
  const introduce = {
    tool: "introduce" as const,
    body: "Hi, I help this team with its deploys.",
    proposals: [task("Triage failing deploys")],
    reason: "a deploys channel",
  };

  test("takes its words and one to three tasks, each with its title, goal and end", () => {
    expect(conversationDecisionSchema.parse(introduce)).toEqual(introduce);
    const three = [
      task("One"),
      { ...task("Two"), repository: "acme/ci" },
      task("Three"),
    ];
    expect(
      conversationDecisionSchema.parse({ ...introduce, proposals: three }),
    ).toEqual({ ...introduce, proposals: three });
  });

  test("no task, a fourth, a blank title or words, or any other key is no decision", () => {
    for (const proposals of [
      [],
      [task("One"), task("Two"), task("Three"), task("Four")],
      [task(" ")],
      [{ ...task("One"), evidence: ["1765400000.000100"] }],
    ]) {
      expect(
        conversationDecisionSchema.safeParse({ ...introduce, proposals })
          .success,
      ).toBe(false);
    }
    expect(
      conversationDecisionSchema.safeParse({ ...introduce, body: " " }).success,
    ).toBe(false);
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
        changes: true,
        evidence,
      }),
    ).toEqual({
      ...proposal,
      repository: "acme/build",
      changes: true,
      evidence,
    });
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
    ).toEqual([
      "reads_first",
      "repository_read_tools",
      "follow_up_tools",
      "wait_tools",
      "scheduled_work_tools",
      "handoff_tools",
      "channel_read_tools",
      "tasks_read_files",
      "draft_unclear_tasks",
      "reply_calls_asker",
      "tasks_keep_times",
      "answer_expected",
      "instructions_notice",
      "instructions_bytes",
      "beats_at_once",
      "memory_folders",
      "telemetry",
      "engine_telemetry",
      "later_field",
    ]);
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
      token: `wec_${crypto.randomUUID()}`,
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
      "/follow-up-tool",
      "/wait-tool",
      "/scheduled-work-tool",
      "/handoff-tool",
      "/leave",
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
      // What a runtime does, and no field.
      if (field === "beats_at_once") continue;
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

describe("the repository read tools a conversation turn carries", () => {
  test("the agent's own turn in a channel is given the seven served, and no other turn any", () => {
    expect(conversationRepositoryReadTools("agent", "channel")).toEqual([
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_pull_request_files",
      "read_ci_status",
      "read_ci_log",
    ]);
    expect(conversationRepositoryReadTools("agent", "dm")).toEqual([]);
    for (const kind of [
      "user",
      "slack_user",
      "operator",
      "slack_bot",
      "routine",
      "",
      "toString",
    ]) {
      expect(conversationRepositoryReadTools(kind, "channel")).toEqual([]);
    }
  });

  test("a turn from a control host before the field has none, and one with it names them as plain names", () => {
    expect(conversationRuntimeTurnSchema.parse(turn)).not.toHaveProperty(
      "repository_read_tools",
    );
    // By name, not by this release's list: a later control host's tool is
    // no error to a runtime that does not know it.
    const names = ["read_repository_file", "read_ci_log", "later_tool"];
    expect(
      conversationRuntimeTurnSchema.parse({
        ...turn,
        repository_read_tools: names,
      }).repository_read_tools,
    ).toEqual(names);
    for (const repository_read_tools of [[], [""], "read_ci_log", [7]]) {
      expect(
        conversationRuntimeTurnSchema.safeParse({
          ...turn,
          repository_read_tools,
        }).success,
      ).toBe(false);
    }
  });

  test("a runtime says it takes them by the field's name, which a control host before the field passes over", () => {
    expect(CONVERSATION_TURN_TAKES).toEqual([
      "reads_first",
      "repository_read_tools",
      "follow_up_tools",
      "wait_tools",
      "scheduled_work_tools",
      "handoff_tools",
      "channel_read_tools",
      "tasks_read_files",
      "draft_unclear_tasks",
      "reply_calls_asker",
      "tasks_keep_times",
      "answer_expected",
      "instructions_notice",
      "instructions_bytes",
      "beats_at_once",
      "memory_folders",
      "telemetry",
      "engine_telemetry",
    ]);
  });
});

describe("the instructions a conversation turn carries", () => {
  test("a turn holds the longest instructions a control host hands out beside a full context, and no more than that", () => {
    const most =
      CONVERSATION_TURN_FRESH_TEXT_MAX + CONVERSATION_INSTRUCTIONS_MAX_BYTES;
    const carries = (length: number, instructions_bytes: number) =>
      conversationRuntimeTurnSchema.safeParse({
        ...turn,
        fresh_input: { ...turn.fresh_input, text: "a".repeat(length) },
        instructions_notice: "a".repeat(length),
        instructions_bytes,
      }).success;
    expect(carries(most, CONVERSATION_INSTRUCTIONS_MAX_BYTES)).toBe(true);
    expect(carries(most + 1, CONVERSATION_INSTRUCTIONS_MAX_BYTES)).toBe(false);
    expect(carries(1, CONVERSATION_INSTRUCTIONS_MAX_BYTES + 1)).toBe(false);
    expect(carries(1, 0)).toBe(false);
  });
});

describe("the follow-up tool", () => {
  const lease = () => ({
    runtime_id: crypto.randomUUID(),
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
  });

  test("a turn from a control host before the field has none, and one with it names the tools as plain names", () => {
    expect(conversationRuntimeTurnSchema.parse(turn)).not.toHaveProperty(
      "follow_up_tools",
    );
    const names = ["set_follow_up", "later_tool"];
    expect(
      conversationRuntimeTurnSchema.parse({ ...turn, follow_up_tools: names })
        .follow_up_tools,
    ).toEqual(names);
    for (const follow_up_tools of [[], [""], "set_follow_up", [7]]) {
      expect(
        conversationRuntimeTurnSchema.safeParse({ ...turn, follow_up_tools })
          .success,
      ).toBe(false);
    }
  });

  test("a call carries its lease and its arguments, which the follow-ups contract reads", () => {
    const call = { ...lease(), args: { action: "cancel" } };
    expect<unknown>(conversationFollowUpToolRequestSchema.parse(call)).toEqual(
      call,
    );
    for (const bad of [
      { ...lease() },
      { ...lease(), args: "cancel" },
      { ...lease(), args: {}, tool: "set_follow_up" },
      { args: {} },
    ]) {
      expect(conversationFollowUpToolRequestSchema.safeParse(bad).success).toBe(
        false,
      );
    }
  });

  test("an answer is set with its time and the note it replaced, cancelled, none set, or refused with a word", () => {
    const at = new Date().toISOString();
    for (const answer of [
      { outcome: "set", due_at: at, replaced_note: null },
      { outcome: "set", due_at: at, replaced_note: "look at the PR" },
      {
        outcome: "set",
        due_at: at,
        due_local: "2026-12-27 09:00 (Asia/Tokyo)",
        now_local: "2026-12-26 08:00 (Asia/Tokyo)",
        replaced_note: null,
      },
      {
        outcome: "refused",
        reason: "too_soon",
        earliest_local: "2026-12-27 09:00 (Asia/Tokyo)",
      },
      { outcome: "cancelled" },
      { outcome: "none_set" },
      { outcome: "refused", reason: "thread_quiet" },
      // A later control host's word is no error to this runtime.
      { outcome: "refused", reason: "later_reason" },
      { outcome: "refused", reason: "too_far", latest_at: at },
    ]) {
      expect<unknown>(
        conversationFollowUpToolResponseSchema.parse(answer),
      ).toEqual(answer);
    }
    for (const bad of [
      { outcome: "set", due_at: "tomorrow", replaced_note: null },
      { outcome: "set", due_at: at },
      { outcome: "refused", reason: "Thread quiet" },
      { outcome: "refused", reason: "" },
      { outcome: "cancelled", note: "x" },
      { outcome: "woken" },
    ]) {
      expect(
        conversationFollowUpToolResponseSchema.safeParse(bad).success,
      ).toBe(false);
    }
  });
});

describe("a read tool call", () => {
  const lease = () => ({
    runtime_id: crypto.randomUUID(),
    turn_id: crypto.randomUUID(),
    lease_id: crypto.randomUUID(),
  });
  const commit = Array.from(
    crypto.getRandomValues(new Uint8Array(20)),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const parses = (body: Record<string, unknown>) =>
    conversationReadToolRequestSchema.safeParse({ ...lease(), ...body })
      .success;

  test("a read tool takes no argument, nor do the two an older runtime still names", () => {
    for (const tool of [
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "list_open_tasks",
      "read_task_progress",
    ]) {
      expect(parses({ tool })).toBe(true);
      expect(parses({ tool, args: {} })).toBe(false);
    }
  });

  test("a repository read names one of the seven served tools, by an enum, and carries an object of arguments", () => {
    for (const tool of [
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_pull_request_files",
      "read_ci_status",
      "read_ci_log",
    ]) {
      expect(parses({ tool, args: {} })).toBe(true);
      expect(parses({ tool, args: { repository: "web" } })).toBe(true);
      // No arguments, arguments that are no object, or a field beside them.
      expect(parses({ tool })).toBe(false);
      expect(parses({ tool, args: "web" })).toBe(false);
      expect(parses({ tool, args: ["web"] })).toBe(false);
      expect(parses({ tool, args: null })).toBe(false);
      expect(parses({ tool, args: {}, repository: "web" })).toBe(false);
    }
  });

  test("a tool not served, or a name every object has, is no call whatever it carries", () => {
    for (const tool of [
      "read_pull_request_patch",
      "toString",
      "__proto__",
      "constructor",
      "later_tool",
      "",
    ]) {
      expect(parses({ tool, args: {} })).toBe(false);
      expect(parses({ tool })).toBe(false);
    }
  });

  test("the tools the protocol names are the ones the conversations contract serves, in the same order", () => {
    const SEVEN: string[] = [
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_pull_request_files",
      "read_ci_status",
      "read_ci_log",
    ];
    expect<string[]>([...CONVERSATION_TURN_REPOSITORY_READ_TOOLS]).toEqual(
      SEVEN,
    );
    expect<string[]>(
      conversationRepositoryReadSchema.options.map(
        (option) => option.shape.tool.value,
      ),
    ).toEqual(SEVEN);
    expect(conversationRepositoryReadTools("agent", "channel")).toEqual(SEVEN);
    // Every tool of the contract is served.
    expect<string[]>([...CONVERSATION_REPOSITORY_READ_TOOL_VALUES]).toEqual(
      SEVEN,
    );
    // What the contract takes of each, the protocol's call takes too.
    for (const read of [
      { tool: "list_repositories", args: {} },
      { tool: "read_repository_tree", args: { repository: "web" } },
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "src/a.ts", from_line: 40 },
      },
      { tool: "read_pull_request", args: { repository: "web", number: 7 } },
      {
        tool: "read_pull_request_files",
        args: { repository: "web", number: 7, path: "src/a.ts", from_line: 2 },
      },
      {
        tool: "read_ci_status",
        args: { repository: "web", pull_request_number: 7 },
      },
      {
        tool: "read_ci_status",
        args: { repository: "web", commit_sha: commit },
      },
      {
        tool: "read_ci_log",
        args: { repository: "web", run_id: 9, job_id: 4, before_line: 30 },
      },
    ]) {
      expect(conversationRepositoryReadSchema.safeParse(read).success).toBe(
        true,
      );
      expect(parses(read)).toBe(true);
    }
  });

  test("the reasons its answer refuses with are a read tool's and every one a repository or channel read gives, and no other", () => {
    const refused = conversationReadToolResponseSchema.options[1];
    expect([...refused.shape.reason.options].sort()).toEqual(
      [
        ...new Set([
          ...CONVERSATION_READ_TOOL_REFUSAL_VALUES,
          ...CONVERSATION_REPOSITORY_READ_REFUSAL_VALUES,
          // `external_shared` is told as the read tools' own reason is, and
          // `withheld` and `answer_late` are of a read already answered.
          ...CHANNEL_READ_REFUSAL_VALUES.filter(
            (reason) =>
              reason !== "external_shared" &&
              reason !== "withheld" &&
              reason !== "answer_late",
          ),
        ]),
      ].sort(),
    );
  });

  test("its answer refuses with a read tool's reason or a repository read's", () => {
    for (const reason of [
      "tool_call_limit",
      "thread_read_limit",
      "not_channel_member",
      "external_shared_channel",
      "unavailable",
      "tool_not_allowed",
      "channel_not_bound",
      "audience_unconfirmed",
      "private_repository",
      "blocked_path",
      "repository_not_allowed",
      "github_disabled",
      "ci_read_disabled",
      "not_found",
    ]) {
      expect(
        conversationReadToolResponseSchema.safeParse({
          outcome: "refused",
          reason,
        }).success,
      ).toBe(true);
    }
    expect(
      conversationReadToolResponseSchema.safeParse({
        outcome: "refused",
        reason: "unknown_task",
      }).success,
    ).toBe(false);
  });
});

describe("inspected-HTTPS authorities", () => {
  // A conversation turn's engine has no direct route out (every built-in
  // tool denied, no forward proxy), so it is handed no authority, and a
  // staged rotation counts attempts alone. Hand a turn one and this fails:
  // count such turns in the rotation's wait too (packages/db/src/sessions/
  // egress-ca.ts, runWithoutNextOpen).
  test("[보안] a conversation turn is handed none; one that is must join the staged rotation's wait", () => {
    expect(
      Object.keys(conversationRuntimeTurnSchema.shape).filter((key) =>
        /trust|authorit|certificate|ca_bundle|egress_ca/.test(key),
      ),
    ).toEqual([]);
  });
});
