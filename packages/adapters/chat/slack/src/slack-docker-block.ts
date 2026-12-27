import {
  DEFAULT_USER_LOCALE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackBlockActionsPayload,
  type SlackDockerValue,
  slackDockerValueSchema,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import { repositoryDockerBlockedText } from "@werft-ai/platform";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button } from "./slack-prompts.ts";
import { slackContextLine } from "./slack-sections.ts";

/**
 * Judges the presser as the console would and blocks Docker for the agent, or
 * says why not. `name` is who the card then says blocked it.
 */
export type DockerBlocker = {
  block(input: {
    agentId: string;
    workspaceId: string;
    teamId: string;
    slackUserId: string;
  }): Promise<
    | { result: "blocked"; name: string }
    | { result: "already" | "refused" | "unavailable" }
  >;
};

const DOCKER_BLOCK_NOTICES = {
  already: "dockerBlockAlready",
  refused: "dockerBlockNoRight",
  unavailable: "dockerBlockUnavailable",
} as const;

/** A notice, with [Block] under it when it is the Docker notice. */
export function withDockerActions(
  said: unknown[],
  body: { docker_agent_id?: string },
  locale: UserLocale | null | undefined,
) {
  if (body.docker_agent_id === undefined) return said;
  const value: SlackDockerValue = { a: body.docker_agent_id };
  const block = button(
    SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE].dockerBlock,
    SLACK_INTERACTION_ACTIONS.dockerBlock,
    JSON.stringify(value),
    "danger",
  );
  return [...said, { type: "actions", elements: [block] }];
}

/** The agent a [Block] value names; null for a value that is not one. */
function dockerPressAgent(raw: string | undefined) {
  try {
    return slackDockerValueSchema.parse(JSON.parse(raw ?? "")).a;
  } catch {
    return null;
  }
}

/**
 * [Block] on the Docker notice: answered at once, then the blocker called
 * once. A blocked agent's card says who did it and drops the button;
 * otherwise the presser alone is told why nothing happened.
 */
export function createDockerPress(
  host: PressHost & { blocker: DockerBlocker | undefined },
) {
  return async function pressDockerBlock(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    // The notice comes from the agent's own app.
    if (dockerPressAgent(raw) !== agentId) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      try {
        // A blocker that fails still owes the presser a word.
        const outcome = (await host.blocker
          ?.block({
            agentId,
            workspaceId: app.workspaceId,
            teamId: input.teamId,
            slackUserId: input.userId,
          })
          .catch((error: unknown) => {
            host.failed(pressed, error);
            return undefined;
          })) ?? { result: "unavailable" as const };
        if (outcome.result !== "blocked") {
          const message = DOCKER_BLOCK_NOTICES[outcome.result];
          await host.tell(pressed, slackNoticeSaid(locale, { message }));
        } else {
          const text = repositoryDockerBlockedText(locale, outcome.name);
          await host.edit(botToken, {
            channelId: input.channelId,
            ts: payload.message.ts,
            text,
            blocks: [slackContextLine(text)],
          });
        }
        host.handled(agentId, host.ok(`docker:${outcome.result}`));
      } catch (error) {
        host.failed(pressed, error);
      }
    });
    return host.ok("accepted");
  };
}
