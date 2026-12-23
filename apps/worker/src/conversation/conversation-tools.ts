import {
  CHANNEL_INTRODUCTION_PROPOSALS_MAX,
  CHANNEL_INTRODUCTION_TITLE_MAX,
  CONVERSATION_PROPOSAL_EVIDENCE_MAX,
  CONVERSATION_PROPOSAL_TEXT_MAX,
  CONVERSATION_READ_TOOL_VALUES,
  CONVERSATION_TOOL_SERVER,
  CONVERSATION_TURN_REASON_MAX,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationDecision,
  type ConversationDecisionToolRefusal,
  type ConversationReadTool,
  type ConversationRuntimeTurn,
  type ConversationTurnDecision,
  conversationDecisionSchema,
  SESSION_TITLE_MAX_GRAPHEMES,
  SLACK_TS_PATTERN,
  TASK_INTERPRETATION_TEXT_MAX,
} from "@werft-ai/contracts";
import {
  conversationRepositoryReadSchema,
  REPOSITORY_PATH_CHARS,
} from "@werft-ai/contracts/repository-reads";
import type { LocalTool, LocalToolServer } from "@werft-ai/runtime-core";
import type {
  ConversationReadCall,
  ConversationRepositoryReadToolName,
  ConversationTurnSource,
} from "./turn-source.ts";

/** What each read tool tells the model it is for. */
export const READ_TOOL_DESCRIPTIONS: Record<ConversationReadTool, string> = {
  read_thread:
    "Reads the Slack thread of this conversation's current topic, from its first message. Only this thread.",
  read_channel_summary:
    "Reads the summary of this conversation's channel, as the agents in it keep it. Refused in a channel another organization shares or is invited to.",
  read_turns:
    "Lists this conversation's recent ended turns: when, what was decided and why, and the answer given. Only this thread's in a channel another organization shares or is invited to.",
  list_open_tasks:
    "Lists this conversation's tasks that have not ended: their id, name, status and start.",
  read_task_progress:
    "Reads the task of this topic's own thread, ended or not: its status and its last steps (what it said, the tools it called, how its turns ended). Only that thread's task; null when it has none. It reads only: it changes nothing in the task and sends it nothing.",
};

// What was read goes into this turn's plan, never into what the channel sees.
const SUMMARY_ONLY =
  "A proposal carries a summary and places, never the code or log read.";
/** What each repository read tool tells the model it is for. */
export const REPOSITORY_READ_TOOL_DESCRIPTIONS: Record<
  ConversationRepositoryReadToolName,
  string
> = {
  list_repositories: `Lists the repositories this agent may read: each one's \`id\`, owner/name and default branch. The other repository reads, and a proposal's \`repository\`, take that id. ${SUMMARY_ONLY}`,
  read_repository_tree: `Lists one level of a repository's default branch: each entry's name, type and size. \`path\` is the folder; none is the root. ${SUMMARY_ONLY}`,
  read_repository_file: `Reads a window of a file's lines on a repository's default branch, from \`from_line\` (none is the first). The answer says the file's line count and where the next window starts: ask again from there to read on. A file too large or not of text gives its type and size alone. ${SUMMARY_ONLY}`,
  read_pull_request: `Reads a pull request of a repository by its \`number\`: its title, state, head, base, how many files it changes, and its description. ${SUMMARY_ONLY}`,
  read_pull_request_files: `Lists the files a repository's pull request \`number\` changes, a \`page\` at a time (none is the first; the answer names the next): each one's name, its old name if renamed, status and lines added and removed. With \`path\`, a file's name as listed, reads a window of that file's patch from \`from_line\` instead. ${SUMMARY_ONLY}`,
  read_ci_status: `Reads the checks and workflow runs of a repository's pull request, by \`pull_request_number\`, or of a commit, by \`commit_sha\`: one of the two, never both. Each run's name, status, conclusion and link, and a workflow run's \`run_id\`. ${SUMMARY_ONLY}`,
  read_ci_log: `Reads a workflow run's log from its end back, by the \`run_id\` read_ci_status gives: its failed job's, or the job \`job_id\` names. The answer says the job, the run's failed jobs, and \`earlier_before_line\`: pass it as \`before_line\` to read the lines before. A run with no failed job lists its jobs instead. ${SUMMARY_ONLY}`,
};

