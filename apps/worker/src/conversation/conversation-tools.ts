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
  type ConversationDecisionToolRefusal,
  type ConversationHandoffTool,
  type ConversationReadTool,
  type ConversationRuntimeTurn,
  type ConversationTurnDecision,
  conversationChannelReadSchema,
  conversationDecisionSchema,
  copiesMessage,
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
    "Reads the summary of this conversation's channel, as the agents in it keep it. Refused in a channel another organization shares or is invited to.",
  read_turns:
    "Lists this conversation's recent ended turns: when, what was decided and why, and the answer given. Only this thread's in a channel another organization shares or is invited to.",
  list_open_tasks:
    "Lists this conversation's tasks that have not ended: their id, name, status and start, and, when given, the `link` people open it by and how its `pull_request` stands. When one already does what this message is about, propose and start nothing new: reply in one or two sentences that it is under way, or how far it got, with its `link`, and leave out its id and whatever people were already told, such as the cause. A `pull_request` of none means it opened none: if it changed anything, say that nobody outside the task can see or use the change yet, never that it is fixed.",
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

/** What each channel read tool tells the model it is for. */
export const CHANNEL_READ_TOOL_DESCRIPTIONS: Record<ChannelReadTool, string> = {
  read_channel:
    "Reads the posts of a channel of this workspace, this one or another, oldest first: only when the question needs what was said there. `channel` is its name, its id, or its link as a message carries it (<#C...>). `days` is how many days back to look; leave it out unless the person named a period. The answer says the period, and, when there are older posts in it, `earlier_before`: call again with it as `before` to read on. Replies inside threads are not in it. Where you read is added under your answer for you: write no such line yourself.",
  search_channels:
    "Searches the posts of this workspace's public channels, those you are not in too, the nearest first: for a question whose channel no one named, or one you are not in. `query` is what to look for, in the words a post would use. `channel` keeps to one channel, by its name, its id or its link. Read a channel you are in with read_channel first when you know which one it is, and search again only with a query that says something new. In all you write, your answer and a task's text alike, tell what you found in your own words: copy no part of a post, and give no link to one and no time of day of one. Where it was found is added under your answer for you: write no such line yourself.",
};

