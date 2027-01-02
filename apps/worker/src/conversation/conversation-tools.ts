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
  conversationThreadPartSchema,
  copiesMessage,
  DECISION_WORDS,
  DECISION_ENDS_TURN as ENDS_TURN,
  PROPOSAL_BODY_MAX,
  PROPOSAL_TITLE_MAX,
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
  CONVERSATION_WAIT_INPUT_SCHEMA,
  CONVERSATION_WAIT_TOOL,
  readConversationWaitInput,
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
import { WAIT_TOOL_DESCRIPTION, waitToolAnswer } from "./wait-tool.ts";

/** What each read tool tells the model it is for. */
export const READ_TOOL_DESCRIPTIONS: Record<ConversationReadTool, string> = {
  read_thread:
    "Reads the Slack thread of this conversation's current topic, from its first message. Only this thread. A long post comes cut and says so: when the question needs the rest, read on with its `ts` as `post` and the character to start at as `from`. Each part says how far it goes and how long the post is; for its end, start near that.",
  read_channel_summary:
    "Reads the summary of this conversation's channel, as the agents in it keep it.",
  read_turns:
    "Lists this conversation's recent ended turns: when, what was decided and why, and the answer given. Only this thread's in a channel another organization shares or is invited to.",
};

/** What read_thread takes; the contract's conversationThreadPartSchema judges it. */
export const READ_THREAD_INPUT_SCHEMA = {
  type: "object",
  properties: {
    post: { type: "string", pattern: SLACK_TS_PATTERN.source },
    from: { type: "integer", minimum: 0 },
  },
};

/** What each repository read tool tells the model it is for. */
export const REPOSITORY_READ_TOOL_DESCRIPTIONS: Record<
  ConversationRepositoryReadToolName,
  string
> = {
  list_repositories:
    "Lists the repositories this agent may read: `id`, owner/name and default branch. The other reads, and a proposal's `repository`, take that id.",
  read_repository_tree:
    "Lists one level of a repository's default branch; no `path` is the root.",
  read_repository_file:
    "Reads lines of a file on a repository's default branch, `from_line` on. The answer says where the next window starts.",
  read_pull_request:
    "Reads a pull request by its `number`: title, state, head, base, how many files it changes, and description.",
  read_pull_request_files:
    "Lists the files a pull request changes, a `page` at a time. With `path`, as listed, reads that file's patch instead, `from_line` on.",
  read_ci_status:
    "Reads the checks and workflow runs of a pull request or of a commit, one of the two: how each stands, and a run's `run_id`.",
  read_ci_log:
    "Reads a workflow run's log from its end back, by the `run_id` read_ci_status gives: its failed job's, or `job_id`'s. The answer's `earlier_before_line`, as `before_line`, reads the lines before.",
};

/**
 * The platform's word to a session given repository read tools, beside its
 * other instructions: read for a plan, not for the work itself.
 */
export const REPOSITORY_READ_INSTRUCTIONS =
  "Before you propose, read only what the plan needs, narrowest first: the CI status, then the file a failure names. Leave wide reading to the task. If the turn runs short, propose with what you read and say what is missing. A proposal carries a summary and places, never the code or log read.";

/** What each channel read tool tells the model it is for. */
export const CHANNEL_READ_TOOL_DESCRIPTIONS: Record<ChannelReadTool, string> = {
  read_channel:
    "Reads the posts of this or another channel, oldest first and without replies inside threads, only when the question needs them. `channel` is its name, id or link (<#C...>), or `here` for the channel you are in: never ask for that one's name. Give `days` back only when the person named a period; the answer's `earlier_before`, as `before`, reads on. No number of posts can be asked for: when the person named one and you read another, say in your answer the period and how many posts you read. Where you read is added under your answer for you: write no such line.",
  search_channels:
    "Searches the posts of this workspace's public channels: for a question whose channel no one named, or one you are not in. `query` is in the words a post would use; `channel` keeps to one. In all you write, an answer and a task alike, tell what you found in your own words: copy no part of a post, and give no link to one and no time of day of one. Where it was found is added under your answer for you.",
};

const WITHIN_REACH =
  "The goal and the end must be ones a task can reach, as your instructions say of a task.";
/** What each decision tool tells the model it is for. */
export const DECISION_TOOL_DESCRIPTIONS: Record<
  ConversationTurnDecision,
  string
