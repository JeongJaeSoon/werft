import { assemble } from "../wiring/assemble.ts";
import type { SlackInboxDrain } from "../wiring/chat-slack.ts";
import type { RoleTelemetry } from "../wiring/role-telemetry.ts";
import { askAccounts } from "./pass/account-asks.ts";
import { checkAccounts } from "./pass/accounts.ts";
import { moveAgentDays } from "./pass/agent-days.ts";
import { wireCalls } from "./pass/calls.ts";
import { checkChannelKinds } from "./pass/channel-kinds.ts";
import { cleanUp } from "./pass/cleanup.ts";
import { keepCodeChannels } from "./pass/code-channels.ts";
import { wakeFollowUps } from "./pass/follow-ups.ts";
import { drainInbox } from "./pass/inbox.ts";
import { introduceToChannels } from "./pass/introductions.ts";
import { tellMembers } from "./pass/member-notices.ts";
import { endMentions } from "./pass/mentions.ts";
import { openOutbox } from "./pass/outbox.ts";
import { tellPublished } from "./pass/publish-notices.ts";
import { markRequests } from "./pass/request-marks.ts";
import { runRoutines } from "./pass/routines.ts";
import { startPass } from "./pass/start.ts";
import { settleAnswers } from "./pass/unsure-answers.ts";
import { checkAuthors } from "./pass/wait-authors.ts";
import { sweepWelcomes } from "./pass/welcomes.ts";
import { openSlackRole, type SlackRole } from "./role.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/** One pass alone: what it opened ends with it. */
export async function main(
  environment: Environment = process.env,
  telemetry: RoleTelemetry | null = null,
): Promise<SlackInboxDrain> {
  const role = openSlackRole(environment, telemetry);
  try {
    return await slackPass(role);
  } finally {
    await role.close();
  }
}

let kept: SlackRole | undefined;

/**
 * A pass of the serving child, on what its first pass opened. One that fails
 * ends the child, and what it kept with it.
 */
export async function servedPass(
  environment: Environment = process.env,
  telemetry: RoleTelemetry | null = null,
): Promise<void> {
  kept ??= openSlackRole(environment, telemetry);
  try {
    await slackPass(kept);
  } catch (error) {
    await kept.close();
    kept = undefined;
    throw error;
  }
}

// The steps in the order they run. What a step needs goes in its file under
// pass/, never here.
async function slackPass(role: SlackRole): Promise<SlackInboxDrain> {
  const passOver = new AbortController();
  try {
    const { drain } = await assemble(Promise.resolve({ ...role, passOver }))
      .add(startPass)
      .add(wireCalls)
      .add(drainInbox)
      .add(endMentions)
      .add(markRequests)
      .add(openOutbox)
      .add(wakeFollowUps)
      .add(introduceToChannels)
      .add(moveAgentDays)
      .add(tellPublished)
      .add(tellMembers)
      .add(sweepWelcomes)
      .add(checkAccounts)
      .add(checkChannelKinds)
      .add(checkAuthors)
      .add(askAccounts)
      .add(settleAnswers)
      .add(keepCodeChannels)
      .add(runRoutines)
      .add(cleanUp).ready;
    return drain;
  } finally {
    passOver.abort();
  }
}