/** What the model does about a channel read refused. */
const CHANNEL_READ_REFUSALS: Partial<Record<string, string>> = {
  not_found:
    "Refused (not_found). Tell the person that the channel cannot be found, and nothing more of it: not that it may be private, nor why.",
  private_elsewhere:
    "Refused (private_elsewhere). No public channel of that name can be read here. Tell the person that what is in other private channels is not dealt with in this place, and nothing more of it: not whether there is such a channel.",
  not_in_channel:
    "Refused (not_in_channel). You are not in that channel, so it was not read. Say so, and ask the person to invite you to it.",
  outsiders_here:
    "Refused (outsiders_here). A guest or someone of another organization is in this channel, or whether one is could not be told, so other channels are not read here. Say so.",
  channel_off:
    "Refused (channel_off). You are turned off in that channel, so it was not read. Say so.",
  external_shared_channel:
    "Refused (external_shared_channel). Another organization shares that channel, so it is not read. Say so.",
  sharing_unconfirmed:
    "Refused (sharing_unconfirmed). Whether another organization shares that channel could not be checked just now, so it was not read. Say so, and that they can ask again in a moment.",
  unavailable:
    "Refused (unavailable). The channel could not be read now. Say so if the answer needed it; do not try it again in this turn.",
  search_off:
    "Refused (search_off). Searching public channels is not open to this turn. Answer from the channels you are in; of one you are not in, ask the person to invite you to it.",
  search_call_again:
    "Refused (search_call_again). Slack lets you search only just after a person calls you, and not in this turn. Answer from the channels you are in, and say that you may not have found everything, and that they can call you again to have it searched. Do not search again in this turn.",
  search_rate_limited:
    "Refused (search_rate_limited). Slack's limit on searches was reached. Answer from what you found and from the channels you are in, and say that the limit kept you from finding everything. Do not search again in this turn.",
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
  reply: `Answers the person in this conversation with \`body\`, and says why in \`reason\`. Never use it to say that you cannot see or reach something they ask about, such as their calendar, their mail or a file: a task has tools that you do not see here, so start one with spawn_task. ${ENDS_TURN}`,
  route_to_task: `Hands this message to one of the conversation's open tasks, by the \`task_id\` list_open_tasks gives, and says why. ${ENDS_TURN}`,
  spawn_task: `Starts a new task for this conversation: its \`goal\`, what \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it works in: its \`id\` as list_repositories gives it, or its owner/name without that tool. Start it also when you do not know whether it can reach what the person asks for: it finds out. It ends with its answer in its thread. The person's message goes with it as they wrote it. Write \`goal\` and \`done_when\` in the language of that message, and say in them what the person asked for and nothing they did not: the task knows by itself how a change reaches the repository, so name no commit, push, branch or pull request unless the person did. What they did say of it, such as a branch, "no pull request" or "push it straight away", goes in as they said it. Write no answer: the server tells the thread whether the task started. Says why in \`reason\`. ${ENDS_TURN}`,
  no_reply: `Stays quiet: nothing is said, and \`reason\` says why. ${ENDS_TURN}`,
  propose_routine: `Drafts the routine the person asked for: a task the agent does again on a schedule. Use it only when they asked for something to happen at set times. \`name\` is a short title, \`instructions\` what each run does, in the language the thread is in, written so a run with no one watching can do it, \`schedule\` when it runs (\`kind\` is once, daily, weekdays, weekly, monthly or every_hours; \`time\` is HH:MM on the 24-hour clock; once and every_hours take \`date\` YYYY-MM-DD, weekly takes \`days\` 0 for Sunday to 6, monthly takes \`day\`, every_hours takes \`hours\`, at least 1), \`time_zone\` the IANA name (such as Asia/Seoul) their times are in, only when the thread says it, and \`run_token_max\` only when they named a most tokens each run may use. \`results_in\` is where the person said each run's result goes: \`thread\` for this thread, \`channel\` for a new thread in this channel each run, and \`unsaid\` when they did not say, never your guess: the answer then tells you where it goes, and you call again with that. Do not guess the time zone or ask for it first: left out, it is the one of the person's own profile, and the draft shows it. Give \`sources\` only when they asked you to look around or keep an eye on places and propose what is worth doing, or to be told only if something there needs work ("tell me if anything needs fixing"), not to do a set task or report every time: the places each run reads, \`code\`, \`issues\` (pull requests too) or \`ci\` with a \`repository\` by its owner/name, or without one when the thread does not say which, \`connector\` with a workspace MCP \`server\` by its name. Such a routine only reads and proposes in the channel, never in this thread, and its \`instructions\` say what is worth proposing: leave \`sources\` out when they want each run's result told to them here, whatever it finds. With \`sources\`, \`results_in\` is \`channel\`. Do not ask which repository, first or beside another question: with only one to use, it is taken and the draft shows it. The record of past tasks, your own included, cannot be looked at yet: say so in \`body\` when they named it with other places, and draft with those, or reply to say so when they named nothing else. If they did not say what to look at at all, reply to ask. \`body\` is what the thread is told above the draft: what the routine will do, with nothing of how the draft is made and no button named, as the draft has its own. When \`body\` says where results go, it is the place \`results_in\` names and no other: with \`channel\`, never that they come in this thread. It starts nothing: the routine runs only once a person starts it. Says why in \`reason\`. ${ENDS_TURN}`,
  propose_task: `Proposes a task nobody asked for, in this thread. Read first, then propose once: the thread, the channel summary, earlier turns and open tasks. \`body\` is what the thread is told: what you suggest and why, in one or two sentences on one line, at most ${PROPOSAL_BODY_MAX} characters, said politely and formally to a person who may start it, in the language the thread is in, as plain text with no **, ## or code fence. \`goal\` and \`done_when\` draft the task, which alone gets them: instructions, how it ends and what it will not do go there, never in \`body\`. \`title\` names the task on one line of at most ${PROPOSAL_TITLE_MAX} characters, in the language the thread is in, as the name of a piece of work and not a sentence, with no period: a list of proposals shows it alone, above the \`goal\`. ${WITHIN_REACH} \`changes\` is whether the task would change files, GitHub or another service, false when it only reads and answers: the post adds a line saying which, and that it goes on in this thread, so say neither in \`body\`. When it is not the agent's usual one, \`repository\` is where it would work: its \`id\` as list_repositories gives it, never a guess. \`grounds\` says what you read that the task rests on, and \`plan\` the steps it would take: both go to the task after its \`goal\`, and only when this turn read something; none of it is posted, so repeat none of it in \`body\`. It starts nothing: the task starts only if a person presses Start on the proposal. \`evidence\` lists the \`ts\` of the messages it rests on, as read_thread gave them. The server posts nothing when this thread already has an open proposal or open work. Says why in \`reason\`. ${ENDS_TURN}`,
  introduce: `Introduces you, once, in the channel a person just brought you into. \`body\` is what the channel is told, by your own name, in the language this turn asks for and fitted to what the channel is about, and \`proposals\` are 1 to ${CHANNEL_INTRODUCTION_PROPOSALS_MAX} tasks you could take on there, each with a short \`title\` and its \`goal\`, which the channel sees too, in the same language, \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it would work in. ${WITHIN_REACH} Offer only what fits your role, your instructions and the tools you have; when nothing does, call no_reply instead. Write \`title\` and \`goal\` as the name of a piece of work, not as a sentence, with no period at the end: in Korean end \`goal\` in "-기" ("링크가 열리는지 확인하고 결과 정리하기"), in Japanese in a plain verb ("リンクが開くか確認し、結果をまとめる"), in English start it with a verb ("Check that the links open and sum up the results"). Do not call the people here "the user". \`body\` stays in polite full sentences. Slack shows the post as plain text: use no **, ## or code fence. It starts nothing: a task starts only if a person starts it. Says why in \`reason\`. ${ENDS_TURN}`,
  report_channel: `Reports what you read of the channel this turn was given. \`findings\` are up to ${CHANNEL_REPORT_FINDINGS_MAX} things that may be worth a task, each with \`text\`, a sentence or two in your own words that copies no part of a post, and \`posts\`, the \`ts\` of the 1 to ${CHANNEL_REPORT_POSTS_MAX} posts it rests on, as read_channel gave them. When there is none, call no_reply instead. Says why in \`reason\`. ${ENDS_TURN}`,
};