/**
 * The platform's word to a session given repository read tools, beside its
 * other instructions: read for a plan, not for the work itself.
 */
export const REPOSITORY_READ_INSTRUCTIONS =
  "Before you propose, read only what the plan needs, narrowest first: the CI status, then the file a failure names. Leave wide reading to the task. If the turn runs short, propose with what you read and say what you did not see.";

const ENDS_TURN =
  "It is this turn's one decision: call one decision tool once, then end the turn.";
/** What each decision tool tells the model it is for. */
export const DECISION_TOOL_DESCRIPTIONS: Record<
  ConversationTurnDecision,
  string
> = {
  reply: `Answers the person in this conversation with \`body\`, and says why in \`reason\`. ${ENDS_TURN}`,
  route_to_task: `Hands this message to one of the conversation's open tasks, by the \`task_id\` list_open_tasks gives, and says why. ${ENDS_TURN}`,
  spawn_task: `Starts a new task for this conversation: its \`goal\`, what \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it works in: its \`id\` as list_repositories gives it, or its owner/name without that tool. The person's message goes with it as they wrote it. Write no answer: the server tells the thread whether the task started. Says why in \`reason\`. ${ENDS_TURN}`,
  no_reply: `Stays quiet: nothing is said, and \`reason\` says why. ${ENDS_TURN}`,
  propose_routine: `Drafts the routine the person asked for: a task the agent does again on a schedule. Use it only when they asked for something to happen at set times. \`name\` is a short title, \`instructions\` what each run does, written so a run with no one watching can do it, \`schedule\` when it runs (\`kind\` is once, daily, weekdays, weekly, monthly or every_hours; \`time\` is HH:MM on the 24-hour clock; once and every_hours take \`date\` YYYY-MM-DD, weekly takes \`days\` 0 for Sunday to 6, monthly takes \`day\`, every_hours takes \`hours\`, at least 1), \`time_zone\` the IANA name (such as Asia/Seoul) their times are in, and \`run_token_max\` only when they named a most tokens each run may use. Never guess the time zone: if the thread does not say it, reply to ask instead. Give \`sources\` only when they asked you to look around or keep an eye on places and propose what is worth doing, not to do a set task: the places each run reads, \`code\`, \`issues\` (pull requests too) or \`ci\` with a \`repository\` by its owner/name, \`past_tasks\` for your own past work, \`connector\` with a workspace MCP \`server\` by its name. Such a routine only reads and proposes in the channel, and its \`instructions\` say what is worth proposing. If they did not say which places, reply to ask. \`body\` is what the thread is told above the draft. It starts nothing: the routine runs only once someone presses Start on the draft. Refused with bad_schedule, the zone is not known or the schedule never runs from now: reply to ask the person again. Says why in \`reason\`. ${ENDS_TURN}`,
  propose_task: `Proposes a task nobody asked for, in this thread. Read first, then propose once: the thread, the channel summary, earlier turns and open tasks. \`body\` is what the thread is told: what you suggest and why, in one or two sentences, said politely to a person who may start it (in Korean, 합니다체). \`goal\` and \`done_when\` draft the task, which alone gets them: instructions, how it ends and what it will not do go there, never in \`body\`. \`changes\` is whether the task would change files, GitHub or another service, false when it only reads and answers: the post adds a line saying which, and that it goes on in this thread, so say neither in \`body\`. When it is not the agent's usual one, \`repository\` is where it would work: its \`id\` as list_repositories gives it, never a guess. \`grounds\` says what you read that the task rests on, and \`plan\` the steps it would take. Slack shows the post as plain text, so write each one's heading as a line of its own words in the thread's language, and use no **, ## or code fence. Both are posted below \`body\`, in the same one message of at most ${CONVERSATION_PROPOSAL_TEXT_MAX} characters, and only when this turn read something: with nothing read, the proposal is posted alone, with no plan. It starts nothing: the task starts only if a person presses Start on the proposal. \`evidence\` lists the \`ts\` of the messages it rests on, as read_thread gave them. The server posts nothing when this thread already has an open proposal or open work. Says why in \`reason\`. ${ENDS_TURN}`,
  introduce: `Introduces you, once, in the channel a person just brought you into. \`body\` is what the channel is told, in its own language and fitted to what it is about, and \`proposals\` are 1 to ${CHANNEL_INTRODUCTION_PROPOSALS_MAX} tasks you could take on there, each with a short \`title\` line the channel sees, its \`goal\` and \`done_when\`, and, when it is not the agent's usual one, the \`repository\` it would work in. Offer only what fits your role, your instructions and the tools you have; when nothing does, call no_reply instead. Slack shows the post as plain text: use no **, ## or code fence. It starts nothing: a task starts only if a person starts it. Says why in \`reason\`. ${ENDS_TURN}`,
};

