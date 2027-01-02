/**
 * What an agent is told of a failure: the words, what it does next and who can
 * change it. Imports no package at run time: the egress proxy's image copies
 * this file and those `agent-error.ts` imports beside it.
 */
import type { AgentWhere } from "./agent-screens.ts";
import {
  CONSOLE_NAMES,
  CONSOLE_ROLES,
  type ConsoleNames,
} from "./console-menu.ts";

export const AGENT_NEXT_VALUES = [
  /** Change the call and make it again. */
  "fix_call",
  /** A person has to act; the call is not made again before that. */
  "ask_person",
  /** The same call can work later. */
  "retry_later",
  /** It may have happened: look before doing it again. */
  "check_first",
  /** Making the call again does not help. */
  "stop",
] as const;
export type AgentNext = (typeof AGENT_NEXT_VALUES)[number];

/** The kind of cause, by what has to change for the call to work. */
export const AGENT_ERROR_TYPES = [
  /** What was asked for, or the state of what it is about, does not fit. */
  "invalid_request",
  /** A setting of the workspace or the agent. */
  "werft_setting",
  /** The version or the setup of the server Werft is installed on. */
  "werft_server_setting",
  /** What this person, or this place, may do. */
  "no_permission",
  /** A person has not allowed it yet, said no, or stopped it. */
  "person_decision",
  "budget",
  /** A rule of Werft that no setting changes. */
  "werft_rule",
  /** Another service answered, and refused. */
  "service_refused",
  /** Another service takes no more requests for now. */
  "rate_limit",
  /** No connection was made, so nothing was sent. */
  "network_error",
  /** Another service was asked and gave no usable answer: it may be done. */
  "service_no_answer",
  /** A part of Werft is down or busy, and it passes. */
  "werft_unavailable",
  /** An error Werft's code did not handle. */
  "unexpected_error",
  "cause_unknown",
  /** Not to be told, nor hinted at by another type. */
  "cause_withheld",
] as const;
export type AgentErrorType = (typeof AGENT_ERROR_TYPES)[number];

/** What the console calls something, in its languages. */
const namesSaid = ({ en, ko, ja }: ConsoleNames) =>
  `in English ${en}, in Korean ${ko}, in Japanese ${ja}`;
/** A role in a sentence, with what the console calls it. */
const roleSaid = (words: string, role: keyof typeof CONSOLE_ROLES) =>
  `${words} (${namesSaid(CONSOLE_ROLES[role])})`;
const OWNER = roleSaid("a workspace owner", "owner");
const MANAGER = roleSaid("a manager of this agent", "agentManager");

/** Who can change it, by what they are to the agent or the installation. */
export const AGENT_WHO = {
  workspace_owner: OWNER,
  address_opener: `Can allow it: ${OWNER}, nobody else: a manager of this agent cannot. Can send the owner a request, these two alone: the person who asked for this work (in Korean 이 일을 시킨 사람, in Japanese この作業を頼んだ人), most often the one you are answering, and ${MANAGER}. Never say any workspace member can. A guest or someone from another organization who asked cannot, and asks a manager to. Tell the person all of this`,
  agent_manager: `${MANAGER} or ${OWNER}`,
  agent_team: `${MANAGER}, someone in a team it is assigned to, or ${OWNER}`,
  requester: "the person who asked for this",
  approver: "a person who may approve in this session",
  merger: "a person who may merge on GitHub",
  reviewer: "a person who may review on GitHub",
  github_admin: "whoever administers the GitHub organization or repository",
  operator: "the server's operator",
} as const;
export type AgentWho = keyof typeof AGENT_WHO;

/** Who stopped it, for a metric or a screen. The agent reads it in `message`. */
export type ErrorActor = "werft" | "github" | "service" | "person";

export type AgentTelling = {
  readonly type: AgentErrorType;
  /**
   * One or two sentences of what was checked, and no more: who stopped it, and
   * whether anything outside was asked. `{name}` is filled in where the error
   * is made.
   */
  readonly message: string;
  /** What the place that makes the error may say; the first unless it says. */
  readonly next: readonly [AgentNext, ...AgentNext[]];
  readonly who?: AgentWho;
  readonly where?: AgentWhere;
  /** Absent where it is not known. */
  readonly actor?: ErrorActor;
  /** Set where the message can give no cause: not known, or not to be told. */
  readonly reason?: "unknown" | "withheld";
};

