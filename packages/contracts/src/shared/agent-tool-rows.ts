import {
  type AgentErrorType,
  final,
  fixable,
  told,
} from "./agent-error-rows.ts";

/** Something of the conversation: only the person who asked can go on. */
const asksRequester = <const Message extends string>(
  type: AgentErrorType,
  message: Message,
) =>
  told("forbidden", {
    type,
    message,
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  });

/** The same call can work a while later. */
const later = <const Message extends string>(
  type: AgentErrorType,
  message: Message,
) =>
  told("unavailable", {
    type,
    message,
    next: ["retry_later"],
    actor: "werft",
  });

/**
 * What Werft's own tools say of a call that did nothing, in a conversation and
 * in a session; none of them is ever the code of an API answer.
 */
export const AGENT_TOOL_ERROR_DEFINITIONS = {
  // The turn and who asked for it.
  ACCOUNT_NOT_LINKED: asksRequester(
    "no_permission",
    "Nothing was done: the person who asked has not linked their Werft account, so what they may do is not known.",
  ),
  ANSWER_EXPECTED: fixable(
    "werft_rule",
    "Nothing was decided: a person wrote to you and waits, and this call would leave them with no answer. What you wrote outside a decision tool reached nobody. If their message asks for anything, call reply with the whole answer in `body`, or the tool that does what they ask. Only when it asks for nothing, such as a thanks, call no_reply again with the real reason in `reason`.",
  ),
  AUDIENCE_UNCONFIRMED: later(
    "service_no_answer",
    "Nothing was done: whether people from outside can see the channel could not be checked just now.",
  ),
  CALL_UNANSWERED: told("unavailable", {
    type: "werft_unavailable",
    message:
      "Werft's answer to this call did not arrive, so whether it was done is not known. {again}",
    next: ["retry_later", "check_first"],
    actor: "werft",
  }),
  CHANNEL_MEMBER_UNCONFIRMED: asksRequester(
    "no_permission",
    "Nothing was done: this is a private channel, and it could not be confirmed that the person who asked is in it now.",
  ),
  DECISION_ONLY: fixable(
    "werft_rule",
    "Nothing was done: only a tool that decides the turn can be called now.",
  ),
  DM_NOT_SUPPORTED: asksRequester(
    "werft_rule",
    "Nothing was set: this does not work in a direct message. {instead}",
  ),
  NO_PERSON_ASKED: final(
    "person_decision",
    "Nothing was done: no person asked for this turn, and only what a person asked for can be done with this call.",
  ),
  PERSON_TURNED_OFF: told("conflict", {
    type: "person_decision",
    message:
      "Nothing was set: a person turned off the {what} that started this turn. It is set again only when a person asks.",
    next: ["stop"],
    actor: "person",
  }),
  REQUESTER_OUTSIDE: asksRequester(
    "no_permission",
    "Nothing was done: a guest, someone of another organization or someone who could not be confirmed asked for this. A member of the workspace can ask for it.",
  ),
  REQUESTER_UNCONFIRMED: later(
    "service_no_answer",
    "Nothing was done: whether the person who asked is a member of this workspace could not be confirmed just now.",
  ),
  SHARED_CHANNEL: asksRequester(
    "no_permission",
    "Nothing was done: another organization shares this channel or is invited to it, or whether one does is not known. It works in a channel of this organization alone.",
  ),
  TOOL_CALLS_USED: final(
    "werft_rule",
    "Nothing was done: this turn has made as many tool calls as one turn makes.",
  ),
  TOOL_NOT_IN_TURN: final(
    "werft_rule",
    "Nothing was done: this tool is not open to a turn that came about as this one did.",
  ),
  TURN_DECIDED: final(
    "invalid_request",
    "Nothing was done: this turn has its one decision already, so it only ends now.",
  ),
  TURN_OVER: final("invalid_request", "Nothing was done: this turn is over."),

  // What is read for an answer.
  AGENT_NOT_IN_CHANNEL: asksRequester(
    "no_permission",
    "The channel was not read: this agent is not in it. A person can invite it there.",
  ),
  CHANNEL_NOT_FOUND: told("not_found", {
    type: "invalid_request",
    message:
      "No channel of that name, id or link can be found from here. That is all that can be told of it. `channel` takes a channel's name, id or link; `here` works only in a channel. If the person means a service or an MCP server and not a channel, do not ask about a channel or say it is not set up: start a task, which is told of the servers.",
    next: ["fix_call", "ask_person"],
    who: "requester",
    actor: "werft",
  }),
  CHANNEL_NOT_READ: later(
    "service_no_answer",
    "The channel was not read: Slack did not answer the read.",
  ),
  CHANNEL_OFF: told("forbidden", {
    type: "werft_setting",
    message: "The channel was not read: this agent is turned off there.",
    next: ["ask_person"],
    who: "agent_manager",
    actor: "werft",
  }),
  CHANNEL_PRIVATE_ELSEWHERE: told("not_found", {
    type: "werft_rule",
    message:
      "No public channel of that name can be read here. What is in private channels other than this one is not dealt with here, and whether there is such a channel is not said. If the person means the channel you are in, call again with `here` as `channel`.",
    next: ["fix_call"],
    actor: "werft",
  }),
  CHANNEL_SHARED: final(
    "no_permission",
    "The channel was not read: another organization shares it.",
  ),
  FILE_PATH_BLOCKED: final(
    "werft_rule",
    "The file was not read: a path that looks like an environment file, a key or a certificate is never read here.",
  ),
  OUTSIDERS_HERE: final(
    "no_permission",
    "Other channels are not read here: a guest or someone of another organization is in this channel, or whether one is could not be told.",
  ),
  REPOSITORY_NOT_PUBLIC: final(
    "no_permission",
    "The repository was not read: it is private, or not known to be public, and everyone in this channel sees what is read here.",
  ),
  SEARCH_LIMITED: told("limited", {
    type: "rate_limit",
    message:
      "Nothing more was searched: Slack's limit on searches is reached, so what was found may not be all there is.",
    next: ["retry_later"],
    actor: "service",
  }),
  SEARCH_NEEDS_CALL: asksRequester(
    "person_decision",
    "Nothing was searched: Slack lets an agent search only just after a person calls it, and this turn is past that. The channels this agent is in can still be read with read_channel.",
  ),
  SEARCH_NOT_OPEN: asksRequester(
    "no_permission",
    "Nothing was searched: searching public channels is not open to this turn. The channels this agent is in can still be read with read_channel, and a person can invite it to another.",
  ),
  THREAD_READS_USED: final(
    "werft_rule",
    "The thread was not read: this turn has read it as often as one turn may, or Slack takes no more reads of it for now.",
  ),

  // Tasks, routines, reminders and waits.
  BUDGET_FOR_OWN_WORK: told("forbidden", {
    type: "budget",
    message:
      "Nothing was set: what this agent does by itself is paid from its budget for the month, and {why}.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),
  LOOK_AROUND_NOT_HERE: asksRequester(
    "no_permission",
    "No routine was drafted: one with sources is not started from this channel, because another organization shares it or is invited to it, or this agent is no longer in it.",
  ),
  LOOK_AROUND_ONLY: final(
    "werft_rule",
    "Nothing was proposed: only the run of a look-around routine proposes a task with this call.",
  ),
  MCP_SERVER_UNKNOWN: told("not_found", {
    type: "invalid_request",
    message:
      "No routine was drafted: `server` names no MCP server of the workspace that this agent has on.",
    next: ["ask_person", "fix_call"],
    who: "requester",
    actor: "werft",
  }),
  NEEDS_A_PERSON_FIRST: asksRequester(
    "person_decision",
    "Nothing was set: {why}, so the next one waits until a person turns it on.",
  ),
  REMINDER_OF_ANOTHER: told("conflict", {
    type: "no_permission",
    message:
      "Nothing was changed: someone else asked for the reminder this thread has, and a thread has one at a time. Another can be set in a new thread, and scheduled_work stops this one for a person who may.",
    next: ["ask_person"],
    who: "agent_team",
    actor: "werft",
  }),
  REMINDER_OUT_OF_SIGHT: final(
    "no_permission",
    "It was not stopped: the person who asked for this reminder can no longer see this agent, or the channel it is in. If that is still so at its time, it is closed and does not run.",
  ),
  REMINDER_SET_BEFORE: told("conflict", {
    type: "invalid_request",
    message:
      "Nothing was set: this thread has a reminder set for the same message already, before this task started, and what is to be done at that time is done and answered there.",
    next: ["stop"],
    actor: "werft",
  }),
  REPOSITORY_UNCLEAR: fixable(
    "invalid_request",
    "Nothing was done: `repository` was left out, and this agent does not work in exactly one. Give its owner/name.",
  ),
  REPOSITORY_UNKNOWN: told("not_found", {
    type: "invalid_request",
    message:
      "Nothing was done: `repository` names none this agent may use, or more than one. list_repositories gives the id of each.",
    next: ["fix_call", "ask_person"],
    who: "requester",
    actor: "werft",
  }),
  RESULTS_IN_UNSAID: fixable(
    "invalid_request",
    "No routine was drafted yet: the person did not say where the results go, so they go to {place}. The call is taken with `results_in` `{value}`; if `body` says where they go, it has to name that place.",
  ),
  ROUTINE_HANDED: final(
    "werft_rule",
    "Nothing was done: another agent handed over this work, and its routines are not made, changed or stopped from here. The answer to that agent can say what should be.",
  ),
  ROUTINE_HOLDS_UPDATE: asksRequester(
    "werft_rule",
    "Nothing was put up: you were told here what a package update says of vulnerable packages, and guests may read this routine. The person can write it on the agent's routines page in the Werft console.",
  ),
  ROUTINE_PLACE_NEEDED: asksRequester(
    "werft_rule",
    "It was not turned on: its results went to the talk of a team that no longer manages you. Ask the person where they go from now on. For your talk with your team now, change it with `results_in` first; for a Slack channel, they choose it on its page in the Werft console.",
  ),
  ROUTINE_NOT_RUN: told("conflict", {
    type: "cause_unknown",
    message:
      "It was not run: what stops a run at its set time stops this one too, such as a budget used up or the agent being paused. Its page in the Werft console says which.",
    next: ["ask_person"],
    who: "agent_manager",
    actor: "werft",
    reason: "unknown",
  }),
  SCHEDULE_NOT_CHANGED: later(
    "werft_unavailable",
    "It could not be done just now, and nothing was changed.",
  ),
  SCHEDULE_NOT_THEIRS: told("forbidden", {
    type: "no_permission",
    message:
      "Nothing was changed: the person who asked may not do this. A manager of this agent, someone in its managing team or a workspace owner can; whoever made it can stop it.",
    next: ["ask_person"],
    who: "agent_team",
    actor: "werft",
  }),
  SCHEDULE_NOT_TOLD_HERE: asksRequester(
    "no_permission",
    "What is set up to run is not told in a channel another organization shares, nor whether there is any. The person can see it in a direct message with this agent.",
  ),
  SCHEDULE_UNCLEAR: asksRequester(
    "invalid_request",
    "No routine was drafted: the time zone is not known, or was left out and the person's profile gives none, or the schedule never runs from now on.",
  ),
  STATE_ALREADY_SO: final(
    "invalid_request",
    "Nothing was changed: it is {state} already.",
  ),
  STOP_FOR_ONE_PERSON: asksRequester(
    "person_decision",
    "Nothing was stopped: this turn may answer more than one person's words. Whoever wants it stopped can ask in a message of their own, or stop it in the Werft console.",
  ),
  STOP_NOT_THEIRS: told("forbidden", {
    type: "no_permission",
    message:
      "The person who asked may not stop this work, so it goes on. Whoever asked for it, a manager of its agent or a workspace owner can stop it.",
    next: ["ask_person"],
    who: "agent_manager",
    actor: "werft",
  }),
  TASK_NOT_OPEN: fixable(
    "invalid_request",
    "The message was not handed on: this conversation has no open task of that id that the person who asked can see.",
  ),
  THREAD_ELSEWHERE: told("invalid_request", {
    type: "invalid_request",
    message:
      "Nothing is watched: only a reply in this thread is waited for, not one in another thread or behind a link. Leave out `thread` to wait here.",
    next: ["ask_person", "fix_call"],
    who: "requester",
    actor: "werft",
  }),
  TIME_NOT_TAKEN: told("invalid_request", {
    type: "invalid_request",
    message: "Nothing was set: {problem}",
    next: ["fix_call", "stop"],
    actor: "werft",
  }),
  WORK_NOT_WANTED: told("conflict", {
    type: "person_decision",
    message:
      "Nothing was set: a person started this session over while this turn ran, so its work is no longer wanted.",
    next: ["stop"],
    actor: "person",
  }),

  // Files and posts of a Slack thread.
  FILES_PAST_ONE_ANSWER: fixable(
    "werft_rule",
    "No file of this call was added: an answer goes with up to {most} files, and it takes {room} more. Several files can go in one archive in `out/`.",
  ),
  FILE_NAME_SECRET: fixable(
    "werft_rule",
    "No file of this call was added: the path of one of them holds what looks like a secret, and such a file is not posted. It stays in the session, and its name is not to be told.",
  ),
  NO_ANSWER_FOR_FILES: final(
    "invalid_request",
    "No file was added: no answer that takes files is being written now.",
  ),
  POST_BEFORE_UNDELIVERED: told("conflict", {
    type: "person_decision",
    message:
      "Not posted: this text was accepted before and did not get to the thread. It is sent again only once the person who asked is shown this text and approves it.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  POST_BEFORE_UNSURE: told("outside", {
    type: "service_no_answer",
    message:
      "Not posted: this text was sent to the thread before, and Slack never confirmed it. The person who asked is told to look.",
    next: ["check_first"],
    actor: "service",
    reason: "unknown",
  }),
  POST_IN_REVIEW: told("conflict", {
    type: "person_decision",
    message:
      "Not posted: the posts of this session wait for a review of the person who asked now. They have been told.",
    next: ["stop"],
    actor: "werft",
  }),
  POST_NOT_APPROVED: told("forbidden", {
    type: "person_decision",
    message:
      "Not posted: the person who asked approves each post of this session, and this text has no approval that is still unused.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  POST_MEMBER_UNCONFIRMED: told("forbidden", {
    type: "no_permission",
    message:
      "Not posted: people of a private Slack channel read the session it goes to, and whether the person who asked is in that channel could not be checked. Tell them so, and that they can check the Slack account they linked to Werft and then ask here to have it posted again.",
    next: ["ask_person"],
    who: "requester",
    actor: "service",
  }),
  POST_NOT_IN_CHANNEL: told("forbidden", {
    type: "no_permission",
    message:
      "Not posted: people of a private Slack channel read the session it goes to, and the person who asked is not in that channel now. Tell them so, and that once they have joined it they can ask here to have it posted again.",
    next: ["ask_person"],
    who: "requester",
    actor: "werft",
  }),
  POST_PLACE_SHARED: final(
    "no_permission",
    "Not posted: another organization shares the thread's channel, so results from the own accounts of the person who asked are not posted there.",
  ),
  TEXT_HIDDEN: fixable(
    "werft_rule",
    "Nothing was sent, and nobody was asked: part of this text is masked for the people who read it, as a password, key or token is. It goes without that part.",
  ),
  TEXT_UNSEEN: fixable(
    "werft_rule",
    "Nothing was sent, and nobody was asked: this text holds characters people cannot see, or that change the order they read it in, such as zero-width, direction and tag characters. It goes without them.",
  ),
  THREAD_NOT_ATTACHED: final(
    "invalid_request",
    "Not posted: this session has no thread, and no session others read, to post to.",
  ),
  THREAD_NOT_READ: later(
    "service_no_answer",
    "Slack did not answer the read of the thread.",
  ),

  MERGES_NOT_HERE: final(
    "werft_rule",
    "A session that updates packages for a routine, or goes on from one that does, never merges a pull request, and no setting changes that. GitHub was not asked. A person can merge it on GitHub, or ask in a new session that does not go on from this one.",
  ),
  MERGE_NOT_ASKED: final(
    "person_decision",
    "Werft merges no pull request in this turn: it goes on by itself, no person asked for it, and no setting changes that. GitHub was not asked. An answer picked from a question does not ask for it either. Tell the person how to: write in this session that this pull request is to be merged, naming it, or merge it on GitHub.",
  ),

  // The session's own git push. git shows the message alone, in one line.
  PUSH_ASKER_LOST_ACCESS: asksRequester(
    "no_permission",
    "Nothing was pushed: the person who asked for this work may no longer use this session.",
  ),
  PUSH_BRANCH_MOVED: fixable(
    "invalid_request",
    "Not pushed: the remote branch or tag moved after this push had read it, so nothing was overwritten. It has to be fetched and built on first.",
  ),
  PUSH_CUT_OFF: told("unavailable", {
    type: "cause_unknown",
    message: "Not pushed: git's connection closed before this was sent.",
    next: ["retry_later"],
    actor: "werft",
    reason: "unknown",
  }),
  PUSH_HOLDS_PULL_REQUEST: told("forbidden", {
    type: "werft_setting",
    message:
      "Not pushed: this would bring the commits of an open pull request into the branch it merges into, and merging is turned off for this agent in Werft's settings. The push can go without those commits.",
    next: ["ask_person", "fix_call"],
    who: "agent_manager",
    where: "agent_github",
    actor: "werft",
  }),
  PUSH_HOLDS_REGISTRY_ADDRESS: fixable(
    "werft_rule",
    "Not pushed: a file holds the address of this installation's own package registry, which works nowhere else. The public registry's address belongs there. Found in: {files}",
  ),
  PUSH_HOLDS_SECRET: fixable(
    "werft_rule",
    "Not pushed: a commit in the push holds what looks like a secret, or a file whose name says it is one. It has to leave every commit that is not on the remote yet, not only the newest files. A placeholder is written as `<your-token>`, and a test makes its value while it runs. When it is no secret, a person can list it in .gitleaksignore on the default branch, or push it themselves. Found at: {files}",
  ),
  PUSH_HOLDS_SCAN_SETTINGS: told("forbidden", {
    type: "werft_rule",
    message:
      "Not pushed: this changes what the check for secrets lets by, and only a person may do that on the default branch. The rest can go without it, or all of it on another branch. Changed: {files}",
    next: ["fix_call", "ask_person"],
    who: "merger",
    actor: "werft",
  }),
  PUSH_NEVER_MERGES: fixable(
    "werft_rule",
    "Not pushed: this would bring the commits of an open pull request into the branch it merges into, and Werft merges none from this session: it updates packages for a routine, or goes on from one that does, and no setting changes that. The push can go without those commits. A person can merge the pull request on GitHub, or ask in a new session that does not go on from this one.",
  ),
  PUSH_MERGE_NOT_ASKED: fixable(
    "person_decision",
    "Not pushed: this would bring the commits of an open pull request into the branch it merges into, and Werft merges none in this turn: it goes on by itself, no person asked for it, and no setting changes that. The push can go without those commits. A person can merge the pull request on GitHub, or write in this session that it is to be merged: an answer picked from a question does not ask for it.",
  ),
  PUSH_NO_COMMIT: fixable(
    "invalid_request",
    "Not pushed: a branch holds a commit and a tag points at one, and this names something else.",
  ),
  PUSH_NO_ROOM: told("unavailable", {
    type: "werft_server_setting",
    message:
      "Nothing was pushed: Werft's server has no disk space left for a push of this size.",
    next: ["ask_person", "fix_call"],
    who: "operator",
    actor: "werft",
  }),
  PUSH_NOT_ALLOWED: told("forbidden", {
    type: "werft_setting",
    message:
      "Nothing was pushed: this agent's GitHub settings in Werft do not let it push to this repository. GitHub was not asked.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_github",
    actor: "werft",
  }),
  PUSH_NOT_CHECKED: later(
    "werft_unavailable",
    "Not pushed: Werft could not check the commits to the end. A push of fewer commits or smaller files is checked sooner.",
  ),
  PUSH_NOT_READ: fixable(
    "invalid_request",
    "Nothing was pushed: the push could not be read.",
  ),
  PUSH_OTHER_REF: fixable(
    "werft_rule",
    "Not pushed: a session pushes only branches and tags.",
  ),
  PUSH_REJECTED: told("outside", {
    type: "service_refused",
    message: "GitHub turned the push down. Werft allowed it and sent it.",
    next: ["ask_person", "fix_call"],
    who: "github_admin",
    actor: "github",
  }),
  PUSH_REMOTE_NOT_READ: later(
    "service_no_answer",
    "Nothing was pushed: the repository could not be read on GitHub.",
  ),
  PUSH_RUN_STARTING: later(
    "werft_rule",
    "Not pushed: a workflow run was just started on this branch or tag, and it takes no push for a minute.",
  ),
  PUSH_SETTINGS_CHANGED: later(
    "werft_setting",
    "Not pushed: the repository's settings in Werft changed while the push was checked. It is judged anew when it is pushed again.",
  ),
  PUSH_TURN_ENDED: final(
    "invalid_request",
    "Not pushed: the turn that started this push has ended.",
  ),
  PUSH_UNANSWERED: told("outside", {
    type: "service_no_answer",
    message:
      "The push was sent, and GitHub's answer did not arrive. Whether the branch or tag moved is not known.",
    next: ["check_first"],
    reason: "unknown",
  }),
  PUSH_UNRELATED: fixable(
    "invalid_request",
    "Not pushed: the commit shares no history with the repository's default branch.",
  ),
  PUSH_WITHOUT_BUDGET: told("forbidden", {
    type: "budget",
    message:
      "Werft did not push this, and GitHub was not asked: this agent's budget for the month is 0 or used up.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "agent_budget",
    actor: "werft",
  }),
  PUSH_WORKFLOWS_OVER_CEILING: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not push this, and GitHub was not asked: this workspace's settings in Werft let no agent change files under .github/workflows, and this push changes one.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_github",
    actor: "werft",
  }),
  PUSH_WORKFLOWS_OFF: told("forbidden", {
    type: "werft_setting",
    message:
      "Werft did not push this, and GitHub was not asked: this agent's settings in Werft do not let it change files under .github/workflows, and this push changes one.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_github",
    actor: "werft",
  }),

  // The card that offers to ask for a refused address.
  ADDRESS_ASK_HANDED: final(
    "werft_rule",
    "No card was shown: another agent handed over this work, and an address is not asked for from here. The answer to that agent can say which address was refused.",
  ),
  ADDRESS_ASK_NEEDS_MANAGER: told("forbidden", {
    type: "no_permission",
    message:
      "No card was shown: whoever asked for this turn cannot open this session, or may not ask for this address. A manager of this agent can ask for it in the Werft console.",
    next: ["ask_person"],
    who: "agent_manager",
    actor: "werft",
  }),
  ADDRESS_ASK_OUTSIDERS: final(
    "no_permission",
    "No card was shown: someone from outside the company may read this place, or that could not be checked.",
  ),
  ADDRESS_ASK_TURNED_DOWN: told("forbidden", {
    type: "person_decision",
    message:
      "No card was shown: a workspace owner turned down the request to allow {host}. It can be asked for again in the Werft console.",
    next: ["ask_person"],
    who: "agent_manager",
    where: "agent_network",
    actor: "person",
  }),
  ADDRESS_NOT_OPENED: final(
    "werft_rule",
    "No card was shown: allowing {host} would not open it. Being off the allowed list is not what stopped the request there, or Werft reaches the address only by a route of its own.",
  ),
  ADDRESS_NOT_REFUSED_HERE: fixable(
    "invalid_request",
    "No card was shown: {host} was not refused in this session.",
  ),
  ADDRESS_OPEN_NOW: fixable(
    "invalid_request",
    "No card was shown: {host} was allowed for this agent already, so the request to it can be made again.",
  ),
  ADDRESS_SHUT: told("forbidden", {
    type: "werft_setting",
    message:
      "No card was shown: a workspace owner blocked {host}, and a block wins over every allowed address.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_network",
    actor: "werft",
  }),

  // Moving the work, and handing it to another agent.
  ASKER_MAY_NOT_START: told("forbidden", {
    type: "no_permission",
    message:
      "Nothing was handed on: the person who asked for this work may not start work here now.",
    next: ["ask_person"],
    who: "agent_manager",
    actor: "werft",
  }),
  CODE_CHANNEL_NO_ANSWER: later(
    "service_no_answer",
    "The work stays in this thread: {why}",
  ),
  CODE_CHANNEL_NO_NEED: final(
    "invalid_request",
    "The work stays in this thread: {why}",
  ),
  CODE_CHANNEL_NOT_APPROVED: asksRequester(
    "werft_setting",
    "The work stays in this thread: {why}",
  ),
  CODE_CHANNEL_NOT_HERE: asksRequester(
    "no_permission",
    "The work stays in this thread: {why}",
  ),
  CODE_CHANNEL_NOT_OPENED: told("outside", {
    type: "service_refused",
    message: "The work stays in this thread: {why}",
    next: ["ask_person"],
    who: "requester",
    actor: "service",
  }),
  DRAFT_ASKS_FIRST: fixable(
    "person_decision",
    "Nothing was sent yet: other people read it there, so the person you work for sees the text, the place and who reads it, and sends it themselves. Call `{tool}` with draft_id {draft} and the same message.",
  ),
  DRAFT_CHANGED: fixable(
    "person_decision",
    "Nothing was sent: the place, or who reads it there, changed since the person was shown it. They see it as it is now and send it themselves: call `{tool}` with draft_id {draft} and the same message.",
  ),
  DRAFT_NOT_ALLOWED: asksRequester(
    "person_decision",
    "Nothing was sent: the person you work for has not sent this very text to this place.",
  ),
  DRAFT_REFUSED: asksRequester(
    "person_decision",
    "Nothing was sent: it is not taken there now. {why}",
  ),
  HANDED_WORK: final(
    "werft_rule",
    "Nothing was handed on: another agent handed over this work, and it is not handed on again.",
  ),
  HANDOFF_ASKED_IN_TASK: fixable(
    "person_decision",
    "Nothing was sent: this conversation read what a task found with the person's own account, so they allow the first thing written to each agent, and they are asked in a task, not here. A task started with spawn_task, whose goal says which agent is handed what, asks them there.",
  ),
  HANDOFF_ASKS_FIRST: fixable(
    "person_decision",
    "Nothing was sent yet: this session used the own account of the person who asked, so they allow the first thing written to each agent. `{tool}` with the same arguments shows them the agent and the text; without that tool nothing goes to that agent from here.",
  ),
  HANDOFF_BEFORE: told("conflict", {
    type: "invalid_request",
    message:
      "Nothing was handed on: the turn this one runs again had handed work to this agent already ({earlier}), and its answer comes here. Other work than that goes with `again` true.",
    next: ["check_first", "fix_call"],
    actor: "werft",
  }),
  HANDOFF_CIRCLES: asksRequester(
    "person_decision",
    "Nothing was handed on: the two agents said the same to each other too often without getting further. Work can be handed to that agent again once a person writes here.",
  ),
  HANDOFF_NOT_ALLOWED: asksRequester(
    "person_decision",
    "Nothing was sent: the person whose own account this session used has not allowed this very text for this agent.",
  ),
  HANDOFF_NOT_OPEN: final(
    "invalid_request",
    "Nothing was sent: this handoff waits for no message now. It may be over or answered already, or wait until the person who asked for the work writes.",
  ),
  HANDOFF_NOT_THEIRS: asksRequester(
    "no_permission",
    "Nothing was sent: only the person who asked for this work can {act}, and this turn is not theirs. What was said here is not for that agent, later either.{told}",
  ),
  READ_ELSEWHERE: asksRequester(
    "werft_rule",
    "Nothing was sent: this turn read messages of another channel, which are not told on here, so nothing written after them goes out. The person can ask for this part on its own.",
  ),
  REVIEWS_FOLLOWED: final(
    "invalid_request",
    "Nothing was set: the task in this thread that opened the pull request goes on with each review of it by itself, and its reply comes here. What more the person wants done with a review can be handed to that task.",
  ),
  STARTED_BY_A_WAIT: asksRequester(
    "person_decision",
    "Nothing was handed on: something that was waited for, or a comment on GitHub, started this turn, not a person's message in Slack or Werft.",
  ),
  WEB_CONVERSATION: final(
    "werft_rule",
    "Nothing was handed on: work is not handed on from a one-to-one conversation on the web.",
  ),

  // The assistant's own tools: the web, and one person's routines.
  ASSISTANT_HANDS_IN_TASK: fixable(
    "werft_rule",
    "Nothing was handed on yet: you hand work to other agents in a task, not in this conversation. Start one with spawn_task, whose goal says which agent is handed what. What that agent asks or answers comes to this thread.",
  ),
  PAGE_ADDRESS_NOT_ONE: fixable(
    "invalid_request",
    "The page was not read: this is not the address of a web page, or it is too long or names a user, which no page is read at. Tell the person so when they need it.",
  ),
  PAGE_ANSWERED_NONE: told("outside", {
    type: "service_refused",
    message: "The page was not read: its site answered with status {status}.",
    next: ["stop"],
    actor: "service",
  }),
  PAGE_ASKS_FIRST: fixable(
    "person_decision",
    "The page was not read: {address} came from the answer of a connected tool or was led to from a page, so the person is asked before it is read. Call `read_web_page_confirmed` with exactly this address, and they are shown it. In a scheduled run nobody is asked: say in the result that it was not read.",
  ),
  PAGE_LEADS_ON: final(
    "werft_rule",
    "The page was not read: the address keeps leading to another one.",
  ),
  PAGE_NOT_ALLOWED: asksRequester(
    "person_decision",
    "The page was not read: this person has not allowed this very address. An allow is for one read of the address they were shown. Tell them why it was not read, and that it is read once they write the address in the conversation.",
  ),
  PAGE_NOT_MET: fixable(
    "werft_rule",
    "The page was not read: this very address has not come up in this conversation. A web search can bring it up. Otherwise tell the person why it was not read, and that it is read once they write the address in the conversation.",
  ),
  PAGE_NOT_OPEN: told("forbidden", {
    type: "werft_setting",
    message:
      "The page was not read: the owners of this Werft have not opened this address. No other way reaches it.",
    next: ["ask_person"],
    who: "workspace_owner",
    where: "workspace_network",
    actor: "werft",
  }),
  PAGE_NOT_TEXT: final(
    "invalid_request",
    "The page was not read: what is at this address is not text.",
  ),
  PAGE_UNREAD: told("unavailable", {
    type: "cause_unknown",
    message:
      "The page could not be read now. No other way reaches it, and the person can be told so.",
    next: ["stop"],
    reason: "unknown",
  }),
  ROUTINE_NOT_ASKED: asksRequester(
    "person_decision",
    "Nothing changed: routines are changed only while you answer a message this person wrote themselves. Told what would change, they can ask for it.",
  ),
  ROUTINE_NOT_THEIRS: fixable(
    "invalid_request",
    "Nothing changed: this person has no such routine. `list_routines` says which they have.",
  ),
  ROUTINE_REFUSED: fixable("invalid_request", "Nothing changed: {why}."),
} as const;