> = {
  ...DECISION_WORDS,
  propose_routine: `Drafts the routine the person asked for: a task the agent does again on a schedule, which runs only once a person starts the draft. Use it only when they asked for something to happen at set times. \`instructions\`, in the thread's language, say what each run does so that it can be done with no one watching. In \`schedule\`, \`time\` is on the 24-hour clock; once and every_hours take \`date\`, weekly \`days\` (0 is Sunday), monthly \`day\`, every_hours \`hours\`. Give \`time_zone\`, an IANA name, only when the thread says it, and \`run_token_max\` only when they named one: do not guess or ask for the zone, the draft shows the one of the person's profile. \`results_in\` is where the person said each run's result goes: \`thread\`, \`channel\` for a new thread in this channel each run, or \`unsaid\` when they did not say, never your guess: the answer then tells you where it goes, and you call again with that. Give \`sources\` only when they asked you to look around or keep an eye on places and propose what is worth doing, or to be told only if something there needs work ("tell me if anything needs fixing"), not to do a set task or report every time: \`code\`, \`issues\` (pull requests too) or \`ci\`, with a \`repository\` by its owner/name when the thread says which; \`connector\` with a workspace MCP \`server\`; your own \`past_tasks\`; or \`channel\` for a Slack channel they want watched, with \`channel\` as they wrote it, or none for this one. Name every channel they do, though none is watched from the start: the draft says who picks it where, so say neither in \`body\`. Such a routine only reads and proposes in the channel: \`results_in\` is \`channel\`, and \`instructions\` say what is worth proposing. Do not ask which repository: the draft shows it. If they did not say what to look at at all, reply to ask. \`body\` is what the thread is told above the draft: what the routine will do and, if it says where results go, the place \`results_in\` names. Name no button in it, nor how the draft is made. ${ENDS_TURN}`,
  propose_task: `Proposes a task nobody asked for, in this thread: it starts only if a person presses Start. Read first, then propose once: the thread, the channel summary, earlier turns and your own work with find_work. \`body\` is all the thread is told: what you suggest and why, politely and formally, in one or two sentences of plain text on one line, at most ${PROPOSAL_BODY_MAX} characters, in the thread's language. \`goal\` and \`done_when\` draft the task, which alone gets them: instructions, how it ends and what it will not do go there. \`title\` names the task in the thread's language, on one line of at most ${PROPOSAL_TITLE_MAX} characters, as the name of a piece of work and not a sentence, with no period: a list of proposals shows it alone, above the \`goal\`. ${WITHIN_REACH} \`changes\` is whether it would change files, GitHub or another service: the post says which, and that it goes on in this thread, so leave both out of \`body\`. \`repository\`, when it is not the agent's usual one, is its \`id\` as list_repositories gives it, never a guess. \`grounds\` says what you read that the task rests on, and \`plan\` its steps, only when this turn read something: the task gets both, and none of it is posted. \`evidence\` lists the \`ts\` of the messages it rests on, as read_thread gave them. Nothing is posted when this thread already has an open proposal or open work. ${ENDS_TURN}`,
  introduce: `Introduces you, once, in the channel a person just brought you into. \`body\` is what the channel is told, by your own name, in the language this turn asks for and fitted to what the channel is about, and \`proposals\` are 1 to ${CHANNEL_INTRODUCTION_PROPOSALS_MAX} tasks you could take on there, each with a short \`title\` and its \`goal\`, which the channel sees too, in the same language, \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it would work in. ${WITHIN_REACH} Offer only what fits your role, your instructions and the tools you have; when nothing does, call no_reply instead. Write \`title\` and \`goal\` as the name of a piece of work, not as a sentence, with no period at the end: in Korean end \`goal\` in "-기" ("링크가 열리는지 확인하고 결과 정리하기"), in Japanese in a plain verb ("リンクが開くか確認し、結果をまとめる"), in English start it with a verb ("Check that the links open and sum up the results"). Do not call the people here "the user". \`body\` stays in polite full sentences. Slack shows the post as plain text: use no **, ## or code fence. It starts nothing: a task starts only if a person starts it. ${ENDS_TURN}`,
  report_channel: `Reports what you read of the channel this turn was given. \`findings\` are up to ${CHANNEL_REPORT_FINDINGS_MAX} things that may be worth a task, each with \`text\`, a sentence or two in your own words that copies no part of a post, and \`posts\`, the \`ts\` of the 1 to ${CHANNEL_REPORT_POSTS_MAX} posts it rests on, as read_channel gave them. When there is none, call no_reply instead. ${ENDS_TURN}`,
};

