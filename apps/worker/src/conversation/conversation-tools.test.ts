import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  CHANNEL_READ_TOOL_VALUES,
  CHANNEL_REPORT_DECISIONS,
  CONVERSATION_TURN_DECISION_VALUES,
  CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
  type ConversationDecision,
  conversationChannelReadSchema,
  conversationDecisionSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  PROPOSAL_BODY_MAX,
  TASK_INTERPRETATION_TEXT_MAX,
} from "@werft-ai/contracts";
import { conversationRepositoryReadSchema } from "@werft-ai/contracts/repository-reads";
import { errorOf, expectWrong } from "../testing/agent-errors.ts";
import {
  CHANNEL_READ_INPUT_SCHEMAS,
  ConversationTools,
  DECISION_INPUT_SCHEMAS,
  DECISION_TOOL_DESCRIPTIONS,
  PROPOSAL_FOLDED_FIELDS,
  REPOSITORY_READ_INPUT_SCHEMAS,
  REPOSITORY_READ_INSTRUCTIONS,
} from "./conversation-tools.ts";
import type { ConversationTurnSource } from "./turn-source.ts";

type Answer = Awaited<ReturnType<ConversationTurnSource["readTool"]>>;
type Decided = Awaited<ReturnType<ConversationTurnSource["decisionTool"]>>;

function tools(
  answer: () => Answer | Promise<Answer>,
  decide: () => Decided | Promise<Decided> = () => ({ outcome: "accepted" }),
) {
  const calls: unknown[] = [];
  const decisions: unknown[] = [];
  const t = new ConversationTools({
    async readTool(turn, call) {
      calls.push({ turn, ...call });
      return answer();
    },
    async decisionTool(turn, decision) {
      decisions.push({ turn, decision });
      return decide();
    },
    followUpTool: async () => ({ outcome: "none_set" }),
    waitTool: async () => ({ outcome: "none_set" }),
    scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
    handoffTool: async () => ({ outcome: "turn_not_held" }),
  });
  return { t, calls, decisions };
}

