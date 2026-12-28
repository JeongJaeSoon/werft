import {
  CHANNEL_HISTORY_MAX_DAYS,
  CHANNEL_INTRODUCTION_PROPOSALS_MAX,
  CHANNEL_INTRODUCTION_TITLE_MAX,
  CHANNEL_REPORT_FINDINGS_MAX,
  CHANNEL_REPORT_POSTS_MAX,
  CHANNEL_REPORT_TEXT_MAX,
  CHANNEL_SEARCH_QUERY_MAX,
  type ChannelReadTool,
  CONVERSATION_PROPOSAL_EVIDENCE_MAX,
  CONVERSATION_PROPOSAL_TEXT_MAX,
  CONVERSATION_READ_TOOL_VALUES,
  CONVERSATION_TOOL_SERVER,
  CONVERSATION_TURN_REASON_MAX,
  CONVERSATION_TURN_TEXT_MAX,
  COPIED_TEXT_RUN,
  type ConversationDecision,
  type ConversationHandoffTool,
  type ConversationReadTool,
  type ConversationRuntimeTurn,
  type ConversationTurnDecision,
  conversationChannelReadSchema,
  conversationDecisionSchema,
  conversationReadKind,
  copiesMessage,
  PROPOSAL_BODY_MAX,
  proposalSaysTooMuch,
  ROUTINE_RESULTS_IN_VALUES,
  SCHEDULED_WORK_TOOL,
  SEARCH_COPIED_REASON,
  SESSION_TITLE_MAX_GRAPHEMES,
  SLACK_TS_PATTERN,
  scheduledWorkToolArgsSchema,
  TASK_INTERPRETATION_TEXT_MAX,
} from "@werft-ai/contracts";
import { agentError, wrongInputError } from "@werft-ai/contracts/agent-error";
import {
  CONVERSATION_WAIT_TOOL,
  conversationWaitToolArgsSchema,
} from "@werft-ai/contracts/conversation-waits";
import {
  FOLLOW_UP_TOOL,
  followUpToolArgsSchema,
} from "@werft-ai/contracts/follow-ups";
import {
  conversationRepositoryReadSchema,
  REPOSITORY_PATH_CHARS,
} from "@werft-ai/contracts/repository-reads";
import type { LocalTool, LocalToolServer } from "@werft-ai/runtime-core";
import {
  FOLLOW_UP_TOOL_DESCRIPTION,
  FOLLOW_UP_TOOL_INPUT_SCHEMA,
  followUpToolAnswer,
} from "./follow-up-tool.ts";
import {
  SCHEDULED_WORK_TOOL_DESCRIPTION,
  SCHEDULED_WORK_TOOL_INPUT_SCHEMA,
  scheduledWorkToolAnswer,
} from "./scheduled-work-tool.ts";
import { failed, refusedAnswer, type ToolAnswer } from "./tool-refusal.ts";
import type {
  ConversationActingTool,
  ConversationReadCall,
  ConversationRepositoryReadToolName,
  ConversationTurnSource,
} from "./turn-source.ts";
import {
  WAIT_TOOL_DESCRIPTION,
  WAIT_TOOL_INPUT_SCHEMA,
  waitToolAnswer,
} from "./wait-tool.ts";