type Status = null;
type Row = {
  readonly category:
    | "invalid_request"
    | "forbidden"
    | "not_found"
    | "conflict"
    | "limited"
    | "unavailable"
    | "outside"
    | "internal";
  readonly status: Status;
  readonly retryable: boolean;
  readonly agent: AgentTelling;
};

export const told = <const Agent extends AgentTelling>(
  category: Row["category"],
  agent: Agent,
) => ({ category, status: null, retryable: false, agent }) as const;

/** Off or not allowed in Werft's GitHub settings: GitHub was not asked. */
const inGitHubSettings = <const Message extends string>(message: Message) =>
  told("forbidden", {
    type: "werft_setting",
    message,
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_github",
    actor: "werft",
  });

/** The same, where only the workspace's own settings can change it. */
const inWorkspaceGitHub = <const Message extends string>(message: Message) =>
  told("forbidden", {
    type: "werft_setting",
    message,
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_github",
    actor: "werft",
  });

/** A call the agent can put right itself. */
export const fixable = <const Message extends string>(
  type: AgentErrorType,
  message: Message,
) =>
  told("invalid_request", {
    type,
    message,
    next: ["fix_call"],
    actor: "werft",
  });

/** Not here, not now, and no other call changes it. */
export const final = <const Message extends string>(
  type: AgentErrorType,
  message: Message,
) => told("forbidden", { type, message, next: ["stop"], actor: "werft" });