const turn = {
  turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
  lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
};
const live = new AbortController().signal;
const ALL = CONVERSATION_TURN_DECISION_VALUES;
const callOf = (
  t: ConversationTools,
  key: string,
  name: string,
  input: Record<string, unknown> = {},
) => {
  const tool = t.server(key, ALL).tools.find((each) => each.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool.call(live, input);
};

describe("ConversationTools", () => {
  test("gives each session the three read tools and the decision tools it was started with, in a fixed order, and nothing else", () => {
    const { t } = tools(() => ({ outcome: "read", text: "{}" }));
    const server = t.server("key-1", [
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    expect(server.name).toBe("conversation");
    expect(server.tools.map((tool) => tool.name)).toEqual([
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    // An agent requester's turn: no tool to hand on or start work.
    const agent = t.server("key-2", ["reply", "no_reply"]);
    expect(agent.tools.map((tool) => tool.name)).toEqual([
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "reply",
      "no_reply",
    ]);
    // The agent's own turn, from a control host that hands it the proposal:
    // still none to hand on or start work.
    // It prepares its proposal with the same three reads: none that reads a
    // repository, a pull request or a CI log.
    const proposing = t.server("key-3", ["reply", "no_reply", "propose_task"]);
    expect(proposing.tools.map((tool) => tool.name)).toEqual([
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "reply",
      "no_reply",
      "propose_task",
    ]);
    // A person's turn in a channel, from a control host that hands it the
    // routine draft: the same reads, the draft last.
    const drafting = t.server("key-4", [
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
      "propose_routine",
    ]);
    expect(drafting.tools.map((tool) => tool.name).slice(3)).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
      "propose_routine",
    ]);
    // Sessions given other tools are not the same server.
    expect(drafting.binding).not.toBe(server.binding);
    expect(agent.binding).not.toBe(server.binding);
    expect(proposing.binding).not.toBe(agent.binding);
    // Of the read tools read_thread alone takes input; each decision its own.
    expect(
      server.tools.map((tool) => (tool.inputSchema === undefined ? 0 : 1)),
    ).toEqual([1, 0, 0, 1, 1, 1, 1]);
  });

  test("each decision tool's schema names what the contract's decision takes, and nothing more", () => {
    const samples = {
      body: "Here it is.",
      task_id: crypto.randomUUID(),
      goal: "write the report",
      done_when: "the report is in the thread",
      changes: false,
      reason: "asked",
      name: "Nightly report",
      instructions: "Sum up the day's failed builds.",
      schedule: { kind: "daily", time: "09:00" },
      time_zone: "Asia/Seoul",
      results_in: "unsaid",
      proposals: [
        { title: "Write it", goal: "write the report", done_when: "it is out" },
      ],
      findings: [{ text: "The report is late.", posts: ["1766000000.000100"] }],
    };
    // Fields a decision may leave out, each tool's own, and those the runtime
    // folds into a proposal's goal before the contract reads it.
    const OPTIONAL: Partial<Record<string, string[]>> = {
      spawn_task: ["repository"],
      propose_task: ["repository", "evidence", "grounds", "plan"],
      propose_routine: ["time_zone", "run_token_max", "sources"],
    };
    for (const field of PROPOSAL_FOLDED_FIELDS) {
      expect(
        conversationDecisionSchema.safeParse({
          tool: "propose_task",
          body: "b",
          goal: "g",
          done_when: "d",
          reason: "r",
          [field]: "folded first",
        }).success,
      ).toBe(false);
    }
    for (const tool of ALL) {
      const schema = DECISION_INPUT_SCHEMAS[tool] as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(Object.keys(schema.properties).sort()).toEqual(
        [...schema.required, ...(OPTIONAL[tool] ?? [])].sort(),
      );
      // A proposal's title is asked for too, and folded like the rest.
      const taken = schema.required.filter(
        (field) => tool !== "propose_task" || field !== "title",
      );
      const input = Object.fromEntries(
        taken.map((field) => [field, samples[field as keyof typeof samples]]),
      );
      expect(conversationDecisionSchema.parse({ tool, ...input })).toEqual({
        tool,
        ...input,
      } as never);
      // One field short is not the contract's, but the two a runtime from
      // before them leaves out.
      for (const field of taken) {
        const { [field]: _, ...short } = input;
        expect(
          conversationDecisionSchema.safeParse({ tool, ...short }).success,
        ).toBe(field === "changes" || field === "results_in");
      }
    }
  });

  test("spawn_task takes `unclear` only in a turn whose person starts such a task from a draft", async () => {
    const { t } = tools(() => ({ outcome: "turn_not_held" }));
    const spawnOf = (key: string, drafts?: boolean) => {
      const server = t.server(
        key,
        ["reply", "spawn_task", "no_reply"],
        [],
        [],
        [],
        [],
        drafts,
      );
      const tool = server.tools.find(({ name }) => name === "spawn_task");
      return {
        binding: server.binding,
        said: tool?.description ?? "",
        fields: Object.keys(
          (tool?.inputSchema as { properties: object }).properties,
        ),
      };
    };
    const plain = spawnOf("key-1");
    const drafting = spawnOf("key-2", true);
    expect(plain.fields).not.toContain("unclear");
    expect(plain.said).not.toContain("unclear");
    expect(drafting.fields).toContain("unclear");
    expect(drafting.said).toContain("Leave `unclear` out when");
    // Sessions given another tool are not the same server.
    expect(drafting.binding).not.toBe(plain.binding);
    expect(
      conversationDecisionSchema.safeParse({
        tool: "spawn_task",
        goal: "g",
        done_when: "d",
        reason: "r",
        unclear: true,
      }).success,
    ).toBe(true);
  });

  test("reply takes `needs_answer` only in a turn whose question calls who asked, and sends it with the answer", async () => {
    const { t, decisions } = tools(() => ({ outcome: "turn_not_held" }));
    const replyOf = (key: string, callsAsker?: boolean) => {
      const server = t.server(
        key,
        ["reply", "no_reply"],
        [],
        [],
        [],
        [],
        false,
        callsAsker,
      );
      const tool = server.tools.find(({ name }) => name === "reply");
      if (tool === undefined) throw new Error("no reply tool");
      const { properties, required } = tool.inputSchema as {
        properties: object;
        required: string[];
      };
      return { server, tool, fields: Object.keys(properties), required };
    };
    const plain = replyOf("key-1");
    const calling = replyOf("key-2", true);
    expect(plain.fields).not.toContain("needs_answer");
    expect(plain.tool.description).not.toContain("needs_answer");
    expect(calling.fields).toContain("needs_answer");
    // Most answers wait for none.
    expect(calling.required).not.toContain("needs_answer");
    // Sessions given another tool are not the same server.
    expect(calling.server.binding).not.toBe(plain.server.binding);

    const asked = { body: "Which format?", reason: "it waits on this" };
    t.hold("key-2", turn);
    await calling.tool.call(live, { ...asked, needs_answer: true });
    expect(decisions).toEqual([
      { turn, decision: { tool: "reply", ...asked, needs_answer: true } },
    ]);
  });

  test("a call goes for the turn holding its session, and none while no turn does", async () => {
    const { t, calls } = tools(() => ({ outcome: "read", text: '{"read":1}' }));
    expect(errorOf(await callOf(t, "key-1", "read_turns")).code).toBe(
      "no_turn_yet",
    );
    t.hold("key-1", turn);
    // Another session's tools do not reach this session's turn.
    expect((await callOf(t, "key-2", "read_turns")).isError).toBe(true);
    expect(await callOf(t, "key-1", "read_turns")).toEqual({
      text: '{"read":1}',
      isError: false,
    });
    t.release("key-1");
    expect((await callOf(t, "key-1", "read_turns")).isError).toBe(true);
    expect(calls).toEqual([{ turn, tool: "read_turns" }]);
  });

  test("read_thread reads the whole thread, or a post from a character on; what names no post is told back and not sent", async () => {
    const { t, calls } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    const post = "1700000000.000100";
    await callOf(t, "key-1", "read_thread");
    await callOf(t, "key-1", "read_thread", { post });
    await callOf(t, "key-1", "read_thread", { post, from: 2_000 });
    const read = { turn, tool: "read_thread" };
    const sent = [
      read,
      { ...read, args: { post, from: 0 } },
      { ...read, args: { post, from: 2_000 } },
    ];
    expect(calls).toEqual(sent);
    for (const wrong of [
      { from: 2_000 },
      { post: "the second one" },
      { post, from: -1 },
      { post, thread_ts: post },
    ]) {
      const answer = await callOf(t, "key-1", "read_thread", wrong);
      expect(answer.isError).toBe(true);
    }
    expect(calls).toEqual(sent);
  });

  test("a refusal, a turn no longer held, or an answer that did not arrive is an error the model goes on from", async () => {
    for (const [answer, code, next] of [
      [
        () => ({ outcome: "refused", reason: "thread_read_limit" }) as const,
        "thread_reads_used",
        "stop",
      ],
      [() => ({ outcome: "turn_not_held" }) as const, "turn_over", "stop"],
      [
        () => {
          throw new Error("503 with a body that quotes a request");
        },
        "call_unanswered",
        "retry_later",
      ],
    ] as const) {
      const { t } = tools(answer);
      t.hold("key-1", turn);
      const read = await callOf(t, "key-1", "read_thread");
      expect(errorOf(read)).toMatchObject({ code, next });
      expect(read.text).not.toContain("503");
    }
  });

  test("a refusal that came with its error is told as the control host words it", async () => {
    const error = {
      code: "a_later_code",
      message: "Something this release has no words for.",
      next: "ask_person",
      who: "a manager",
    } as const;
    const { t } = tools(() => ({
      outcome: "refused",
      reason: "a_later_reason",
      error,
    }));
    t.hold("key-1", turn);
    expect(errorOf(await callOf(t, "key-1", "read_thread"))).toEqual(error);
  });

  test("the first decision the control host accepts is the turn's, and another is refused here", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    expect(t.decision("key-1")).toBeUndefined();
    const reply = { body: "Here it is.", reason: "asked" };
    expect(await callOf(t, "key-1", "reply", reply)).toEqual({
      text: "Taken as this turn's decision. End the turn now, with no more tool calls.",
      isError: false,
    });
    expect(t.decision("key-1")).toEqual({ tool: "reply", ...reply });
    expect(
      (await callOf(t, "key-1", "no_reply", { reason: "changed my mind" }))
        .isError,
    ).toBe(true);
    expect(decisions).toEqual([
      { turn, decision: { tool: "reply", ...reply } },
    ]);
    // The next turn of the session starts with none.
    t.release("key-1");
    t.hold("key-1", turn);
    expect(t.decision("key-1")).toBeUndefined();
  });

  test("two decision calls of one message: the second is refused while the first is on its way", async () => {
    let arrive: (answer: Decided) => void = () => {};
    const { t, decisions } = tools(
      () => ({ outcome: "read", text: "{}" }),
      () =>
        new Promise<Decided>((resolve) => {
          arrive = resolve;
        }),
    );
    t.hold("key-1", turn);
    const first = callOf(t, "key-1", "no_reply", { reason: "quiet" });
    const second = await callOf(t, "key-1", "reply", {
      body: "x",
      reason: "y",
    });
    expect(second.isError).toBe(true);
    arrive({ outcome: "accepted" });
    expect((await first).isError).toBe(false);
    expect(t.decision("key-1")).toEqual({ tool: "no_reply", reason: "quiet" });
    expect(decisions).toHaveLength(1);
  });

  test("an input not of the tool's shape is not sent, and a refused decision is not the turn's", async () => {
    const { t, decisions } = tools(
      () => ({ outcome: "read", text: "{}" }),
      () => ({ outcome: "refused", reason: "tool_not_allowed" }),
    );
    t.hold("key-1", turn);
    for (const input of [
      {},
      { reason: "" },
      { reason: "r", body: "a field reply takes" },
    ]) {
      const answer = await callOf(t, "key-1", "no_reply", input);
      expect(answer.isError).toBe(true);
      expect(answer.text).not.toContain("a field reply takes");
    }
    expect(decisions).toEqual([]);
    const refused = await callOf(t, "key-1", "spawn_task", {
      goal: "g",
      done_when: "d",
      reason: "r",
    });
    expect(errorOf(refused).code).toBe("tool_not_in_turn");
    expect(t.decision("key-1")).toBeUndefined();
  });

  test("a look-around the control host refuses is not the turn's decision, and is told why", async () => {
    for (const [reason, code, next] of [
      ["unknown_server", "mcp_server_unknown", "ask_person"],
      ["look_around_not_here", "look_around_not_here", "ask_person"],
      ["sharing_unconfirmed", "audience_unconfirmed", "retry_later"],
    ] as const) {
      const { t, decisions } = tools(
        () => ({ outcome: "read", text: "{}" }),
        () => ({ outcome: "refused", reason }),
      );
      t.hold("key-1", turn);
      const routine = {
        body: "Here is the routine.",
        name: "Look around",
        instructions: "Propose fixes for errors that came back.",
        schedule: { kind: "weekdays", time: "09:00" },
        time_zone: "Asia/Seoul",
        sources: [
          { kind: "issues", repository: "acme/app" },
          { kind: "connector", server: "tracker" },
          { kind: "past_tasks" },
          { kind: "channel" },
          { kind: "channel", channel: "#releases" },
        ],
        reason: "asked to keep an eye on the tracker",
      };
      const answer = await callOf(t, "key-1", "propose_routine", routine);
      expect(errorOf(answer)).toMatchObject({ code, next });
      expect(decisions).toEqual([
        { turn, decision: { tool: "propose_routine", ...routine } },
      ] as never);
      expect(t.decision("key-1")).toBeUndefined();
    }
  });

  test.each([
    ["results_in_thread", "`results_in` `thread`", "they go to this thread"],
    [
      "results_in_channel",
      "`results_in` `channel`",
      "a new thread in this channel for each run",
    ],
  ] as const)(
    "a routine whose asker named no place for its results is told it: %s",
    async (reason, again, words) => {
      const { t } = tools(
        () => ({ outcome: "read", text: "{}" }),
        () => ({ outcome: "refused", reason }),
      );
      t.hold("key-1", turn);
      const answer = await callOf(t, "key-1", "propose_routine", {
        body: "Here is the routine.",
        name: "Nightly report",
        instructions: "Sum up the day's failed builds.",
        schedule: { kind: "daily", time: "09:00" },
        results_in: "unsaid",
        reason: "asked for a report every morning",
      });
      const { next, message } = errorOf(answer);
      expect(next).toBe("fix_call");
      expect(message).toContain(again);
      expect(message).toContain(words);
      expect(t.decision("key-1")).toBeUndefined();
    },
  );

  test("a repository the agent may not use sends the model to list_repositories", async () => {
    const { t } = tools(
      () => ({ outcome: "read", text: "{}" }),
      () => ({ outcome: "refused", reason: "unknown_repository" }),
    );
    t.hold("key-1", turn);
    const answer = await callOf(t, "key-1", "spawn_task", {
      goal: "g",
      done_when: "d",
      repository: "nothing",
      reason: "r",
    });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("list_repositories");
    expect(t.decision("key-1")).toBeUndefined();
  });
});

describe("a proposal's grounds and plan", () => {
  const proposal = {
    body: "The nightly build broke twice this week.",
    goal: "find why the nightly build fails",
    done_when: "the cause is named in this thread",
    reason: "two people reported the same failure",
  };
  const prepared = {
    ...proposal,
    grounds: "Grounds: two messages in this thread report the same failure.",
    plan: "Plan: read the last two runs, then name the step that fails.",
    evidence: ["1765432100.000100"],
  };
  const handed = `${proposal.goal}\n\n${prepared.grounds}\n\n${prepared.plan}`;
  const unread = (): Answer => ({
    outcome: "refused",
    reason: "not_channel_member",
  });

  test("after a read, they go to the task after its goal and never to the card, in the one decision sent", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
      false,
    );
    const sent = {
      tool: "propose_task",
      ...proposal,
      goal: handed,
      evidence: prepared.evidence,
    };
    expect(decisions).toEqual([{ turn, decision: sent }]);
    expect(t.decision("key-1")).toEqual(sent as never);
    // A second proposal of the turn is never sent: one post.
    expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
      true,
    );
    expect(decisions).toHaveLength(1);
  });

  test("a read again of an earlier try's reads grounds them too", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    expect(await t.readNow(turn, "read_thread", live)).toBe("{}");
    await callOf(t, "key-1", "propose_task", prepared);
    expect(decisions).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({ goal: handed }),
      }),
    ]);
  });

  test("with nothing read, or every read refused, the task gets its goal alone and no plan is made up", async () => {
    for (const reads of [0, 2]) {
      const { t, decisions } = tools(unread as () => Answer);
      t.hold("key-1", turn);
      for (let n = 0; n < reads; n += 1) {
        expect((await callOf(t, "key-1", "read_thread")).isError).toBe(true);
      }
      expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
        false,
      );
      expect(decisions).toEqual([
        {
          turn,
          decision: {
            tool: "propose_task",
            ...proposal,
            evidence: prepared.evidence,
          },
        },
      ]);
    }
  });

  test("a read of the turn before, or of an earlier try of the same turn, grounds nothing in the next", async () => {
    const next = {
      turn_id: conversationTurnIdSchema.parse(crypto.randomUUID()),
      lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
    };
    const retry = {
      turn_id: turn.turn_id,
      lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
    };
    for (const after of [next, retry]) {
      const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
      t.hold("key-1", turn);
      await callOf(t, "key-1", "read_thread");
      t.release("key-1");
      t.hold("key-1", after);
      await callOf(t, "key-1", "propose_task", prepared);
      expect(decisions).toEqual([
        expect.objectContaining({
          decision: expect.objectContaining({ goal: proposal.goal }),
        }),
      ]);
    }
  });

  test("an earlier try's turn held again without a release reads anew", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    t.hold("key-1", {
      turn_id: turn.turn_id,
      lease_id: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
    });
    await callOf(t, "key-1", "propose_task", prepared);
    expect(decisions).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({ goal: proposal.goal }),
      }),
    ]);
  });

  test("its title is the goal's first line, read or not", async () => {
    const titled = { ...prepared, title: " Nightly build\n failure " };
    for (const [read, goal] of [
      [true, `Nightly build failure\n\n${handed}`],
      [false, `Nightly build failure\n\n${proposal.goal}`],
    ] as const) {
      const { t, decisions } = tools(() =>
        read ? { outcome: "read", text: "{}" } : unread(),
      );
      t.hold("key-1", turn);
      await callOf(t, "key-1", "read_thread");
      await callOf(t, "key-1", "propose_task", titled);
      expect(decisions).toEqual([
        {
          turn,
          decision: {
            tool: "propose_task",
            ...proposal,
            goal,
            evidence: prepared.evidence,
          },
        },
      ]);
    }
  });

  test("past what a task is given, nothing is sent and the model is told what to shorten", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    const long = "x".repeat(TASK_INTERPRETATION_TEXT_MAX - 10);
    const refused = await callOf(t, "key-1", "propose_task", {
      ...prepared,
      plan: long,
    });
    expect(errorOf(refused)).toMatchObject({
      next: "fix_call",
      message: expect.stringContaining("`title`, `grounds` and `plan`"),
    });
    expect(refused.text).not.toContain(long);
    expect(decisions).toEqual([]);
    // Shortened, it goes in the same turn.
    expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
      false,
    );
    expect(decisions).toHaveLength(1);
  });

  test("grounds or a plan not of text is refused by name, never sent", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    const answer = await callOf(t, "key-1", "propose_task", {
      ...prepared,
      plan: ["step"],
    });
    expectWrong(answer, "plan");
    expect(decisions).toEqual([]);
  });

  test("a read that threw grounds nothing, so the task gets its goal alone", async () => {
    const { t, decisions } = tools(() => {
      throw new Error("503 with a body that quotes a request");
    });
    t.hold("key-1", turn);
    expect((await callOf(t, "key-1", "read_thread")).isError).toBe(true);
    expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
      false,
    );
    expect(decisions).toEqual([
      {
        turn,
        decision: {
          tool: "propose_task",
          ...proposal,
          evidence: prepared.evidence,
        },
      },
    ]);
  });

  test("a read answered turn_not_held grounds nothing, so the task gets its goal alone", async () => {
    const { t, decisions } = tools(() => ({ outcome: "turn_not_held" }));
    t.hold("key-1", turn);
    expect((await callOf(t, "key-1", "read_thread")).isError).toBe(true);
    expect((await callOf(t, "key-1", "propose_task", prepared)).isError).toBe(
      false,
    );
    expect(decisions).toEqual([
      {
        turn,
        decision: {
          tool: "propose_task",
          ...proposal,
          evidence: prepared.evidence,
        },
      },
    ]);
  });

  test("after a read, a body of blank space is refused with grounds and a plan beside it, and nothing is sent", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    const answer = await callOf(t, "key-1", "propose_task", {
      ...prepared,
      body: " \n ",
    });
    expect(answer.isError).toBe(true);
    expect(decisions).toEqual([]);
    expect(t.decision("key-1")).toBeUndefined();
  });

  test("a goal, grounds and plan of exactly what a task is given are sent, and one character more is not", async () => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "read_thread");
    // Three parts and the two blank-line joins between them.
    const room = TASK_INTERPRETATION_TEXT_MAX - (1 + 1 + 4);
    const input = (plan: string) => ({
      ...prepared,
      goal: "g",
      grounds: "r",
      plan,
    });
    const over = await callOf(
      t,
      "key-1",
      "propose_task",
      input("x".repeat(room + 1)),
    );
    expect(over.isError).toBe(true);
    expect(over.text).toContain(
      `${TASK_INTERPRETATION_TEXT_MAX + 1} characters`,
    );
    expect(decisions).toEqual([]);
    const exact = "x".repeat(room);
    expect(
      (await callOf(t, "key-1", "propose_task", input(exact))).isError,
    ).toBe(false);
    expect(decisions).toEqual([
      expect.objectContaining({
        decision: expect.objectContaining({ goal: `g\n\nr\n\n${exact}` }),
      }),
    ]);
  });
});