/** What the model does about a refusal it can mend. */
const REFUSAL_FIXES: Partial<
  Record<ConversationDecisionToolRefusal | "turn_not_held", string>
> = {
  unknown_repository:
    " `repository` names no repository this agent may use, or more than one. Call list_repositories for its id, or without that tool give its owner/name, or leave `repository` out, and call again. For one of a routine's `sources`, reply to ask which repository.",
  unknown_server:
    " `server` names no workspace MCP server this agent has on. Reply to say so and ask which one, or call again without that place.",
  look_around_not_here:
    " A routine with `sources` is not started from this channel: another organization shares it or is invited to it, or you are no longer in it. Reply to say so.",
  sharing_unconfirmed:
    " Slack could not say whether another organization shares this channel, so a routine with `sources` is not started from it now. Reply to say that this could not be checked, and to ask again in a moment.",
};

/**
 * What propose_task takes past its decision: the runtime folds them into the
 * decision's body, so the control host is sent the decision as every release
 * knows it.
 */
export const PROPOSAL_FOLDED_FIELDS = ["grounds", "plan"] as const;

/**
 * A proposal's one post: its body, then its grounds and plan, a blank line
 * apart; those two only when the turn read something, so that no plan is
 * posted on nothing read. The rest of an input not of the decision's shape
 * is left for its parse to name the field at fault.
 */
function foldProposal(
  input: Record<string, unknown>,
  read: boolean,
):
  | { decision: Record<string, unknown> }
  | { notText: string }
  | { tooLong: number } {
  const { grounds, plan, ...decision } = input;
  const said = [grounds, plan];
  for (const [index, part] of said.entries()) {
    if (part !== undefined && typeof part !== "string") {
      return { notText: PROPOSAL_FOLDED_FIELDS[index] ?? "input" };
    }
  }
  const body = decision.body;
  if (!read || typeof body !== "string" || body.trim() === "") {
    return { decision };
  }
  const post = [body, ...said]
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n\n");
  return post.length > CONVERSATION_PROPOSAL_TEXT_MAX
    ? { tooLong: post.length }
    : { decision: { ...decision, body: post } };
}

const text = (maxLength: number) => ({
  type: "string",
  minLength: 1,
  maxLength,
});
const takes = (
  fields: Record<string, unknown>,
  optional: Record<string, unknown> = {},
) => ({
  type: "object",
  properties: {
    ...fields,
    ...optional,
    reason: text(CONVERSATION_TURN_REASON_MAX),
  },
  required: [...Object.keys(fields), "reason"],
  additionalProperties: false,
});
/**
 * What each decision tool takes, as the engine is told: its decision in
 * conversationDecisionSchema, but the tool's name. That schema judges it.
 */
export const DECISION_INPUT_SCHEMAS: Record<
  ConversationTurnDecision,
  Record<string, unknown>