/** What the model does about a refusal it can mend. */
const REFUSAL_FIXES: Partial<
  Record<ConversationDecisionToolRefusal | "turn_not_held", string>
> = {
  unknown_repository:
    " `repository` names no repository this agent may use, or more than one. Call list_repositories for its id, or without that tool give its owner/name, or leave `repository` out, and call again. For one of a routine's `sources`, reply to ask which repository.",
  bad_schedule:
    " The time zone is not known, or was left out and the person's profile gives none, or the schedule never runs from now. Reply to ask the person for what is missing.",
  unknown_server:
    " `server` names no workspace MCP server this agent has on. Reply to say so and ask which one, or call again without that place.",
  look_around_not_here:
    " A routine with `sources` is not started from this channel: another organization shares it or is invited to it, or you are no longer in it. Reply to say so.",
  sharing_unconfirmed:
    " Slack could not say whether another organization shares this channel, so a routine with `sources` is not started from it now. Reply to say that this could not be checked, and to ask again in a moment.",
  results_in_thread:
    " The person did not say where the results go, so they go to this thread. Call again with `results_in` `thread`; if `body` says where they go, it says this thread.",
  results_in_channel:
    " The person did not say where the results go, so each run's go to a new thread in this channel, not to this thread. Call again with `results_in` `channel`; if `body` says where they go, it says a new thread in this channel each run.",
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
):
  | { decision: Record<string, unknown> }
  | { notText: string }
  | { notSent: string } {
  const { title, grounds, plan, ...decision } = input;
  for (const field of PROPOSAL_FOLDED_FIELDS) {
    if (input[field] !== undefined && typeof input[field] !== "string") {
      return { notText: field };
    }
  }
  const { body, goal } = decision;
  if (typeof body === "string" && proposalSaysTooMuch(body.trim())) {
    return {
      notSent: `Not sent: \`body\` is all the thread is shown, and it must say what you suggest and why in one or two sentences on one line, of at most ${PROPOSAL_BODY_MAX} characters. Move the rest to \`grounds\`, \`plan\` or \`goal\` and call propose_task again.`,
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
        notSent: `Not sent: title, goal, grounds and plan come to ${handed.length} characters together, past the ${TASK_INTERPRETATION_TEXT_MAX} a task is given. Shorten them and call propose_task again.`,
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
type Answer = { text: string; isError: boolean };

/** A call the contract does not take: the fields at fault, never what was in them. */
const invalidCall = (
  tool: string,
  paths: readonly (readonly PropertyKey[])[],
): Answer => {
  const fields = paths.map((path) => path.join(".")).filter((at) => at !== "");
  return {
    text: `Not a valid ${tool} call (${[...new Set(fields)].join(", ") || "input"}); call it again with what it takes.`,
    isError: true,
  };
};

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
    conversationReads: readonly ConversationReadTool[] = CONVERSATION_READ_TOOL_VALUES,
    /** spawn_task takes `unclear`, and says what it does. */
    draftsUnclear = false,
  ): LocalToolServer {
    const reads: LocalTool[] = conversationReads.map((tool) => ({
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
      ...(draftsUnclear && tool === "spawn_task"
        ? DRAFTING_SPAWN_TASK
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
      binding: `${CONVERSATION_TOOL_SERVER}-tools-11:${decisions.join(",")};${repositoryReads.join(",")};${channelReads.join(",")};${acting.join(",")};${handoffs.map(({ name }) => name).join(",")}${draftsUnclear ? ";unclear" : ""}`,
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
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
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
  ): Promise<Answer> {
    const parsed = schema.safeParse({ tool, args: input });
    if (!parsed.success) {
      return Promise.resolve(
        invalidCall(
          tool,
          parsed.error.issues.map((issue) => issue.path.slice(1)),
        ),
      );
    }
    return this.read(key, { tool, args: parsed.data.args }, signal);
  }

  private async followUp(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    const parsed = followUpToolArgsSchema.safeParse(input);
    if (!parsed.success) {
      return invalidCall(
        FOLLOW_UP_TOOL,
        parsed.error.issues.map((issue) => issue.path),
      );
    }
    const args = parsed.data;
    const told = this.told.get(key);
    // As a wait's note: it outlives the turn, and people see it.
    if (
      args.action === "set" &&
      told !== undefined &&
      copiesMessage(args.note, told.found, told.said)
    ) {
      return {
        text: `Not set: \`note\` copies ${COPIED_TEXT_RUN} characters or more in a row of a post search_channels found. Write it in your own words and call ${FOLLOW_UP_TOOL} again.`,
        isError: true,
      };
    }
    try {
      return followUpToolAnswer(
        await this.source.followUpTool(turn, args, signal),
      );
    } catch {
      return {
        text: `The call did not arrive, so it may not be done; call ${FOLLOW_UP_TOOL} again.`,
        isError: true,
      };
    }
  }

  private async wait(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    const parsed = conversationWaitToolArgsSchema.safeParse(input);
    if (!parsed.success) {
      return invalidCall(
        CONVERSATION_WAIT_TOOL,
        parsed.error.issues.map((issue) => issue.path),
      );
    }
    const args = parsed.data;
    const told = this.told.get(key);
    // The note outlives the turn that was let search, and people see it.
    if (
      args.action === "wait" &&
      told !== undefined &&
      copiesMessage(args.note, told.found, told.said)
    ) {
      return {
        text: `Not waiting: \`note\` copies ${COPIED_TEXT_RUN} characters or more in a row of a post search_channels found. Write it in your own words and call ${CONVERSATION_WAIT_TOOL} again.`,
        isError: true,
      };
    }
    try {
      return waitToolAnswer(await this.source.waitTool(turn, args, signal));
    } catch {
      return {
        text: `The call did not arrive, so it may not be waiting; call ${CONVERSATION_WAIT_TOOL} again.`,
        isError: true,
      };
    }
  }

  private async scheduledWork(
    key: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    const parsed = scheduledWorkToolArgsSchema.safeParse(input);
    if (!parsed.success) {
      return invalidCall(
        SCHEDULED_WORK_TOOL,
        parsed.error.issues.map((issue) => issue.path),
      );
    }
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
      return {
        text: `The call did not arrive, so what it asked may or may not be done; call ${SCHEDULED_WORK_TOOL} with list to see.`,
        isError: true,
      };
    }
  }

  /** Its arguments are the control host's to judge, but for one rule kept here. */
  private async handOn(
    key: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const turn = this.held.get(key);
    if (turn === undefined) {
      return { text: "No turn is running in this session.", isError: true };
    }
    const told = this.told.get(key);
    // Another agent reads it, which was let search nothing.
    if (
      told !== undefined &&
      copiesMessage(wordsOf(JSON.stringify(args)), told.found, told.said)
    ) {
      return {
        text: `Not sent: it copies ${COPIED_TEXT_RUN} characters or more in a row of a post search_channels found. Say it in your own words and call ${tool} again.`,
        isError: true,
      };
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
      const reason =
        answer.outcome === "refused" ? answer.reason : "turn_not_held";
      return {
        text: `Refused (${reason}); go on with what else this turn has.`,
        isError: true,
      };
    } catch {
      return {
        text: `The answer did not arrive, so it may not be done. Call ${tool} again with the same words: what was done already is not done twice.`,
        isError: true,
      };
    }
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
    const reason =
      answer.outcome === "refused" ? answer.reason : "turn_not_held";
    return {
      text:
        (call.tool === "read_channel" || call.tool === "search_channels"
          ? CHANNEL_READ_REFUSALS[reason]
          : null) ?? `Refused (${reason}); go on with what else this turn has.`,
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
    if ("notText" in sent) return invalidCall(tool, [[sent.notText]]);
    if ("notSent" in sent) return { text: sent.notSent, isError: true };
    const parsed = conversationDecisionSchema.safeParse({
      ...sent.decision,
      tool,
    });
    if (!parsed.success) {
      return invalidCall(
        tool,
        parsed.error.issues.map((issue) => issue.path),
      );
    }
    let decision = parsed.data;
    const told = this.told.get(key);
    const copies = (said: string) =>
      told !== undefined && copiesMessage(said, told.found, told.said);
    if (told !== undefined && copies(wordsOf(JSON.stringify(decision)))) {
      told.copies += 1;
      if (told.copies <= COPY_REWRITES) {
        return {
          text: `Not sent: it copies ${COPIED_TEXT_RUN} characters or more in a row of a post ${this.reporting.has(key) ? "read_channel gave" : "search_channels found"}. Say what you found in your own words, with no part of a post as it was written, and call ${tool} again.`,
          isError: true,
        };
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
        this.decided.set(key, decision);
      }
      return {
        text: "Taken as this turn's decision. End the turn now, with no more tool calls.",
        isError: false,
      };
    }
    const reason =
      answer.outcome === "refused" ? answer.reason : "turn_not_held";
    const fix =
      (REFUSAL_FIXES as Partial<Record<string, string>>)[reason] ?? "";
    return {
      text: `Refused (${reason}); this is not the turn's decision.${fix}`,
      isError: true,
    };
  }
}