describe("a proposal's words on its card", () => {
  const proposal = {
    goal: "find why the nightly build fails",
    done_when: "the cause is named in this thread",
    reason: "two people reported the same failure",
  };
  const two =
    "밤 빌드가 이번 주에 두 번 실패해서, 원인을 찾아보면 어떨까 합니다. v1.4.2 이후의 기록부터 보겠습니다.";

  test.each([
    ["a third sentence", `${two} 끝나면 이 스레드에 적겠습니다.`],
    ["a plan under them", `${two}\n1. 기록을 읽습니다`],
    ["a second line", "원인을 찾아보겠습니다\n기록부터 봅니다"],
    ["four questions", "失敗しますか？直しますか？調べますか？見ますか？"],
    ["more than the card takes", "가".repeat(PROPOSAL_BODY_MAX + 1)],
  ])(
    "%s is never posted: the model says it again, in the same turn",
    async (_, body) => {
      const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
      t.hold("key-1", turn);
      const refused = await callOf(t, "key-1", "propose_task", {
        ...proposal,
        body,
      });
      expectWrong(refused, "body");
      expect(refused.text).not.toContain(body);
      expect(decisions).toEqual([]);
      const said = await callOf(t, "key-1", "propose_task", {
        ...proposal,
        body: two,
      });
      expect(said.isError).toBe(false);
      expect(decisions).toEqual([
        { turn, decision: { tool: "propose_task", ...proposal, body: two } },
      ]);
    },
  );

  test.each([
    ["en", "The nightly build broke twice this week. Shall I look into why?"],
    [
      "ja",
      "夜間ビルドが今週二度失敗しました。原因を調べてもよろしいでしょうか。",
    ],
    [
      "quoted words",
      "「失敗します。」と報告がありました。原因を調べてもよろしいでしょうか？",
    ],
    [
      "a quoted question",
      '"왜 실패하나요?"라는 질문이 두 번 있었습니다. 원인을 찾아보겠습니다.',
    ],
    ["an ellipsis", "음… 빌드가 또 실패했습니다. 음... 찾아보면 어떨까요?"],
    [
      "short forms",
      "Acme Inc. hit this, e.g. in No. 12 and No. 14. Shall I look into why?",
    ],
    [
      "an address",
      "https://ci.example/?run=1 과 https://ci.example/?run=2 가 실패했습니다. 원인을 찾아보겠습니다.",
    ],
  ])("two sentences are posted as they are: %s", async (_, body) => {
    const { t, decisions } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    await callOf(t, "key-1", "propose_task", { ...proposal, body });
    expect(decisions).toEqual([
      { turn, decision: { tool: "propose_task", ...proposal, body } },
    ]);
  });
});

