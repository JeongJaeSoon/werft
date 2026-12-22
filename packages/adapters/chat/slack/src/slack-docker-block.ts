import {
  DEFAULT_USER_LOCALE,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackDockerValue,
  slackDockerValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import { repositoryDockerBlockedText } from "@werft-ai/platform";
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

/** A notice's line, with [Block] under it when it is the Docker notice. */
export function withDockerActions(
  line: unknown,
  body: { docker_agent_id?: string },
  locale: UserLocale | null | undefined,
) {
  if (body.docker_agent_id === undefined) return [line];
  const value: SlackDockerValue = { a: body.docker_agent_id };
  const block = button(
    SLACK_NOTICE_MESSAGES[locale ?? DEFAULT_USER_LOCALE].dockerBlock,
    SLACK_INTERACTION_ACTIONS.dockerBlock,
    JSON.stringify(value),
    "danger",
  );
  return [line, { type: "actions", elements: [block] }];
}

/** The agent a [Block] value names; null for a value that is not one. */
export function dockerPressAgent(raw: string | undefined) {
  try {
    return slackDockerValueSchema.parse(JSON.parse(raw ?? "")).a;
  } catch {
    return null;
  }
}

/**
 * Calls the blocker once. A blocked agent's card says who did it and drops the
 * button; otherwise the presser alone is told why nothing happened.
 */
export async function dockerPressAnswer(
  blocker: DockerBlocker | undefined,
  locale: UserLocale,
  press: Parameters<DockerBlocker["block"]>[0],
) {
  const outcome = (await blocker?.block(press)) ?? {
    result: "unavailable" as const,
  };
  if (outcome.result !== "blocked") {
    return {
      result: outcome.result,
      tell: SLACK_NOTICE_MESSAGES[locale][DOCKER_BLOCK_NOTICES[outcome.result]],
    };
  }
  const text = repositoryDockerBlockedText(locale, outcome.name);
  return {
    result: outcome.result,
    card: { text, blocks: [slackContextLine(text)] },
  };
}
