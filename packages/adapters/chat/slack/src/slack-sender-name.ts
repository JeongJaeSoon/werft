import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";

/** Slack shows no more of a post's `username` than this many characters. */
export const SLACK_USERNAME_MAX = 50;

/** One line of at most `max` characters, its cut marked with "…". */
export function slackNameWithin(value: string, max: number): string {
  const chars = [...value.replace(/\s+/g, " ").trim()];
  return chars.length <= max
    ? chars.join("")
    : `${chars.slice(0, max - 1).join("")}…`;
}

/**
 * The name an agent's post goes out under: "agent [task]" for a task, the
 * agent alone otherwise. A title too long to fit is cut inside its brackets;
 * a name that leaves it no room goes alone. Null with no name.
 */
export function slackAgentSender(
  postedAs:
    | { agentName: string | null; taskTitle?: string | null }
    | null
    | undefined,
): string | null {
  const name = slackNameWithin(postedAs?.agentName ?? "", SLACK_USERNAME_MAX);
  if (name === "") return null;
  const title = [...(postedAs?.taskTitle?.replace(/\s+/g, " ").trim() ?? "")];
  // " [" and "]" around the title, and "…" when it is cut.
  const room = SLACK_USERNAME_MAX - [...name].length - 3;
  // A cut title needs room for one character and its "…".
  if (title.length === 0 || (title.length > room && room < 2)) return name;
  return `${name} [${slackNameWithin(title.join(""), room)}]`;
}

/** Who the workspace's own app posts as. */
export function slackSystemSender(workspaceName: string): string {
  const own = "Werft · ";
  return `${own}${slackNameWithin(workspaceName, SLACK_USERNAME_MAX - own.length)}`;
}

export const missingScope = (response: SlackSendResponse) =>
  typeof response.body === "object" &&
  response.body !== null &&
  (response.body as { error?: unknown }).error === "missing_scope";

/**
 * Posts under `username`. Slack posts nothing when it refuses the name to an
 * app without `chat:write.customize`; the post then goes once more as the
 * app, and so do the ones after it. Null posts as the app from the start.
 */
export function slackNamedPost<Input extends object>(
  post: (input: Input & { username?: string }) => Promise<SlackSendResponse>,
  username: string | null,
): (input: Input) => Promise<SlackSendResponse> {
  let name = username;
  return async (input) => {
    if (name === null) return post(input);
    const named = await post({ ...input, username: name });
    if (!missingScope(named)) return named;
    name = null;
    return post(input);
  };
}

/** A line one person alone sees, under its agent's name. */
export async function postAgentEphemeral(
  deps: {
    slack: Pick<SlackBotSender, "postEphemeral">;
    agentName(agentId: string): Promise<string | null>;
  },
  from: { botToken: string; agentId: string },
  input: Parameters<SlackBotSender["postEphemeral"]>[1],
): Promise<SlackSendResponse> {
  const agentName = await deps.agentName(from.agentId);
  return slackNamedPost(
    (named: typeof input) => deps.slack.postEphemeral(from.botToken, named),
    slackAgentSender({ agentName }),
  )(input);
}