describe("a session's channel read tools", () => {
  const channelCallOf = (
    t: ConversationTools,
    input: Record<string, unknown>,
  ) => {
    const tool = t
      .server("key-1", ["reply", "no_reply"], [], CHANNEL_READ_TOOL_VALUES)
      .tools.find((each) => each.name === "read_channel");
    if (tool === undefined) throw new Error("no read_channel");
    return tool.call(live, input);
  };

  test("are given only to a session started with them, and make it another server", () => {
    const { t } = tools(() => ({ outcome: "read", text: "{}" }));
    const given = t.server("key-1", ["reply"], [], CHANNEL_READ_TOOL_VALUES);
    const none = t.server("key-2", ["reply"]);
    expect(given.tools.map((tool) => tool.name).slice(3)).toEqual([
      "read_channel",
      "search_channels",
      "reply",
    ]);
    // Slack lets no one search from the web: a turn there is given the one.
    const web = t.server("key-3", ["reply"], [], ["read_channel"]);
    expect(web.tools.map((tool) => tool.name).slice(3)).toEqual([
      "read_channel",
      "reply",
    ]);
    expect(web.binding).not.toBe(given.binding);
    expect(none.tools.map((tool) => tool.name)).not.toContain("read_channel");
    expect(given.binding).not.toBe(none.binding);
  });

  test.each([
    {
      tool: "read_channel",
      needs: "channel",
      args: { channel: "support", days: 30, before: "1765000000.000100" },
    },
    {
      tool: "search_channels",
      needs: "query",
      args: { query: "refund rules", channel: "support" },
    },
  ] as const)(
    "the schema of $tool names what the contract takes, and nothing more",
    ({ tool, needs, args }) => {
      const schema = CHANNEL_READ_INPUT_SCHEMAS[tool] as {
        properties: Record<string, unknown>;
        required: string[];
      };
      expect(Object.keys(schema.properties).sort()).toEqual(
        Object.keys(args).sort(),
      );
      expect(schema.required).toEqual([needs]);
      const taken = (value: object) =>
        conversationChannelReadSchema.safeParse({ tool, args: value }).success;
      expect(taken(args)).toBe(true);
      expect(taken({ ...args, [needs]: undefined })).toBe(false);
      expect(taken({ ...args, limit: 5 })).toBe(false);
    },
  );

  test("a read is sent with its arguments, and one not of its shape is not", async () => {
    const { t, calls } = tools(() => ({ outcome: "read", text: "posts" }));
    t.hold("key-1", turn);
    expect(await channelCallOf(t, { channel: "support" })).toEqual({
      text: "posts",
      isError: false,
    });
    expectWrong(await channelCallOf(t, { channel: "" }), "channel");
    expect(calls).toEqual([
      { turn, tool: "read_channel", args: { channel: "support" } },
    ]);
  });

  test("[보안] a refusal says why, and of a channel it may not tell of, nothing of why", async () => {
    let reason = "not_found";
    const { t } = tools(
      () => ({ outcome: "refused", reason }) as unknown as Answer,
    );
    t.hold("key-1", turn);
    const said = async (next: string) => {
      reason = next;
      return errorOf(await channelCallOf(t, { channel: "support" }));
    };
    expect((await said("not_in_channel")).message).toContain("invite");
    expect((await said("not_found")).message).toContain(
      "That is all that can be told of it.",
    );
    expect((await said("private_elsewhere")).message).toContain(
      "whether there is such a channel is not said",
    );
    expect(await said("a_later_reason")).toMatchObject({
      code: "forbidden",
      reason: "withheld",
    });
    // The same reason of another tool is of what that one reads.
    expect((await said("unavailable")).code).toBe("channel_not_read");
    expect(errorOf(await callOf(t, "key-1", "read_thread")).code).toBe(
      "thread_not_read",
    );
  });

  test("its session is known to have asked until the turn lets it go, an answer refused or lost too", async () => {
    const { t } = tools(() => {
      throw new Error("no answer");
    });
    t.hold("key-1", turn);
    expect(t.askedOfChannel("key-1")).toBe(false);
    await channelCallOf(t, { channel: "support" });
    expect(t.askedOfChannel("key-1")).toBe(true);
    t.release("key-1");
    expect(t.askedOfChannel("key-1")).toBe(false);
  });
});