> = {
  reply: takes({ body: text(CONVERSATION_TURN_TEXT_MAX) }),
  route_to_task: takes({ task_id: { type: "string", format: "uuid" } }),
  spawn_task: takes(
    {
      goal: text(TASK_INTERPRETATION_TEXT_MAX),
      done_when: text(TASK_INTERPRETATION_TEXT_MAX),
    },
    { repository: text(128) },
  ),
  no_reply: takes({}),
  propose_task: takes(
    {
      body: text(CONVERSATION_PROPOSAL_TEXT_MAX),
      goal: text(TASK_INTERPRETATION_TEXT_MAX),
      done_when: text(TASK_INTERPRETATION_TEXT_MAX),
      changes: { type: "boolean" },
    },
    {
      repository: text(128),
      grounds: text(CONVERSATION_PROPOSAL_TEXT_MAX),
      plan: text(CONVERSATION_PROPOSAL_TEXT_MAX),
      evidence: {
        type: "array",
        items: { type: "string", pattern: SLACK_TS_PATTERN.source },
        maxItems: CONVERSATION_PROPOSAL_EVIDENCE_MAX,
      },
    },
  ),
  // One object for every kind of schedule: the contract judges which fields
  // each kind takes.
  propose_routine: takes(
    {
      body: text(CONVERSATION_PROPOSAL_TEXT_MAX),
      name: text(SESSION_TITLE_MAX_GRAPHEMES),
      instructions: text(TASK_INTERPRETATION_TEXT_MAX),
      schedule: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            enum: [
              "once",
              "daily",
              "weekdays",
              "weekly",
              "monthly",
              "every_hours",
            ],
          },
          time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
          date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          days: {
            type: "array",
            items: { type: "integer", minimum: 0, maximum: 6 },
            minItems: 1,
          },
          day: { type: "integer", minimum: 1, maximum: 31 },
          hours: { type: "integer", minimum: 1 },
        },
        required: ["kind", "time"],
        additionalProperties: false,
      },
      time_zone: text(128),
    },
    {
      run_token_max: { type: "integer", minimum: 1 },
      sources: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["code", "issues", "ci", "past_tasks", "connector"],
            },
            repository: text(128),
            server: text(128),
          },
          required: ["kind"],
          additionalProperties: false,
        },
        minItems: 1,
      },
    },
  ),
  introduce: takes({
    body: text(CONVERSATION_PROPOSAL_TEXT_MAX),
    proposals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: text(CHANNEL_INTRODUCTION_TITLE_MAX),
          goal: text(TASK_INTERPRETATION_TEXT_MAX),
          done_when: text(TASK_INTERPRETATION_TEXT_MAX),
          repository: text(128),
        },
        required: ["title", "goal", "done_when"],
        additionalProperties: false,
      },
      minItems: 1,
      maxItems: CHANNEL_INTRODUCTION_PROPOSALS_MAX,
    },
  }),
};

const repositoryArgs = (
  fields: Record<string, unknown>,
  required: readonly string[],
) => ({
  type: "object",
  properties: { repository: text(128), ...fields },
  required: ["repository", ...required],
  additionalProperties: false,
});
const line = { type: "integer", minimum: 1 };
/**
 * What each repository read tool that takes arguments takes, as the engine is
 * told; the contract's conversationRepositoryReadSchema judges it. An engine's
 * tool takes one object, so read_ci_status names both of its keys here and the
 * contract refuses both or neither. list_repositories takes nothing.
 */
export const REPOSITORY_READ_INPUT_SCHEMAS: Record<
  Exclude<ConversationRepositoryReadToolName, "list_repositories">,
  Record<string, unknown>
