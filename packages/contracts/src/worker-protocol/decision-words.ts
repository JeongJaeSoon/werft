/** How every decision tool ends its description. */
export const DECISION_ENDS_TURN =
  "`reason` says why, for people, in the thread's language. It is the turn's one decision.";

/**
 * What the four decisions mean to a model, wherever a person called the
 * agent: the worker's conversation turns and the server's own reading of a
 * GitHub comment give the same words.
 */
export const DECISION_WORDS = {
  reply: `Answers the person in this conversation with \`body\`. Never use it to say that you cannot see or reach something they ask about, such as their calendar, their mail or a file: a task has tools that you do not see here, so start one with spawn_task. ${DECISION_ENDS_TURN}`,
  route_to_task: `Hands this message to one of the conversation's open tasks, by the \`id\` find_work gives for one that \`takes_messages\`. ${DECISION_ENDS_TURN}`,
  spawn_task: `Starts a new task for this conversation, which answers in its thread: its \`goal\`, what \`done_when\` it is finished, and, when it is not the agent's usual one, the \`repository\` it works in: its \`id\` as list_repositories gives it, or its owner/name without that tool. Start it also when you do not know whether it can reach what the person asks for: it finds out. The person's message goes with it. Write \`goal\` and \`done_when\` in the language of that message, and say in them what the person asked for and nothing they did not: the task knows by itself how a change reaches the repository, so name no commit, push, branch or pull request unless the person did. What they did say of it, such as a branch, "no pull request" or "push it straight away", goes in as they said it. A branch they want the change added to is where its pull request goes, so \`done_when\` never says that the change is on that branch. Write no answer: the server tells the thread whether it started. ${DECISION_ENDS_TURN}`,
  no_reply: `Stays quiet: nothing is said. ${DECISION_ENDS_TURN}`,
} as const;