describe("[보안] a decision that copies a post a search found", () => {
  const found =
    "환불 규칙이 바뀌었습니다. 결제한 지 30일이 지나면 담당자가 승인해야 하고, 그 전에는 바로 처리합니다.";
  /** Tools whose search finds `found`, and whose other reads answer `other`. */
  function searched(other: unknown = {}) {
    const decisions: ConversationDecision[] = [];
    const t = new ConversationTools({
      readTool: async (_turn, call) => ({
        outcome: "read",
        text: JSON.stringify(
          call.tool === "search_channels"
            ? { read: "search", posts: [{ text: found, author: "U1" }] }
            : other,
        ),
      }),
      async decisionTool(_turn, decision) {
        decisions.push(decision);
        return { outcome: "accepted" };
      },
      followUpTool: async () => ({ outcome: "none_set" }),
      waitTool: async () => ({ outcome: "none_set" }),
      scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
      handoffTool: async () => ({ outcome: "turn_not_held" }),
    });
    const call = (name: string, input: Record<string, unknown>) => {
      const tool = t
        .server(
          "key-1",
          ALL.filter((tool) => tool !== "report_channel"),
          CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
          CHANNEL_READ_TOOL_VALUES,
        )
        .tools.find((each) => each.name === name);
      if (tool === undefined) throw new Error(`no tool ${name}`);
      return tool.call(live, input);
    };
    return { t, call, decisions };
  }
  const find = { query: "refund rules" };

  test("is sent back twice to be put in other words, and then an answer that says so stands in for it", async () => {
    const { t, call, decisions } = searched();
    t.hold("key-1", turn);
    await call("search_channels", find);
    const copy = { body: `찾았습니다: ${found}`, reason: "asked" };
    for (let time = 0; time < 2; time += 1) {
      const answer = await call("reply", copy);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain("in your own words");
      expect(answer.text).not.toContain(found.slice(0, 10));
    }
    expect(decisions).toEqual([]);
    expect((await call("reply", copy)).isError).toBe(false);
    const standIn: ConversationDecision = {
      tool: "reply",
      body: "search_copied",
      reason: "search_copied",
    };
    expect(decisions).toEqual([standIn]);
    // The turn's result reports the same, never the words refused.
    expect(t.decision("key-1")).toEqual(standIn);
  });

  test("put in other words after it was sent back, is taken as it is", async () => {
    const { t, call, decisions } = searched();
    t.hold("key-1", turn);
    await call("search_channels", find);
    await call("reply", { body: found, reason: "asked" });
    const own = {
      body: "30일이 지난 환불은 승인을 받습니다.",
      reason: "asked",
    };
    await call("reply", own);
    expect(decisions).toEqual([{ tool: "reply", ...own }]);
  });

  test("is sent back wherever the copy is: a task, a proposal, a routine, or the reason alone", async () => {
    const words = { goal: "g", done_when: "d", reason: "r" };
    const copies: [string, Record<string, unknown>][] = [
      ["spawn_task", { ...words, goal: found }],
      ["spawn_task", { ...words, done_when: found }],
      ["propose_task", { ...words, body: "b", plan: found }],
      [
        "propose_routine",
        {
          body: "b",
          name: "n",
          instructions: found,
          schedule: { kind: "daily", time: "09:00" },
          time_zone: "Asia/Seoul",
          reason: "r",
        },
      ],
      ["no_reply", { reason: found }],
    ];
    for (const [tool, input] of copies) {
      const { t, call, decisions } = searched();
      t.hold("key-1", turn);
      await call("search_channels", find);
      expect((await call(tool, input)).text).toContain("in your own words");
      await call(tool, input);
      await call(tool, input);
      expect(decisions).toEqual([
        tool === "no_reply"
          ? { tool: "no_reply", reason: "search_copied" }
          : { tool: "reply", body: "search_copied", reason: "search_copied" },
      ]);
    }
  });

  test("is no copy where the person wrote the words, or another read gave them", async () => {
    const reply = { body: found, reason: "asked" };
    const told = searched();
    told.t.hold("key-1", turn, [`이 글이 맞나요? ${found}`]);
    await told.call("search_channels", find);
    await told.call("reply", reply);
    expect(told.decisions).toEqual([{ tool: "reply", ...reply }]);

    for (const [tool, input] of [
      ["read_channel", { channel: "support" }],
      ["read_thread", {}],
      ["read_repository_file", { repository: "web", path: "refund.md" }],
    ] as const) {
      // Nested, and escaped as JSON escapes it.
      const { t, call, decisions } = searched({ posts: [{ text: found }] });
      t.hold("key-1", turn);
      await call("search_channels", find);
      await call(tool, input);
      await call("reply", reply);
      expect(decisions).toEqual([{ tool: "reply", ...reply }]);
    }
  });

  test("nothing a search found, nor a count of copies, is held past its turn", async () => {
    const { t, call, decisions } = searched();
    const reply = { body: found, reason: "asked" };
    t.hold("key-1", turn);
    await call("search_channels", find);
    await call("reply", reply);
    await call("reply", reply);
    t.release("key-1");
    t.hold("key-1", turn);
    await call("search_channels", find);
    expect((await call("reply", reply)).isError).toBe(true);
    t.release("key-1");
    t.hold("key-1", turn);
    await call("reply", reply);
    expect(decisions).toEqual([{ tool: "reply", ...reply }]);
  });
});