> = {
  read_repository_tree: repositoryArgs(
    { path: text(REPOSITORY_PATH_CHARS) },
    [],
  ),
  read_repository_file: repositoryArgs(
    { path: text(REPOSITORY_PATH_CHARS), from_line: line },
    ["path"],
  ),
  read_pull_request: repositoryArgs({ number: line }, ["number"]),
  read_pull_request_files: repositoryArgs(
    {
      number: line,
      page: line,
      path: text(REPOSITORY_PATH_CHARS),
      from_line: line,
    },
    ["number"],
  ),
  read_ci_status: repositoryArgs(
    {
      pull_request_number: line,
      commit_sha: { type: "string", pattern: "^[0-9a-f]{40}$" },
    },
    [],
  ),
  read_ci_log: repositoryArgs(
    { run_id: line, job_id: line, before_line: line },
    ["run_id"],
  ),
};

type HeldTurn = Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">;
type Answer = { text: string; isError: boolean };

/**
 * The tools of a topic session's engine: the read tools, and the decision
 * tools the session was started with. A session's tools carry its key and
 * nothing else; while a turn of its topic runs, a call goes to the control
 * host for that turn. A call while no turn holds the session is refused
 * here. The first decision the control host accepts is the turn's; it is
 * reported with the turn's result, and another is refused.
 */
export class ConversationTools {
  private readonly held = new Map<string, HeldTurn>();
  private readonly decided = new Map<string, ConversationDecision>();
  // A decision call on its way: one beside it in the same message is refused.
  private readonly deciding = new Set<string>();
  // The held turns a read answered with data.
  private readonly readFor = new Set<string>();

  constructor(
    private readonly source: Pick<
      ConversationTurnSource,
      "readTool" | "decisionTool"
    >,
  ) {}

  hold(key: string, turn: HeldTurn): void {
    this.held.set(key, { turn_id: turn.turn_id, lease_id: turn.lease_id });
    this.decided.delete(key);
    this.readFor.delete(turn.turn_id);
  }

  release(key: string): void {
    const turn = this.held.get(key);
    if (turn !== undefined) this.readFor.delete(turn.turn_id);
    this.held.delete(key);
    this.decided.delete(key);
  }

  /** The decision the running turn on `key` made; undefined for none. */
  decision(key: string): ConversationDecision | undefined {
    return this.decided.get(key);
  }

  /**
   * The tool server a session started on `key` gives its engine: the read
   * tools, the repository read tools it was started with, then its decision
   * tools.
   */
  server(
    key: string,
    decisions: readonly ConversationTurnDecision[],
    repositoryReads: readonly ConversationRepositoryReadToolName[] = [],
  ): LocalToolServer {
    const reads: LocalTool[] = CONVERSATION_READ_TOOL_VALUES.map((tool) => ({
      name: tool,
      description: READ_TOOL_DESCRIPTIONS[tool],
      call: (signal) => this.read(key, { tool }, signal),
    }));
    const repositories: LocalTool[] = repositoryReads.map((tool) => ({
      name: tool,
      description: REPOSITORY_READ_TOOL_DESCRIPTIONS[tool],
      ...(tool === "list_repositories"
        ? {}
        : { inputSchema: REPOSITORY_READ_INPUT_SCHEMAS[tool] }),
      call: (signal, input) => this.readRepository(key, tool, input, signal),
    }));
    const decides: LocalTool[] = decisions.map((tool) => ({
      name: tool,
      description: DECISION_TOOL_DESCRIPTIONS[tool],
      inputSchema: DECISION_INPUT_SCHEMAS[tool],
      call: (signal, input) => this.decideFor(key, tool, input, signal),
    }));
    return {
      name: CONVERSATION_TOOL_SERVER,
      binding: `${CONVERSATION_TOOL_SERVER}-tools-6:${decisions.join(",")};${repositoryReads.join(",")}`,
      tools: [...reads, ...repositories, ...decides],
    };
  }

  /**
   * What `tool` reads for `turn`, asked of the control host as the engine's
   * own call is, under the turn's lease and on its counts; null when it was
   * refused or did not arrive.
   */
  async readNow(
    turn: HeldTurn,
    tool: ConversationReadTool,
    signal: AbortSignal,
  ): Promise<string | null> {
    const answer = await this.ask(turn, { tool }, signal);
    return answer.isError ? null : answer.text;
  }