/** What each read tool tells the model it is for. */
export const READ_TOOL_DESCRIPTIONS: Record<ConversationReadTool, string> = {
  read_thread:
    "Reads the Slack thread of this conversation's current topic, from its first message. Only this thread.",
  read_channel_summary:
    "Reads the summary of this conversation's channel, as the agents in it keep it.",
  read_turns:
    "Lists this conversation's recent ended turns: when, what was decided and why, and the answer given. Only this thread's in a channel another organization shares or is invited to.",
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

/** What each channel read tool tells the model it is for. */
export const CHANNEL_READ_TOOL_DESCRIPTIONS: Record<ChannelReadTool, string> = {
  read_channel:
    "Reads the posts of a channel of this workspace, this one or another, oldest first: only when the question needs what was said there. `channel` is its name, its id, or its link as a message carries it (<#C...>). `days` is how many days back to look; leave it out unless the person named a period. The answer says the period, and, when there are older posts in it, `earlier_before`: call again with it as `before` to read on. Replies inside threads are not in it. Where you read is added under your answer for you: write no such line yourself.",
  search_channels:
    "Searches the posts of this workspace's public channels, those you are not in too, the nearest first: for a question whose channel no one named, or one you are not in. `query` is what to look for, in the words a post would use. `channel` keeps to one channel, by its name, its id or its link. Read a channel you are in with read_channel first when you know which one it is, and search again only with a query that says something new. In all you write, your answer and a task's text alike, tell what you found in your own words: copy no part of a post, and give no link to one and no time of day of one. Where it was found is added under your answer for you: write no such line yourself.",
};

const ENDS_TURN =
  "Write `reason` in the language the thread is in: people read it in this conversation's record. It is this turn's one decision: call one decision tool once, then end the turn.";
const WITHIN_REACH =
  "The goal and the end must be ones a task can reach, as your instructions say of a task.";
/** What each decision tool tells the model it is for. */
export const DECISION_TOOL_DESCRIPTIONS: Record<
  ConversationTurnDecision,
  string
> = {
  reply: `Answers the person in this conversation with \`body\`, and says why in \`reason\`. ${ENDS_TURN}`,
  route_to_task: `Hands this message to one of the conversation's open tasks, by the \`id\` find_work gives for one that \`takes_messages\`, and says why. ${ENDS_TURN}`,
  spawn_task: `Starts a new task for this conversation: its \`goal\`, what \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it works in: its \`id\` as list_repositories gives it, or its owner/name without that tool. Start it also when you do not know whether it can reach what the person asks for: it finds out. It ends with its answer in its thread. The person's message goes with it as they wrote it. Write no answer: the server tells the thread whether the task started. Says why in \`reason\`. ${ENDS_TURN}`,
  no_reply: `Stays quiet: nothing is said, and \`reason\` says why. ${ENDS_TURN}`,
  propose_routine: `Drafts the routine the person asked for: a task the agent does again on a schedule. Use it only when they asked for something to happen at set times. \`name\` is a short title, \`instructions\` what each run does, in the language the thread is in, written so a run with no one watching can do it, \`schedule\` when it runs (\`kind\` is once, daily, weekdays, weekly, monthly or every_hours; \`time\` is HH:MM on the 24-hour clock; once and every_hours take \`date\` YYYY-MM-DD, weekly takes \`days\` 0 for Sunday to 6, monthly takes \`day\`, every_hours takes \`hours\`, at least 1), \`time_zone\` the IANA name (such as Asia/Seoul) their times are in, only when the thread says it, and \`run_token_max\` only when they named a most tokens each run may use. \`results_in\` is where the person said each run's result goes: \`thread\` for this thread, \`channel\` for a new thread in this channel each run, and \`unsaid\` when they did not say, never your guess: the answer then tells you where it goes, and you call again with that. Do not guess the time zone or ask for it first: left out, it is the one of the person's own profile, and the draft shows it. Give \`sources\` only when they asked you to look around or keep an eye on places and propose what is worth doing, or to be told only if something there needs work ("tell me if anything needs fixing"), not to do a set task or report every time: the places each run reads, \`code\`, \`issues\` (pull requests too) or \`ci\` with a \`repository\` by its owner/name, or without one when the thread does not say which, \`connector\` with a workspace MCP \`server\` by its name. Such a routine only reads and proposes in the channel, never in this thread, and its \`instructions\` say what is worth proposing: leave \`sources\` out when they want each run's result told to them here, whatever it finds. With \`sources\`, \`results_in\` is \`channel\`. Do not ask which repository, first or beside another question: with only one to use, it is taken and the draft shows it. Your own past tasks are \`past_tasks\`. If they did not say what to look at at all, reply to ask. \`body\` is what the thread is told above the draft: what the routine will do, with nothing of how the draft is made and no button named, as the draft has its own. When \`body\` says where results go, it is the place \`results_in\` names and no other: with \`channel\`, never that they come in this thread. It starts nothing: the routine runs only once a person starts it. Says why in \`reason\`. ${ENDS_TURN}`,
  propose_task: `Proposes a task nobody asked for, in this thread. Read first, then propose once: the thread, the channel summary, earlier turns and your own work with find_work. \`body\` is what the thread is told: what you suggest and why, in one or two sentences on one line, at most ${PROPOSAL_BODY_MAX} characters, said politely and formally to a person who may start it, in the language the thread is in, as plain text with no **, ## or code fence. \`goal\` and \`done_when\` draft the task, which alone gets them: instructions, how it ends and what it will not do go there, never in \`body\`. ${WITHIN_REACH} \`changes\` is whether the task would change files, GitHub or another service, false when it only reads and answers: the post adds a line saying which, and that it goes on in this thread, so say neither in \`body\`. When it is not the agent's usual one, \`repository\` is where it would work: its \`id\` as list_repositories gives it, never a guess. \`grounds\` says what you read that the task rests on, and \`plan\` the steps it would take: both go to the task after its \`goal\`, and only when this turn read something; none of it is posted, so repeat none of it in \`body\`. It starts nothing: the task starts only if a person presses Start on the proposal. \`evidence\` lists the \`ts\` of the messages it rests on, as read_thread gave them. The server posts nothing when this thread already has an open proposal or open work. Says why in \`reason\`. ${ENDS_TURN}`,
  introduce: `Introduces you, once, in the channel a person just brought you into. \`body\` is what the channel is told, by your own name, in the language this turn asks for and fitted to what the channel is about, and \`proposals\` are 1 to ${CHANNEL_INTRODUCTION_PROPOSALS_MAX} tasks you could take on there, each with a short \`title\` and its \`goal\`, which the channel sees too, in the same language, \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it would work in. ${WITHIN_REACH} Offer only what fits your role, your instructions and the tools you have; when nothing does, call no_reply instead. Write \`title\` and \`goal\` as the name of a piece of work, not as a sentence, with no period at the end: in Korean end \`goal\` in "-기" ("링크가 열리는지 확인하고 결과 정리하기"), in Japanese in a plain verb ("リンクが開くか確認し、結果をまとめる"), in English start it with a verb ("Check that the links open and sum up the results"). Do not call the people here "the user". \`body\` stays in polite full sentences. Slack shows the post as plain text: use no **, ## or code fence. It starts nothing: a task starts only if a person starts it. Says why in \`reason\`. ${ENDS_TURN}`,
  report_channel: `Reports what you read of the channel this turn was given. \`findings\` are up to ${CHANNEL_REPORT_FINDINGS_MAX} things that may be worth a task, each with \`text\`, a sentence or two in your own words that copies no part of a post, and \`posts\`, the \`ts\` of the 1 to ${CHANNEL_REPORT_POSTS_MAX} posts it rests on, as read_channel gave them. When there is none, call no_reply instead. Says why in \`reason\`. ${ENDS_TURN}`,
};

/**
 * What propose_task takes past its decision: the runtime folds them into the
 * task's goal, so the control host is sent the decision as every release
 * knows it.
 */
export const PROPOSAL_FOLDED_FIELDS = ["grounds", "plan"] as const;

/**
 * A proposal as it is sent: its body alone on the card, its grounds and plan
 * after its goal, where only the task gets them; those two only when the turn
 * read something, so that no plan is handed on that rests on nothing read. A
 * body too long for the card is not cut but refused, so the model says it
 * shorter. The rest of an input not of the decision's shape is left for its
 * parse to name the field at fault.
 */
function foldProposal(
  input: Record<string, unknown>,
  read: boolean,
): { decision: Record<string, unknown> } | { wrong: ToolAnswer } {
  const { grounds, plan, ...decision } = input;
  const said = [grounds, plan];
  for (const [index, part] of said.entries()) {
    if (part !== undefined && typeof part !== "string") {
      const field = PROPOSAL_FOLDED_FIELDS[index] ?? "input";
      return { wrong: wrongField(field, "it is not text") };
    }
  }
  const { body, goal } = decision;
  if (typeof body === "string" && proposalSaysTooMuch(body.trim())) {
    return {
      wrong: wrongField(
        "body",
        `it is all the thread is shown, one or two sentences on one line of at most ${PROPOSAL_BODY_MAX} characters. The rest goes in \`grounds\`, \`plan\` or \`goal\``,
      ),
    };
  }
  if (!read || typeof goal !== "string" || goal.trim() === "") {
    return { decision };
  }
  const handed = [goal, ...said]
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n\n");
  return handed.length > TASK_INTERPRETATION_TEXT_MAX
    ? {
        wrong: wrongField(
          "goal",
          `with \`grounds\` and \`plan\` it comes to ${handed.length} characters, past the ${TASK_INTERPRETATION_TEXT_MAX} a task is given`,
        ),
      }
    : { decision: { ...decision, goal: handed } };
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
      body: text(PROPOSAL_BODY_MAX),
      goal: text(TASK_INTERPRETATION_TEXT_MAX),
      done_when: text(TASK_INTERPRETATION_TEXT_MAX),
      changes: { type: "boolean" },
    },
    {
      repository: text(128),
      grounds: text(TASK_INTERPRETATION_TEXT_MAX),
      plan: text(TASK_INTERPRETATION_TEXT_MAX),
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
      results_in: { type: "string", enum: [...ROUTINE_RESULTS_IN_VALUES] },
    },
    {
      time_zone: text(128),
      run_token_max: { type: "integer", minimum: 1 },
      sources: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["code", "issues", "ci", "connector"],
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
  report_channel: takes({
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: text(CHANNEL_REPORT_TEXT_MAX),
          posts: {
            type: "array",
            items: { type: "string", pattern: SLACK_TS_PATTERN.source },
            minItems: 1,
            maxItems: CHANNEL_REPORT_POSTS_MAX,
          },
        },
        required: ["text", "posts"],
        additionalProperties: false,
      },
      minItems: 1,
      maxItems: CHANNEL_REPORT_FINDINGS_MAX,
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

/**
 * What each channel read tool takes, as the engine is told; the contract's
 * conversationChannelReadSchema judges it.
 */
export const CHANNEL_READ_INPUT_SCHEMAS: Record<
  ChannelReadTool,
  Record<string, unknown>
> = {
  read_channel: {
    type: "object",
    properties: {
      channel: text(255),
      days: { type: "integer", minimum: 1, maximum: CHANNEL_HISTORY_MAX_DAYS },
      before: { type: "string", pattern: SLACK_TS_PATTERN.source },
    },
    required: ["channel"],
    additionalProperties: false,
  },
  search_channels: {
    type: "object",
    properties: { query: text(CHANNEL_SEARCH_QUERY_MAX), channel: text(255) },
    required: ["query"],
    additionalProperties: false,
  },
};

type HeldTurn = Pick<ConversationRuntimeTurn, "turn_id" | "lease_id">;

const wrongField = (field: string, message: string): ToolAnswer =>
  failed(wrongInputError([{ path: [field], message }]));

/** Words sent back for the model to write itself: never the post it copied. */
const copied = (field: string, post: string): ToolAnswer =>
  wrongField(
    field,
    `it copies ${COPIED_TEXT_RUN} characters or more in a row of a post ${post}. It is taken in your own words, with no part of a post as it was written`,
  );
const FOUND = "search_channels found";

const noTurn = (): ToolAnswer => failed(agentError("NO_TURN_YET"));

/** A call whose answer did not come, and what the same call again does. */
const unanswered = (
  again: string,
  next?: "retry_later" | "check_first",
): ToolAnswer =>
  failed(
    agentError("CALL_UNANSWERED", {
      ...(next === undefined ? {} : { next }),
      fill: { again },
    }),
  );

// How often a turn is asked to say in its own words what a search found.
const COPY_REWRITES = 2;

/** Every string of a JSON value, a line each; a text not JSON, as it is. */
function wordsOf(json: string): string {
  const words: string[] = [];
  try {
    JSON.parse(json, (_key, value) => {
      if (typeof value === "string") words.push(value);
      return value;
    });
  } catch {
    return json;
  }
  return words.join("\n");
}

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
  // The sessions whose running turn asked to read a channel's posts.
  private readonly channelAsked = new Set<string>();
  // The sessions that report of a channel: no post they read may be copied.
  private readonly reporting = new Set<string>();
  // By session, while a turn holds it: the posts it may copy no part of, all
  // else its engine was told, and how many decisions copied one of those posts.
  private readonly told = new Map<
    string,
    { found: string[]; said: string[]; copies: number }
  >();

  constructor(
    private readonly source: Pick<
      ConversationTurnSource,
      | "readTool"
      | "decisionTool"
      | "followUpTool"
      | "waitTool"
      | "scheduledWorkTool"
      | "handoffTool"
    >,
  ) {}

  /**
   * `said`: what the session's engine was told so far, by this turn and those
   * before it. What the turn reads joins it, but for what a search finds.
   */
  hold(key: string, turn: HeldTurn, said: string[] = []): void {
    this.held.set(key, { turn_id: turn.turn_id, lease_id: turn.lease_id });
    this.told.set(key, { found: [], said, copies: 0 });
    this.decided.delete(key);
    this.readFor.delete(turn.turn_id);
  }

  release(key: string): void {
    const turn = this.held.get(key);
    if (turn !== undefined) this.readFor.delete(turn.turn_id);
    this.held.delete(key);
    this.told.delete(key);
    this.decided.delete(key);
    this.channelAsked.delete(key);
    this.reporting.delete(key);
  }

  /**
   * Whether the running turn on `key` asked for a channel's posts, answered
   * or not: an answer still on its way may yet reach the engine.
   */
  askedOfChannel(key: string): boolean {
    return this.channelAsked.has(key);
  }

  /** The decision the running turn on `key` made; undefined for none. */
  decision(key: string): ConversationDecision | undefined {
    return this.decided.get(key);
  }

  /**
   * The tool server a session started on `key` gives its engine: the read
   * tools, the repository and channel read tools it was started with, those it
   * acts with, those that hand work on, as the control host words them, then
   * its decision tools.
   */
  server(
    key: string,
    decisions: readonly ConversationTurnDecision[],
    repositoryReads: readonly ConversationRepositoryReadToolName[] = [],
    channelReads: readonly ChannelReadTool[] = [],
    acting: readonly ConversationActingTool[] = [],
    handoffs: readonly ConversationHandoffTool[] = [],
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
      call: (signal, input) =>
        this.readWith(
          key,
          conversationRepositoryReadSchema,
          tool,
          input,
          signal,
        ),
    }));
    const channels: LocalTool[] = channelReads.map((tool) => ({
      name: tool,
      description: CHANNEL_READ_TOOL_DESCRIPTIONS[tool],
      inputSchema: CHANNEL_READ_INPUT_SCHEMAS[tool],
      call: (signal, input) => {
        this.channelAsked.add(key);
        if (decisions.includes("report_channel")) this.reporting.add(key);
        return this.readWith(
          key,
          conversationChannelReadSchema,
          tool,
          input,
          signal,
        );
      },
    }));
    const decides: LocalTool[] = decisions.map((tool) => ({
      name: tool,
      description: DECISION_TOOL_DESCRIPTIONS[tool],
      inputSchema: DECISION_INPUT_SCHEMAS[tool],
      call: (signal, input) => this.decideFor(key, tool, input, signal),
    }));
    const act: Record<ConversationActingTool, Omit<LocalTool, "name">> = {
      [FOLLOW_UP_TOOL]: {
        description: FOLLOW_UP_TOOL_DESCRIPTION,
        inputSchema: FOLLOW_UP_TOOL_INPUT_SCHEMA,
        call: (signal, input) => this.followUp(key, input, signal),
      },
      [CONVERSATION_WAIT_TOOL]: {
        description: WAIT_TOOL_DESCRIPTION,
        inputSchema: WAIT_TOOL_INPUT_SCHEMA,
        call: (signal, input) => this.wait(key, input, signal),
      },
      [SCHEDULED_WORK_TOOL]: {
        description: SCHEDULED_WORK_TOOL_DESCRIPTION,
        inputSchema: SCHEDULED_WORK_TOOL_INPUT_SCHEMA,
        call: (signal, input) => this.scheduledWork(key, input, signal),
      },
    };
    const acts: LocalTool[] = acting.map((name) => ({ name, ...act[name] }));
    const handing: LocalTool[] = handoffs.map(
      ({ name, description, input_schema: inputSchema }) => ({
        name,
        description,
        inputSchema,
        call: (signal, input) => this.handOn(key, name, input, signal),
      }),
    );
    return {
      name: CONVERSATION_TOOL_SERVER,
      binding: `${CONVERSATION_TOOL_SERVER}-tools-11:${decisions.join(",")};${repositoryReads.join(",")};${channelReads.join(",")};${acting.join(",")};${handoffs.map(({ name }) => name).join(",")}`,
      tools: [
        ...reads,
        ...repositories,
        ...channels,
        ...acts,
        ...handing,
        ...decides,
      ],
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
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    return this.ask(turn, call, signal);
  }

  /**
   * A read with arguments, sent only in the contract's shape: else the control
   * host refuses the request whole, and the model would not learn why.
   */
  private readWith(
    key: string,
    schema:
      | typeof conversationRepositoryReadSchema
      | typeof conversationChannelReadSchema,
    tool: ConversationRepositoryReadToolName | ChannelReadTool,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const parsed = schema.safeParse({ tool, args: input });
    if (!parsed.success) {
      return Promise.resolve(
        failed(
          wrongInputError(
            parsed.error.issues.map(({ path, message }) => ({
              path: path.slice(1),
              message,
            })),
          ),
        ),
      );
    }
    return this.read(key, { tool, args: parsed.data.args }, signal);
  }

  private async followUp(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    const parsed = followUpToolArgsSchema.safeParse(input);
    if (!parsed.success) return failed(wrongInputError(parsed.error.issues));
    const args = parsed.data;
    const told = this.told.get(key);
    // As a wait's note: it outlives the turn, and people see it.
    if (
      args.action === "set" &&
      told !== undefined &&
      copiesMessage(args.note, told.found, told.said)
    ) {
      return copied("note", FOUND);
    }
    try {
      return followUpToolAnswer(
        await this.source.followUpTool(turn, args, signal),
      );
    } catch {
      return unanswered("The same call again leaves one reminder set.");
    }
  }

  private async wait(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    const parsed = conversationWaitToolArgsSchema.safeParse(input);
    if (!parsed.success) return failed(wrongInputError(parsed.error.issues));
    const args = parsed.data;
    const told = this.told.get(key);
    // The note outlives the turn that was let search, and people see it.
    if (
      args.action === "wait" &&
      told !== undefined &&
      copiesMessage(args.note, told.found, told.said)
    ) {
      return copied("note", FOUND);
    }
    try {
      return waitToolAnswer(await this.source.waitTool(turn, args, signal));
    } catch {
      return unanswered("The same call again leaves one wait.");
    }
  }

  private async scheduledWork(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    const parsed = scheduledWorkToolArgsSchema.safeParse(input);
    if (!parsed.success) return failed(wrongInputError(parsed.error.issues));
    try {
      const answer = await this.source.scheduledWorkTool(
        turn,
        parsed.data,
        signal,
      );
      // A name read here may be said again: it is told where all may see it.
      if (answer.outcome === "listed") {
        this.told.get(key)?.said.push(wordsOf(answer.text));
      }
      return scheduledWorkToolAnswer(answer);
    } catch {
      return unanswered(
        "`action` `list` shows how it stands now.",
        "check_first",
      );
    }
  }

  /** Its arguments are the control host's to judge, but for one rule kept here. */
  private async handOn(
    key: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    const told = this.told.get(key);
    // Another agent reads it, which was let search nothing.
    if (
      told !== undefined &&
      copiesMessage(wordsOf(JSON.stringify(args)), told.found, told.said)
    ) {
      return copied("message", FOUND);
    }
    try {
      const answer = await this.source.handoffTool(
        turn,
        { tool, args },
        signal,
      );
      if (answer.outcome === "answered") {
        told?.said.push(answer.text);
        return { text: answer.text, isError: answer.is_error };
      }
      return refusedAnswer("handoff", answer);
    } catch {
      return unanswered(
        "What was done already is not done twice when the same words are sent again.",
      );
    }
  }

  private async ask(
    turn: HeldTurn,
    call: ConversationReadCall,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    let answer: Awaited<ReturnType<ConversationTurnSource["readTool"]>>;
    try {
      answer = await this.source.readTool(turn, call, signal);
    } catch {
      return unanswered("A read changes nothing.");
    }
    if (answer.outcome === "read") {
      // Kept only while the turn is held: a read that lands after it ended
      // grounds no later turn.
      for (const [key, each] of this.held) {
        if (each.turn_id !== turn.turn_id) continue;
        this.readFor.add(turn.turn_id);
        const told = this.told.get(key);
        if (
          call.tool === "search_channels" ||
          (call.tool === "read_channel" && this.reporting.has(key))
        ) {
          const { posts } = JSON.parse(answer.text) as {
            posts: { text: string }[];
          };
          told?.found.push(...posts.map((post) => post.text));
        } else told?.said.push(wordsOf(answer.text));
      }
      return { text: answer.text, isError: false };
    }
    return refusedAnswer(conversationReadKind(call.tool), answer);
  }

  private async decideFor(
    key: string,
    tool: ConversationTurnDecision,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const turn = this.held.get(key);
    if (turn === undefined) return noTurn();
    if (this.decided.has(key) || this.deciding.has(key)) {
      return failed(agentError("TURN_DECIDED"));
    }
    const sent =
      tool === "propose_task"
        ? foldProposal(input, this.readFor.has(turn.turn_id))
        : { decision: input };
    if ("wrong" in sent) return sent.wrong;
    const parsed = conversationDecisionSchema.safeParse({
      ...sent.decision,
      tool,
    });
    if (!parsed.success) return failed(wrongInputError(parsed.error.issues));
    let decision = parsed.data;
    const told = this.told.get(key);
    const copies = (said: string) =>
      told !== undefined && copiesMessage(said, told.found, told.said);
    if (told !== undefined && copies(wordsOf(JSON.stringify(decision)))) {
      told.copies += 1;
      if (told.copies <= COPY_REWRITES) {
        return copied(
          tool,
          this.reporting.has(key) ? "read_channel gave" : FOUND,
        );
      }
      const reason = SEARCH_COPIED_REASON;
      if (decision.tool === "report_channel") {
        // Those that copy nothing are still worth the run's while.
        const findings = decision.findings.filter(({ text }) => !copies(text));
        decision =
          findings.length > 0
            ? { ...decision, findings, reason }
            : { tool: "no_reply", reason };
      } else {
        decision =
          tool === "no_reply"
            ? { tool, reason }
            : { tool: "reply", reason, body: reason };
      }
    }
    let answer: Awaited<ReturnType<ConversationTurnSource["decisionTool"]>>;
    this.deciding.add(key);
    try {
      answer = await this.source.decisionTool(turn, decision, signal);
    } catch {
      return unanswered("A turn has one decision, however often it is sent.");
    } finally {
      this.deciding.delete(key);
    }
    if (answer.outcome === "accepted") {
      // Held only while the turn still is.
      if (this.held.get(key)?.turn_id === turn.turn_id) {
        this.decided.set(key, decision);
      }
      return {
        text: "Taken as this turn's decision. End the turn now, with no more tool calls.",
        isError: false,
      };
    }
    return refusedAnswer("decision", answer);
  }
}