describe("[보안] a report of a channel that copies a post it read", () => {
  const read =
    "환불 규칙이 바뀌었습니다. 결제한 지 30일이 지나면 담당자가 승인해야 하고, 그 전에는 바로 처리합니다.";
  const own = {
    text: "환불 승인을 누가 하는지 묻는 글이 이어집니다.",
    posts: ["1766000000.000200"],
  };
  const copy = { text: read, posts: ["1766000000.000100"] };

  /** A session given the report's two tools and the channel read alone. */
  async function reading() {
    const decisions: ConversationDecision[] = [];
    const t = new ConversationTools({
      readTool: async () => ({
        outcome: "read",
        text: JSON.stringify({ read: "channel", posts: [{ text: read }] }),
      }),
      async decisionTool(_turn, decision) {
        decisions.push(decision);
        return { outcome: "accepted" };
      },
      followUpTool: async () => ({ outcome: "none_set" }),
      waitTool: async () => ({ outcome: "none_set" }),
      scheduledWorkTool: async () => ({ outcome: "turn_not_held" }),
      handoffTool: async () => ({ outcome: "turn_not_held" }),
    });
    const call = (name: string, input: Record<string, unknown>) => {
      const tool = t
        .server("key-1", CHANNEL_REPORT_DECISIONS, [], ["read_channel"])
        .tools.find((each) => each.name === name);
      if (tool === undefined) throw new Error(`no tool ${name}`);
      return tool.call(live, input);
    };
    t.hold("key-1", turn);
    await call("read_channel", { channel: "support" });
    const report = (findings: unknown[], reason = "asked") =>
      call("report_channel", { findings, reason });
    return { t, call, report, decisions };
  }

  test("is sent back twice, and then goes without the lines that copy", async () => {
    const { report, decisions } = await reading();
    for (let time = 0; time < 2; time += 1) {
      const answer = await report([copy, own]);
      expect(answer.isError).toBe(true);
      expect(answer.text).not.toContain(read.slice(0, 10));
    }
    expect(decisions).toEqual([]);
    await report([copy, own], read);
    expect(decisions).toEqual([
      { tool: "report_channel", findings: [own], reason: "search_copied" },
    ]);
  });

  test("with nothing but copies left, the turn stays quiet", async () => {
    const { t, report, decisions } = await reading();
    for (let time = 0; time < 3; time += 1) await report([copy]);
    const quiet: ConversationDecision = {
      tool: "no_reply",
      reason: "search_copied",
    };
    expect(decisions).toEqual([quiet]);
    expect(t.decision("key-1")).toEqual(quiet);
  });

  test("in its own words it is taken as it is", async () => {
    const { report, decisions } = await reading();
    await report([own]);
    expect(decisions).toEqual([
      { tool: "report_channel", findings: [own], reason: "asked" },
    ]);
  });
});