  private async read(
    key: string,
    call: ConversationReadCall,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    return this.ask(turn, call, signal);
  }

  /**
   * A repository read, sent only in the contract's shape: else the control
   * host refuses the request whole, and the model would not learn why.
   */
  private readRepository(
    key: string,
    tool: ConversationRepositoryReadToolName,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const parsed = conversationRepositoryReadSchema.safeParse({
      tool,
      args: input,
    });
    if (!parsed.success) {
      // The fields at fault, never what was in them.
      const fields = [
        ...new Set(
          parsed.error.issues
            .map((issue) => issue.path.slice(1).join("."))
            .filter((field) => field !== ""),
        ),
      ].join(", ");
      return Promise.resolve({
        text: `Not a valid ${tool} call (${fields || "input"}); call it again with what it takes.`,
        isError: true,
      });
    }
    return this.read(key, { tool, args: parsed.data.args }, signal);
  }

  private async ask(
    turn: HeldTurn,
    call: ConversationReadCall,
    signal: AbortSignal,
  ): Promise<Answer> {
    let answer: Awaited<ReturnType<ConversationTurnSource["readTool"]>>;
    try {
      answer = await this.source.readTool(turn, call, signal);
    } catch {
      return {
        text: "The read did not arrive; go on without it.",
        isError: true,
      };
    }
    if (answer.outcome === "read") {
      // Kept only while the turn is held: a read that lands after it ended
      // grounds no later turn.
      if ([...this.held.values()].some((each) => each.turn_id === turn.turn_id))
        this.readFor.add(turn.turn_id);
      return { text: answer.text, isError: false };
    }
    const reason =
      answer.outcome === "refused" ? answer.reason : "turn_not_held";
    return {
      text: `Refused (${reason}); go on with what else this turn has.`,
      isError: true,
    };
  }

  private async decideFor(
    key: string,
    tool: ConversationTurnDecision,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    if (this.decided.has(key) || this.deciding.has(key)) {
      return {
        text: "This turn has its decision already: end the turn now.",
        isError: true,
      };
    }
    const sent =
      tool === "propose_task"
        ? foldProposal(input, this.readFor.has(turn.turn_id))
        : { decision: input };
    // The fields at fault, never what was in them.
    const invalid = (fields: string): Answer => ({
      text: `Not a valid ${tool} call (${fields || "input"}); call it again with what it takes.`,
      isError: true,
    });
    if ("notText" in sent) return invalid(sent.notText);
    if ("tooLong" in sent) {
      return {
        text: `Not sent: body, grounds and plan come to ${sent.tooLong} characters together, past the ${CONVERSATION_PROPOSAL_TEXT_MAX} of one post. Shorten grounds and plan and call propose_task again.`,
        isError: true,
      };
    }
    const parsed = conversationDecisionSchema.safeParse({
      ...sent.decision,
      tool,
    });
    if (!parsed.success) {
      return invalid(
        [
          ...new Set(parsed.error.issues.map((issue) => issue.path.join("."))),
        ].join(", "),
      );
    }
    let answer: Awaited<ReturnType<ConversationTurnSource["decisionTool"]>>;
    this.deciding.add(key);
    try {
      answer = await this.source.decisionTool(turn, parsed.data, signal);
    } catch {
      return {
        text: "The decision did not arrive; call it again.",
        isError: true,
      };
    } finally {
      this.deciding.delete(key);
    }
    if (answer.outcome === "accepted") {
      // Held only while the turn still is.
      if (this.held.get(key)?.turn_id === turn.turn_id) {
        this.decided.set(key, parsed.data);
      }
      return {
        text: "Taken as this turn's decision. End the turn now, with no more tool calls.",
        isError: false,
      };
    }
    const reason =
      answer.outcome === "refused" ? answer.reason : "turn_not_held";
    const fix = REFUSAL_FIXES[reason] ?? "";
    return {
      text: `Refused (${reason}); this is not the turn's decision.${fix}`,
      isError: true,
    };
  }
}