/** Codes only an agent reads. None is ever the code of an API answer. */
export const AGENT_ONLY_ERROR_DEFINITIONS = {
  // The session and who asks.
  APPROVAL_CHANGED: told("forbidden", {
    type: "person_decision",
    message:
      "Werft did not run this call: the person who approved it may no longer approve in this session. It needs a new approval.",
    next: ["ask_person"],
    who: "approver",
    actor: "werft",
  }),
  APPROVAL_FIELD_HIDDEN: told("forbidden", {
    type: "werft_rule",
    message:
      "Werft did not run this call: {fields} holds a value that is masked on the approval card, so nobody can see what they would approve. The same call is refused each time.",
    next: ["ask_person", "fix_call"],
    who: "merger",
    actor: "werft",
  }),
  APPROVAL_MISSING: told("forbidden", {
    type: "person_decision",
    message: "Werft did not run this call: it has no approval on record.",
    next: ["ask_person"],
    who: "approver",
    actor: "werft",
  }),
  APPROVAL_UNCONFIRMED: told("forbidden", {
    type: "werft_rule",
    message:
      "Werft did not run this call: it could not be confirmed that the approval card showed the same input. Approving the same call again does not help.",
    next: ["ask_person"],
    who: "merger",
    actor: "werft",
  }),
  // The engine's own calls, stopped before they ran.
  CALL_NOT_RUN: told("conflict", {
    type: "person_decision",
    message: "Werft did not run this call. {why}.",
    next: ["stop", "ask_person"],
    who: "requester",
    actor: "werft",
  }),
  CALL_NOT_STARTED: told("unavailable", {
    type: "werft_unavailable",
    message: "Werft did not run this call. {why}.",
    next: ["retry_later"],
    actor: "werft",
  }),
  CALL_NOT_TAKEN: fixable(
    "invalid_request",
    "Werft did not run this call. {why}.",
  ),
  FILE_FROM_OUTSIDE: told("forbidden", {
    type: "no_permission",
    message: "The file was not opened: {why}.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  FILE_NO_PERMISSION: told("forbidden", {
    type: "werft_setting",
    message:
      "The file was not opened: this agent's Slack app has no permission to read files.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  FILE_NOT_GOT: told("unavailable", {
    type: "service_no_answer",
    message: "The file was not opened: it could not be read just now.",
    next: ["retry_later"],
    actor: "werft",
  }),
  FILE_NOT_OPENED: told("unavailable", {
    type: "werft_rule",
    message: "The file was not opened: {why}.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  FILE_STILL_READ: told("unavailable", {
    type: "werft_unavailable",
    message: "The file is not here yet: Werft is still reading it from Slack.",
    next: ["retry_later"],
    actor: "werft",
  }),
  REQUEST_DENIED: told("forbidden", {
    type: "person_decision",
    message:
      "A person was asked to approve this and said no, so it was not done.",
    next: ["stop"],
    actor: "person",
  }),
  SESSION_NOT_GUARDED: told("internal", {
    type: "werft_unavailable",
    message:
      "Werft runs no tool in this session: {why}. Every call is refused until a workspace owner has looked at it.",
    next: ["ask_person"],
    who: "workspace_owner",
    actor: "werft",
  }),
  TOOL_NOT_GIVEN: final(
    "werft_rule",
    "Werft did not run this call: this agent was not given that tool.",
  ),

  GUEST_TOOK_PART: told("forbidden", {
    type: "no_permission",
    message:
      "Werft did not run this call: the connected tools are off for now, because a guest or someone who could not be confirmed took part in this work. They are on again once a member of the workspace asks to go on.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  LOOK_AROUND_READS_ONLY: final(
    "werft_rule",
    "Werft did not run this call: a look-around run only reads, and this call writes.",
  ),
  MEMBERS_ONLY: told("forbidden", {
    type: "no_permission",
    message:
      "Werft did not run this call: only a member of the workspace may have it done, and the person this is done for is not known to be one.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  NO_TURN_YET: told("conflict", {
    type: "invalid_request",
    message:
      "Werft did not run this call: no turn of this session is running, so it is not known for whom it would be done.",
    next: ["stop"],
    actor: "werft",
  }),
  ROUTINE_ASKS_NO_ONE: final(
    "werft_rule",
    "This was not done: no one is there to answer in a routine's run, so it was refused without asking anyone. No person decided it. Do not ask again. {rule}",
  ),
  SHARED_CHANNEL_TOOLS_OFF: told("forbidden", {
    type: "no_permission",
    message:
      "Connected tools (MCP servers, API connections and GitHub) are not used in a channel that another organization shares, and this is one. They work in a direct message.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  SHARING_UNCONFIRMED: told("unavailable", {
    type: "service_no_answer",
    message:
      "Werft did not run this call: Slack did not say whether another organization shares this channel, and connected tools are off until it does.",
    next: ["retry_later"],
    actor: "werft",
  }),
  TOOL_REMOVED: fixable(
    "invalid_request",
    "Werft no longer has this tool. {instead}",
  ),
  VIEW_ONLY: told("forbidden", {
    type: "no_permission",
    message:
      "Nothing was written on GitHub: the person this is done for may only view this session. They can act on GitHub itself.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),

  WORKSPACE_STOPPED: told("forbidden", {
    type: "person_decision",
    message:
      "Werft did not do this: a workspace owner stopped all work of the workspace.",
    next: ["ask_person"],
    who: "workspace_owner",
    actor: "person",
  }),

  // GitHub, as Werft's settings and records decide it: GitHub was not asked.
  ACTIONS_OFF: inGitHubSettings(
    "This agent's settings in Werft have running workflows turned off, so GitHub was not asked.",
  ),
  AGENT_DELETED: final(
    "person_decision",
    "Nothing was written on GitHub: this agent was deleted in Werft, so its sessions can no longer write there.",
  ),
  AGENT_REF_REFUSED: final(
    "werft_rule",
    "Werft starts no workflow on a branch named as agents' branches are. GitHub was not asked. A person can start it on GitHub.",
  ),
  ALLOWED_IN_NEWER_SETTINGS: told("forbidden", {
    type: "werft_rule",
    message:
      "The repository was not attached: this agent's settings allow it now, and this turn still runs on the settings from before. It can be attached {when}, and nothing has to be allowed again.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  AMBIGUOUS_APP: inWorkspaceGitHub(
    "Werft did not ask GitHub: more than one GitHub App reaches this repository, and none is chosen for it.",
  ),
  APP_PERMISSION_MISSING: told("forbidden", {
    type: "service_refused",
    message:
      "GitHub gave Werft no access for this: the workspace's GitHub App lacks a permission it needs there.",
    next: ["ask_person"],
    who: "github_admin",
    where: "workspace_github",
    actor: "github",
  }),
  APP_REQUIRED: inWorkspaceGitHub(
    "Werft did not ask GitHub: this repository needs a GitHub App, and none is connected for it.",
  ),
  BASE_DIFFERS: fixable(
    "invalid_request",
    "Nothing was opened or changed: the branch already has an open pull request, number {number}, and it goes into {base}, not into the branch this call names.",
  ),
  BASE_NOT_FOUND: fixable(
    "invalid_request",
    "No pull request was opened: the repository has no branch named {base} to merge into.",
  ),
  BODY_PART_UNCLEAR: fixable(
    "invalid_request",
    "Nothing was changed: on GitHub, a code block, a comment or an HTML element in that part of the body has no end, or ends outside the part, so changing the part could take out other text. The whole text can be given as body instead, with what is to stay.",
  ),
  BODY_FULL: fixable(
    "invalid_request",
    "Nothing was changed: with that part the body would be longer than GitHub takes. Give a shorter part, or the whole text as body.",
  ),
  FEATURE_OFF: inGitHubSettings(
    "This is turned off for this agent in Werft's GitHub settings. GitHub was not asked.",
  ),
  GITHUB_DISABLED: inGitHubSettings(
    "GitHub is turned off for this agent in Werft's settings. GitHub was not asked.",
  ),
  // Without that server's name: it can be an address of the company's own.
  GITHUB_HOST_UNSUPPORTED: final(
    "werft_rule",
    "This works only on github.com, and this repository is on another server. No setting changes that. That server was not asked.",
  ),
  GITHUB_NOT_READ: told("outside", {
    type: "service_no_answer",
    message:
      "Nothing was done: GitHub did not answer as it should when Werft read there what this call needs.",
    next: ["retry_later"],
    actor: "github",
    reason: "unknown",
  }),
  GITHUB_NOT_SENT: told("unavailable", {
    type: "werft_unavailable",
    message:
      "Nothing was sent to GitHub: other writes from Werft were ahead of this one for too long.",
    next: ["retry_later"],
    actor: "werft",
  }),
  GITHUB_SETTINGS_UNSUPPORTED: told("unavailable", {
    type: "werft_server_setting",
    message:
      "This version of Werft cannot read this agent's GitHub settings yet, so it did not ask GitHub. Finishing Werft's update puts it right.",
    next: ["ask_person"],
    who: "operator",
    actor: "werft",
  }),
  HEAD_MOVED: told("conflict", {
    type: "invalid_request",
    message:
      "Nothing was done: the branch holds another commit now than the one this session pushed or the call names.",
    next: ["check_first", "fix_call"],
    actor: "werft",
  }),
  ANSWERS_COMMENT_ONLY: fixable(
    "werft_rule",
    "Nothing was posted: a comment on GitHub asked for this turn, and `answer_comment` is the only tool that comments on GitHub in it.",
  ),
  COMMENT_ANSWERED: final(
    "werft_rule",
    "Nothing was posted: the comment on GitHub has this turn's answer already, and it stays as it was written.",
  ),
  NO_COMMENT_TO_ANSWER: final(
    "invalid_request",
    "Nothing was posted: this turn is for no comment on GitHub that still waits for an answer. Answer here, in the session.",
  ),
  CI_LOG_GONE: told("not_found", {
    type: "cause_unknown",
    message:
      "GitHub has the job but gave no log for it. Whether the job has not ended yet or its log is no longer kept is not known; the run's page on GitHub shows it.",
    next: ["ask_person"],
    who: "requester",
    reason: "unknown",
  }),
  CI_LOG_LATE: told("unavailable", {
    type: "service_no_answer",
    message:
      "The log did not arrive from GitHub in the time one call has. The run's page on GitHub shows it too.",
    next: ["retry_later"],
  }),
  MERGE_HELD: told("conflict", {
    type: "werft_rule",
    message: "Werft did not ask GitHub to merge the pull request. {why}",
    next: ["ask_person", "retry_later"],
    who: "merger",
    actor: "werft",
  }),
  MENTION_LATE: final(
    "werft_rule",
    "Nothing was merged: as the merge was about to be made, the comment on GitHub that asks for it was over an hour old, and the pull request has new commits that were not pushed for it, or that could not be ruled out. Say so in your answer, and that they can call you again in a comment on that pull request if it is still to be merged.",
  ),
  MENTION_BASE_CHANGED: final(
    "werft_rule",
    "Nothing was merged: the pull request goes into another branch than when the comment on GitHub that asks for the merge was read, or which one it was then is not known, as of a pull request the comment is not on. Say so in your answer, and that they can call you again in a comment on that pull request if it is still to be merged.",
  ),
  MENTION_NOT_PERMITTED: final(
    "no_permission",
    "Nothing was done: whoever wrote the comment on GitHub that asked for this may not have it done. It takes write access to the repository, a GitHub account linked in Werft and the use of this agent. Say so in your answer.",
  ),
  MERGE_OFF: inGitHubSettings(
    "Merging is turned off in this agent's settings in Werft, so GitHub was not asked.",
  ),
  NO_FORGE: told("unavailable", {
    type: "cause_unknown",
    message:
      "No access to GitHub was to be had for this repository, so nothing was done there. Whether no GitHub App is connected for it or GitHub did not answer is not known.",
    next: ["ask_person", "retry_later"],
    who: "workspace_owner",
    where: "workspace_github",
    reason: "unknown",
  }),
  NO_REPOSITORY: fixable(
    "invalid_request",
    "Nothing was done: the call names no repository, and this session has none of its own. Name one with repository_id.",
  ),
  NO_REVIEWER_APP: inWorkspaceGitHub(
    "Werft did not ask GitHub: a review is written with a reviewer App, and the workspace has none.",
  ),
  NOT_OWN_PULL_REQUEST: fixable(
    "invalid_request",
    "This session did not open the pull request, so this call does not close it. close_other_pull_request closes it when a person asked for that. GitHub was not asked.",
  ),
  NOT_THE_REQUESTED_REPOSITORY: told("conflict", {
    type: "invalid_request",
    message:
      "Nothing was attached: repository_id is another repository than the one the call says the person named.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  OVER_WORKSPACE_CEILING: inWorkspaceGitHub(
    "This is turned off for the whole workspace in Werft's GitHub settings. GitHub was not asked.",
  ),
  PINNED_APP_REMOVED: inWorkspaceGitHub(
    "Werft did not ask GitHub: the GitHub App chosen for this repository was removed.",
  ),
  PULL_REQUEST_BUSY: told("conflict", {
    type: "werft_rule",
    message:
      "Nothing was done: another task is at work on this pull request now. It can be taken over once that work is over.",
    next: ["retry_later", "ask_person"],
    who: "requester",
    actor: "werft",
  }),
  PULL_REQUEST_DIFFERS: told("conflict", {
    type: "invalid_request",
    message:
      "Nothing was done: on GitHub, the pull request of that number has another title or was opened by someone else than the call says. GitHub's own are in outside_text.",
    next: ["ask_person", "fix_call"],
    who: "requester",
    actor: "werft",
  }),
  PUSHED_REF_REFUSED: final(
    "werft_rule",
    "Werft starts no workflow on this branch, because an agent has pushed to it or merged into it. GitHub was not asked. A person can start it on GitHub.",
  ),
  REPOSITORY_NONE: inGitHubSettings(
    "This agent may use no repository. GitHub was not asked.",
  ),
  // The same whether or not there is such a repository.
  REPOSITORY_NOT_ALLOWED: inGitHubSettings(
    "This session may not use that repository. GitHub was not asked, and whether there is such a repository is not said.",
  ),
  REVIEW_OFF: inGitHubSettings(
    "Approving reviews is turned off for this agent in Werft's settings. GitHub was not asked.",
  ),
  RUN_REF_UNPROVABLE: final(
    "werft_rule",
    "Werft reruns only a workflow run it started itself, and it has no record of starting this one. GitHub was not asked. A person can rerun it on GitHub.",
  ),
  SECRET_CHECK_UNFINISHED: told("unavailable", {
    type: "werft_unavailable",
    message:
      "Nothing was written on GitHub: the text could not be checked for secrets to the end.",
    next: ["retry_later"],
    actor: "werft",
  }),
  SECRET_FOUND: fixable(
    "werft_rule",
    "Nothing was written on GitHub: the text holds what looks like a secret, at {places}. Take it out, or write a placeholder as `<your-token>`, and call again.",
  ),
  STALE_COMMIT: told("conflict", {
    type: "invalid_request",
    message:
      "No review was written: the pull request's newest commit is {head}, not the one this review names.",
    next: ["check_first"],
    actor: "werft",
  }),
  WORKFLOW_NOT_ALLOWED: inGitHubSettings(
    "This agent may not run that workflow on that branch. GitHub was not asked.",
  ),
  WORKFLOW_REVIEW_NEED_SESSION_REPOSITORY: final(
    "werft_rule",
    "Werft does this only in the repository the session was started with, and this session has none. GitHub was not asked.",
  ),
  WORKFLOWS_OFF: inGitHubSettings(
    "Pushing workflow files and reading CI results is turned off for this agent in Werft's settings. GitHub was not asked.",
  ),

  // The way out: addresses, and packages.
  ADDRESS_LOOK_AROUND: final(
    "werft_rule",
    "Werft did not send this request to {host}: a look-around run only reads, and this request could write.",
  ),
  ADDRESS_NOT_ALLOWED: told("forbidden", {
    type: "werft_setting",
    message:
      "This workspace's settings in Werft do not allow a connection to {host}, so none was made.",
    next: ["ask_person"],
    who: "address_opener",
    where: "workspace_network",
    actor: "werft",
  }),
  ADDRESS_CERTIFICATE_UNVERIFIED: told("outside", {
    type: "service_refused",
    message:
      "Werft did not send this request to {host}: the certificate of that address could not be verified.",
    next: ["stop"],
    actor: "service",
  }),
  ADDRESS_NOT_CONNECTED: told("outside", {
    type: "network_error",
    message:
      "No connection to {host} could be made from the Werft server, though it is allowed: either the network failed or that site is down, and which is not known. Nothing was sent there.",
    next: ["retry_later"],
    reason: "unknown",
  }),
  ADDRESS_NOT_READABLE: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not let this session connect to {host}: only some methods or paths are allowed there, and Werft could not check this connection's requests against them.",
    next: ["ask_person"],
    who: "address_opener",
    where: "workspace_network",
    actor: "werft",
  }),
  ADDRESS_NOT_RESOLVED: told("outside", {
    type: "network_error",
    message:
      "The name {host} did not lead to an address, so nothing was sent. Whether the name is wrong or the lookup failed is not known.",
    next: ["fix_call", "retry_later"],
    reason: "unknown",
  }),
  ADDRESS_NOT_CHECKED: told("unavailable", {
    type: "werft_unavailable",
    message:
      "Werft could not check whether {host} is allowed, so nothing was sent there.",
    next: ["retry_later"],
    actor: "werft",
  }),
  ADDRESS_OWN_ROUTE: final(
    "werft_rule",
    "Werft did not let this session connect to {host} directly: Werft reaches this address only by a route of its own, which carries the credential for it. Allowing the address does not open it.",
  ),
  ADDRESS_RESERVED: final(
    "werft_rule",
    "Werft did not let this session connect to {host}: it is an address of the installation itself or of its own network. Allowing the address does not open it.",
  ),
  ADDRESS_UNREACHED: told("outside", {
    type: "service_no_answer",
    message:
      "Werft allowed the connection to {host}, and no answer came from there. Whether a request arrived is not known.",
    next: ["check_first", "retry_later"],
    actor: "service",
    reason: "unknown",
  }),
  ANSWER_HELD_SECRET: told("forbidden", {
    type: "werft_rule",
    message:
      "Werft cut off the answer of {host}: it held a secret value that Werft had put on the request. The request was sent.",
    next: ["check_first"],
    actor: "werft",
  }),
  ASSISTANT_REACHES_NEITHER: final(
    "werft_rule",
    "Werft did not send this request: the assistant's sessions reach no repository and no package registry.",
  ),
  // The key of an API connection, which did not go with a request.
  CONNECTION_KEY_NO_BUDGET: told("forbidden", {
    type: "budget",
    message:
      "Werft did not send this request to {host}: this agent's budget for the month is 0 or used up.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),
  CONNECTION_KEY_NOT_FOR_THIS: fixable(
    "invalid_request",
    "Werft did not send this request to {host}: {why}.",
  ),
  CONNECTION_KEY_NOT_GOT: told("unavailable", {
    type: "cause_unknown",
    message:
      "Werft did not send this request to {host}: it got no GitHub App token for this session's repositories. Why is not known.",
    next: ["retry_later"],
    reason: "unknown",
  }),
  CONNECTION_KEY_NOT_HERE: final(
    "no_permission",
    "Werft did not send this request to {host}: {why}.",
  ),
  CONNECTION_KEY_NOT_USED: told("forbidden", {
    type: "werft_setting",
    message: "Werft did not send this request to {host}: {why}.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_secrets",
    actor: "werft",
  }),
  CONNECTION_UPGRADE_REFUSED: final(
    "werft_rule",
    "Werft did not carry this request to {host}: only plain HTTP requests go there, and this one asks to leave HTTP.",
  ),
  GRAPHQL_LOOK_AROUND: fixable(
    "werft_rule",
    "Werft did not send this request to GitHub: a look-around run reads GitHub only through its REST API, and `gh issue`, `gh pr` and `gh api graphql` use GraphQL. `gh api repos/OWNER/REPO/issues/1` reads an issue.",
  ),
  LOCAL_CERTIFICATE_REFUSED: told("outside", {
    type: "invalid_request",
    message:
      "Nothing was sent to {host}: the program that asked did not take the certificate Werft reads this address's requests with.",
    next: ["fix_call"],
    actor: "werft",
  }),
  PACKAGE_HOST_DIRECT: fixable(
    "werft_rule",
    "Werft did not let this session connect to {host} directly: packages of this registry come only through the session's package settings, which the package manager has already. A registry or proxy setting that points past them has to go.{uv}",
  ),
  PACKAGE_MALICIOUS: told("forbidden", {
    type: "werft_setting",
    message: `Werft did not download {package}: it is known to be malicious ({advisory}). {other}. A workspace owner can review it on this screen of Werft's console: ${namesSaid(CONSOLE_NAMES.packageSecurity)}.`,
    next: ["fix_call"],
    actor: "werft",
  }),
  PACKAGE_NOT_CHECKABLE: fixable(
    "invalid_request",
    "Werft did not download {package}: it could not check it, because {why}.",
  ),
  PACKAGE_NOT_CHECKED: told("unavailable", {
    type: "service_no_answer",
    message:
      "Werft did not download {package}: it could not check it, because {why}.",
    next: ["retry_later"],
    actor: "werft",
  }),
  PACKAGES_NO_AGENT: final(
    "werft_rule",
    "Werft did not ask the package registry: this session has no agent, whose settings could turn the registries on.",
  ),
  PACKAGES_OFF: told("forbidden", {
    type: "werft_setting",
    // Short: go prints no more than eight lines of a refusal.
    message:
      "Werft did not ask the registry: packages are off in this agent's settings.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_network",
    actor: "werft",
  }),
  PACKAGES_STOPPED: told("forbidden", {
    type: "person_decision",
    message: "Werft did not ask the package registry: {why}.",
    next: ["ask_person", "stop"],
    who: "agent_manager",
    actor: "person",
  }),
  RELEASE_TOO_NEW: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft left {package} {version} out: it was published on {date}, and this installation uses a release once it is {days} days old. It can be installed from {from}.{note}",
    next: ["retry_later"],
    actor: "werft",
  }),
  REQUEST_NOT_ALLOWED: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not send this {method} request to {host}: the address is allowed for this agent, but not with this method or path.",
    next: ["ask_person", "fix_call"],
    who: "address_opener",
    where: "workspace_network",
    actor: "werft",
  }),
  REQUEST_PATH_UNCLEAR: fixable(
    "invalid_request",
    "Werft did not send this request to {host}: its path has a dot or empty segment, a backslash or an encoded separator, so whether it is allowed cannot be told.",
  ),
  WEB_SEARCH_OFF: told("forbidden", {
    type: "werft_setting",
    message: "Web search is turned off for this agent in Werft's settings.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_network",
    actor: "werft",
  }),
  WERFT_BUSY: told("unavailable", {
    type: "werft_unavailable",
    message:
      "Werft did not send this request: too much else from this installation was under way.",
    next: ["retry_later"],
    actor: "werft",
  }),

  // MCP servers.
  MCP_ACCOUNT_REFUSED: told("outside", {
    type: "werft_setting",
    message:
      "The MCP server did not take the account this call was sent with (HTTP 401).",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_mcp",
    actor: "service",
  }),
  MCP_ANSWER_FAILED: told("outside", {
    type: "service_no_answer",
    message:
      "The MCP server failed to answer{status}. Whether this was done is not known.",
    next: ["check_first"],
    actor: "service",
  }),
  MCP_ANSWER_UNUSABLE: told("outside", {
    type: "cause_withheld",
    message:
      "The MCP server was sent this call, and Werft did not pass its answer on: it could not be read, or it held a secret value that Werft had put on the call.",
    next: ["check_first"],
    actor: "service",
    reason: "withheld",
  }),
  MCP_FILE_NOT_SENT: fixable(
    "invalid_request",
    "Werft did not send this call: {why}.",
  ),
  MCP_NOT_CONFIRMED: told("forbidden", {
    type: "person_decision",
    message:
      "The MCP server asks for a person's confirmation before it does this, and none was given, so it was not done. {why}.",
    next: ["stop", "ask_person", "fix_call", "retry_later"],
    who: "requester",
    actor: "werft",
  }),
  MCP_TOOL_NOT_ALLOWED: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not send this call: this tool of the MCP server is turned off or not offered here. The server was not asked.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_mcp",
    actor: "werft",
  }),
  MCP_WRITE_NOT_ALLOWED: told("forbidden", {
    type: "person_decision",
    message:
      "Werft did not send this call: this tool writes, and the person has not allowed this very call. An allow is for one call, with exactly the input they were shown. The server was not asked.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  MCP_TOOLS_NOT_LISTED: told("outside", {
    type: "service_no_answer",
    message:
      "An MCP server did not say which tools it has{status}, so none of its tools can be called in this turn.",
    next: ["retry_later"],
    actor: "service",
  }),
  MCP_UNANSWERED: told("outside", {
    type: "service_no_answer",
    message:
      "The MCP server did not answer this call. Why is not known, nor whether the call arrived.",
    next: ["check_first"],
    actor: "service",
    reason: "unknown",
  }),
  MCP_ACCOUNT_UNAVAILABLE: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not send this call: this session has no account it can use on this MCP server now. The server was not asked.",
    next: ["ask_person"],
    who: "requester",
    where: "agent_mcp",
    actor: "werft",
  }),
  MCP_SERVER_NOT_SERVED: told("unavailable", {
    type: "werft_server_setting",
    message:
      "Part of the installed Werft server is too old to carry calls to MCP servers, so this one was not sent.",
    next: ["ask_person"],
    who: "operator",
    actor: "werft",
  }),
  MCP_SERVER_UNAVAILABLE: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not send this call: this MCP server is not available to this agent now.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_mcp",
    actor: "werft",
  }),
  MCP_SIGN_IN_EXPIRED: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not send this call: the sign-in to this MCP server has expired.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_mcp",
    actor: "werft",
  }),

  // Money.
  BUDGET_HELD: told("limited", {
    type: "budget",
    message:
      "Werft did not {action}: other work of this agent is holding what is left of its budget for the month, and it did not come free in time.",
    next: ["retry_later"],
    actor: "werft",
  }),
  BUDGET_TOO_SMALL: told("forbidden", {
    type: "budget",
    message:
      "Werft did not {action}: what is left of this agent's budget for the month is less than one model call can cost.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),
  BUDGET_ZERO: told("forbidden", {
    type: "budget",
    message:
      "Werft did not {action}: this agent has no budget for the month, so it makes no model call.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),

  SESSION_LIMIT: told("forbidden", {
    type: "budget",
    message:
      "Werft did not {action}: this session reached a cost or token limit set for it.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_limits",
    actor: "werft",
  }),
  MODEL_PRICE_UNKNOWN: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not {action}: the model has no known price, or an earlier call of this session had a cost that could not be counted, so what a call costs cannot be counted.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_models",
    actor: "werft",
  }),

  // A turn that gave its answer before the work behind it was saved.
  TURN_ANSWER_NOT_SAVED: told("internal", {
    type: "werft_unavailable",
    message:
      "The turn gave its answer, but the work behind it could not be saved. Files it changed or named may be gone. What it did outside the workspace stands.",
    next: ["check_first"],
    actor: "werft",
  }),

  // A turn that ended before its answer.
  TURN_CUT_OFF: told("internal", {
    type: "werft_unavailable",
    message:
      "The turn ended before its answer, because the worker that ran it stopped. What it had done until then may stand.",
    next: ["check_first"],
    actor: "werft",
  }),
  TURN_FAILED: told("internal", {
    type: "cause_unknown",
    message:
      "The turn failed before its answer. What it had done until then may stand.",
    next: ["check_first"],
    reason: "unknown",
  }),
  TURN_NOT_SAVED: told("unavailable", {
    type: "werft_unavailable",
    message:
      "The turn was ended before its answer, because Werft's own storage did not answer and the work could not be saved. What it had done outside the workspace stands.",
    next: ["check_first"],
    actor: "werft",
  }),
  TURN_OUT_OF_BUDGET: told("forbidden", {
    type: "budget",
    message:
      "The turn was ended before its answer, because a budget or a limit on it let no more model calls through. Which one is no longer on record.",
    next: ["ask_person"],
    who: "workspace_owner",
    actor: "werft",
    reason: "unknown",
  }),
  TURN_STALLED: told("limited", {
    type: "cause_unknown",
    message:
      "The turn was ended before its answer, because neither a model call nor a tool gave anything for too long. What it had done until then stands.",
    next: ["check_first"],
    actor: "werft",
    reason: "unknown",
  }),
  TURN_STOPPED: told("forbidden", {
    type: "person_decision",
    message:
      "The turn was ended before its answer, because a person stopped this work. What it had done until then may stand.",
    next: ["check_first"],
    actor: "person",
  }),
  TURN_TIMED_OUT: told("limited", {
    type: "werft_rule",
    message:
      "The turn was ended before its answer, because it ran for as long as one turn may. What it had done until then stands.",
    next: ["check_first"],
    actor: "werft",
  }),
} as const satisfies Record<string, Row>;