describe("a session's repository read tools", () => {
  const REPOSITORY_TOOLS = CONVERSATION_TURN_REPOSITORY_READ_TOOLS;
  const repositoryCallOf = (
    t: ConversationTools,
    name: string,
    input: Record<string, unknown> = {},
  ) => {
    const tool = t
      .server("key-1", ["reply", "no_reply", "propose_task"], REPOSITORY_TOOLS)
      .tools.find((each) => each.name === name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.call(live, input);
  };
  const sha = () => randomBytes(20).toString("hex");

  test("a session is given the repository read tools it was started with, after the read tools, each with its schema but list_repositories, and none it was not", () => {
    const { t } = tools(() => ({ outcome: "read", text: "{}" }));
    const decisions = ["reply", "no_reply", "propose_task"] as const;
    const all = t.server("key-1", decisions, REPOSITORY_TOOLS);
    expect(all.tools.map((tool) => tool.name)).toEqual([
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "list_repositories",
      "read_repository_tree",
      "read_repository_file",
      "read_pull_request",
      "read_pull_request_files",
      "read_ci_status",
      "read_ci_log",
      "reply",
      "no_reply",
      "propose_task",
    ]);
    expect(
      all.tools.map((tool) => (tool.inputSchema === undefined ? 0 : 1)),
    ).toEqual([1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const some = t.server("key-2", decisions, ["read_repository_file"]);
    expect(some.tools.map((tool) => tool.name)).toEqual([
      "read_thread",
      "read_channel_summary",
      "read_turns",
      "read_repository_file",
      "reply",
      "no_reply",
      "propose_task",
    ]);
    const none = t.server("key-3", decisions);
    expect(none.tools.map((tool) => tool.name)).not.toContain(
      "list_repositories",
    );
    // Sessions given other repository read tools are not the same server.
    expect(new Set([all.binding, some.binding, none.binding]).size).toBe(3);
    expect(none.binding).toBe(
      "conversation-tools-13:reply,no_reply,propose_task;;;;",
    );
  });

  test("a task is handed what the person said of how a change is made, and nothing they did not say", () => {
    for (const told of [
      "in the language of that message",
      "what the person asked for and nothing they did not",
      "name no commit, push, branch or pull request unless the person did",
      'such as a branch, "no pull request" or "push it straight away", goes in as they said it',
    ]) {
      expect(DECISION_TOOL_DESCRIPTIONS.spawn_task).toContain(told);
    }
    expect(DECISION_TOOL_DESCRIPTIONS.reply).toContain(
      "Never use it to say that you cannot see or reach something they ask about",
    );
  });

  test("a turn that reads a repository is told once that a proposal carries none of the code or log read", () => {
    expect(REPOSITORY_READ_INSTRUCTIONS).toContain(
      "never the code or log read",
    );
  });

  test("each repository read tool's schema names what the contract takes, and nothing more", () => {
    const samples: Record<string, unknown> = {
      repository: "billing",
      path: "src/retry.ts",
      from_line: 40,
      number: 12,
      pull_request_number: 12,
      commit_sha: sha(),
      page: 2,
      run_id: 9,
      job_id: 71,
      before_line: 300,
    };
    // read_ci_status takes one of its two keys, the contract's union.
    const ONE_OF: Partial<Record<string, string[]>> = {
      read_ci_status: ["pull_request_number", "commit_sha"],
    };
    for (const [tool, schema] of Object.entries(
      REPOSITORY_READ_INPUT_SCHEMAS,
    ) as [string, Record<string, unknown>][]) {
      const { properties, required } = schema as {
        properties: Record<string, unknown>;
        required: string[];
      };
      const all = Object.fromEntries(
        Object.keys(properties).map((field) => [field, samples[field]]),
      );
      const choices = ONE_OF[tool];
      for (const args of choices === undefined
        ? [all]
        : choices.map((kept) =>
            Object.fromEntries(
              Object.entries(all).filter(
                ([field]) => !choices.includes(field) || field === kept,
              ),
            ),
          )) {
        // Every field it names is the contract's.
        expect(
          conversationRepositoryReadSchema.parse({ tool, args }).args,
        ).toEqual(args as never);
        // One required field short is not.
        for (const field of required) {
          const { [field]: _, ...short } = args;
          expect(
            conversationRepositoryReadSchema.safeParse({ tool, args: short })
              .success,
          ).toBe(false);
        }
        // Nor is a field it does not name.
        expect(
          conversationRepositoryReadSchema.safeParse({
            tool,
            args: { ...args, branch: "main" },
          }).success,
        ).toBe(false);
      }
    }
    expect(
      conversationRepositoryReadSchema.parse({
        tool: "list_repositories",
        args: {},
      }),
    ).toEqual({ tool: "list_repositories", args: {} });
  });

  test("read_ci_status with both its keys, or neither, is refused by the contract and never sent", async () => {
    const { t, calls } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    for (const input of [
      { repository: "billing", pull_request_number: 12, commit_sha: sha() },
      { repository: "billing" },
    ]) {
      expect(
        conversationRepositoryReadSchema.safeParse({
          tool: "read_ci_status",
          args: input,
        }).success,
      ).toBe(false);
      const answer = await repositoryCallOf(t, "read_ci_status", input);
      expect(errorOf(answer).code).toBe("bad_request");
    }
    expect(calls).toEqual([]);
  });

  test("a repository read with an argument not of its shape is not sent, and is told the field at fault, never its value", async () => {
    const { t, calls } = tools(() => ({ outcome: "read", text: "{}" }));
    t.hold("key-1", turn);
    const climbing = "../../outside/the-repository";
    const answer = await repositoryCallOf(t, "read_repository_file", {
      repository: "billing",
      path: climbing,
    });
    expectWrong(answer, "path");
    expect(answer.text).not.toContain(climbing);
    const extra = await repositoryCallOf(t, "read_pull_request", {
      repository: "billing",
      number: 0,
    });
    expectWrong(extra, "number");
    expect(calls).toEqual([]);
  });

  test("a repository read is sent with its arguments for the held turn, and a refusal says why", async () => {
    let answer: Answer = { outcome: "read", text: '{"read":"file"}' };
    const { t, calls } = tools(() => answer);
    const args = { repository: "billing", path: "src/retry.ts", from_line: 40 };
    expect(
      (await repositoryCallOf(t, "read_repository_file", args)).isError,
    ).toBe(true);
    t.hold("key-1", turn);
    expect(await repositoryCallOf(t, "read_repository_file", args)).toEqual({
      text: '{"read":"file"}',
      isError: false,
    });
    expect(await repositoryCallOf(t, "list_repositories")).toEqual({
      text: '{"read":"file"}',
      isError: false,
    });
    expect(calls).toEqual([
      { turn, tool: "read_repository_file", args },
      { turn, tool: "list_repositories", args: {} },
    ]);
    answer = { outcome: "refused", reason: "private_repository" };
    expect(
      errorOf(await repositoryCallOf(t, "read_repository_file", args)).code,
    ).toBe("repository_not_public");
  });

  test("a repository read answered with data grounds a proposal's plan; a refused one does not", async () => {
    const proposal = {
      body: "The nightly build broke twice this week.",
      goal: "find why the nightly build fails",
      done_when: "the cause is named in this thread",
      reason: "the CI status shows the same failure twice",
      plan: "Plan: fix the retry wait in src/retry.ts.",
    };
    for (const [answer, handed] of [
      [{ outcome: "read", text: "{}" }, `${proposal.goal}\n\n${proposal.plan}`],
      [{ outcome: "refused", reason: "repository_not_allowed" }, proposal.goal],
    ] as const) {
      const { t, decisions } = tools(() => answer);
      t.hold("key-1", turn);
      await repositoryCallOf(t, "read_ci_status", {
        repository: "billing",
        pull_request_number: 12,
      });
      await repositoryCallOf(t, "propose_task", proposal);
      expect(decisions).toEqual([
        expect.objectContaining({
          decision: expect.objectContaining({ goal: handed }),
        }),
      ]);
    }
  });
});