/**
 * What propose_task takes past its decision: the runtime folds them into the
 * task's goal, so the control host is sent the decision as every release
 * knows it.
 */
export const PROPOSAL_FOLDED_FIELDS = ["title", "grounds", "plan"] as const;

/**
 * A proposal as it is sent: its body alone on the card, its title as the
 * goal's first line, which names it in a list, and its grounds and plan after
 * the goal, where only the task gets them; those two only when the turn read
 * something, so that no plan is handed on that rests on nothing read. A body
 * too long for the card is not cut but refused, so the model says it shorter.
 * The rest of an input not of the decision's shape is left for its parse to
 * name the field at fault.
 */
function foldProposal(
  input: Record<string, unknown>,
  read: boolean,
): { decision: Record<string, unknown> } | { wrong: ToolAnswer } {
  const { title, grounds, plan, ...decision } = input;
  for (const field of PROPOSAL_FOLDED_FIELDS) {
    if (input[field] !== undefined && typeof input[field] !== "string") {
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
  if (typeof goal !== "string" || goal.trim() === "") return { decision };
  const handed = [
    typeof title === "string" ? title.replace(/\s+/g, " ") : undefined,
    goal,
    ...(read ? [grounds, plan] : []),
  ]
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n\n");
  return handed.length > TASK_INTERPRETATION_TEXT_MAX
    ? {
        wrong: wrongField(
          "goal",
          `with \`title\`, \`grounds\` and \`plan\` it comes to ${handed.length} characters, past the ${TASK_INTERPRETATION_TEXT_MAX} a task is given`,
        ),
      }
    : { decision: { ...decision, goal: handed } };
}

// Every request carries these whole, so they say only what a model goes by:
// the contract judges a call, and refuses an empty text or an unknown field.
const text = (maxLength: number) => ({ type: "string", maxLength });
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
      title: text(PROPOSAL_TITLE_MAX),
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
              enum: [
                "code",
                "issues",
                "ci",
                "connector",
                "past_tasks",
                "channel",
              ],
            },
            repository: text(128),
            server: text(128),
            channel: text(128),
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

/** spawn_task in a turn whose unclear task its person starts from a draft. */
export const DRAFTING_SPAWN_TASK = {
  description: `${DECISION_TOOL_DESCRIPTIONS.spawn_task} The task gets the person's own message, not what was said before it. When that message alone does not say what to do ("go ahead with that"), set \`unclear\`: nothing starts yet, the person is shown \`goal\` and then \`done_when\` as a draft, which they start as it is or change first, and the task gets that text alone. Write both then in the person's language as full sentences that say all the task needs. Leave \`unclear\` out when the message itself says what to do: do not make them confirm what they just said.`,
  inputSchema: takes(
    {
      goal: text(TASK_INTERPRETATION_TEXT_MAX),
      done_when: text(TASK_INTERPRETATION_TEXT_MAX),
    },
    { repository: text(128), unclear: { type: "boolean" } },
  ),
};

/** reply in a turn whose question calls whoever asked for the work. */
export const CALLING_REPLY = {
  description: `${DECISION_TOOL_DESCRIPTIONS.reply} When \`body\` asks the person something you must know before you can do what they asked, set \`needs_answer\`: they are called to it, so do not write their name or an @ yourself. Leave it out of every other answer: one that does what they asked, also when it ends in an offer or in words such as "let me know if you need anything else".`,
  inputSchema: takes(
    { body: text(CONVERSATION_TURN_TEXT_MAX) },
    { needs_answer: { type: "boolean" } },
  ),
};

const repositoryArgs = (
  fields: Record<string, unknown>,
  required: readonly string[],
) => ({
  type: "object",
  properties: { repository: text(128), ...fields },
  required: ["repository", ...required],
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
  },
  search_channels: {
    type: "object",
    properties: { query: text(CHANNEL_SEARCH_QUERY_MAX), channel: text(255) },
    required: ["query"],
  },
};

type HeldTurn = Pick<
  ConversationRuntimeTurn,
  "turn_id" | "lease_id" | "answer_expected"
>;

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

// Words a model fills `reason` with that say no reason, without their spaces
// and marks.
const FILLER_REASONS = new Set(
  "placeholder reason noreason noreply none null na nil todo tbd test string text empty undefined 이유 이유없음 없음 해당없음 무응답 답하지않음 理由 理由なし なし 該当なし 返信なし 返信しない".split(
    " ",
  ),
);
const saysNoReason = (reason: string) => {
  const words = reason.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return words.length < 2 || FILLER_REASONS.has(words);
};
// From this length on, what was written outside a decision tool is an answer
// and not a remark that none is needed.
const DRAFT_CHARS = 200;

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
  // By session, while a turn with a person waiting holds it: what its engine
  // wrote outside its tools, whether it was asked again for its decision, and
  // whether it left the person unanswered all the same.
  private readonly waitedOn = new Map<
    string,
    { draft: string; askedAgain: boolean; unanswered: boolean }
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
    if (turn.answer_expected) {
      this.waitedOn.set(key, {
        draft: "",
        askedAgain: false,
        unanswered: false,
      });
    }
    this.decided.delete(key);
    this.readFor.delete(turn.turn_id);
  }

  release(key: string): void {
    const turn = this.held.get(key);
    if (turn !== undefined) this.readFor.delete(turn.turn_id);
    this.held.delete(key);
    this.told.delete(key);
    this.waitedOn.delete(key);
    this.decided.delete(key);
    this.channelAsked.delete(key);
    this.reporting.delete(key);
  }

  /** The engine of `key` wrote `text` outside its tools: it reaches nobody. */
  wrote(key: string, text: string): void {
    const waited = this.waitedOn.get(key);
    if (waited !== undefined) waited.draft += text;
  }

  /**
   * Whether the running turn on `key` may be asked again for its decision,
   * which it is once; of a turn no person waits on, always.
   */
  askAgain(key: string): boolean {
    const waited = this.waitedOn.get(key);
    if (waited === undefined) return true;
    if (waited.askedAgain) {
      waited.unanswered = true;
      return false;
    }
    waited.askedAgain = true;
    return true;
  }

  /** Whether the running turn on `key`, asked again, left its person waiting. */
  unanswered(key: string): boolean {
    return this.waitedOn.get(key)?.unanswered === true;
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
    /** spawn_task takes `unclear`, and says what it does. */
    draftsUnclear = false,
    /** reply takes `needs_answer`, and says what it does. */
    callsAsker = false,
  ): LocalToolServer {
    const reads: LocalTool[] = CONVERSATION_READ_TOOL_VALUES.map((tool) => ({
      name: tool,
      description: READ_TOOL_DESCRIPTIONS[tool],
      ...(tool === "read_thread"
        ? {
            inputSchema: READ_THREAD_INPUT_SCHEMA,
            call: (signal, input) => this.readThread(key, input, signal),
          }
        : { call: (signal) => this.read(key, { tool }, signal) }),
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
      ...(draftsUnclear && tool === "spawn_task"
        ? DRAFTING_SPAWN_TASK
        : callsAsker && tool === "reply"
          ? CALLING_REPLY
          : {
              description: DECISION_TOOL_DESCRIPTIONS[tool],
              inputSchema: DECISION_INPUT_SCHEMAS[tool],
            }),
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
        inputSchema: CONVERSATION_WAIT_INPUT_SCHEMA,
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
      binding: `${CONVERSATION_TOOL_SERVER}-tools-13:${decisions.join(",")};${repositoryReads.join(",")};${channelReads.join(",")};${acting.join(",")};${handoffs.map(({ name }) => name).join(",")}${draftsUnclear ? ";unclear" : ""}${callsAsker ? ";calls" : ""}`,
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

  private readThread(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<ToolAnswer> {
    const tool = "read_thread";
    if (Object.keys(input).length === 0)
      return this.read(key, { tool }, signal);
    const parsed = conversationThreadPartSchema.safeParse({
      from: 0,
      ...input,
    });
    return parsed.success
      ? this.read(key, { tool, args: parsed.data }, signal)
      : Promise.resolve(failed(wrongInputError(parsed.error.issues)));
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
    const parsed = readConversationWaitInput(input);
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
    const waited = this.waitedOn.get(key);
    if (
      waited !== undefined &&
      tool === "no_reply" &&
      (saysNoReason(decision.reason) ||
        waited.draft.trim().length >= (waited.askedAgain ? DRAFT_CHARS : 1))
    ) {
      return this.askAgain(key)
        ? failed(agentError("ANSWER_EXPECTED"))
        : { text: "The turn ends here.", isError: false };
    }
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
