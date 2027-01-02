/** Of posts put together in one message: asked of the agent, or there to read. */
export type PostRole = "request" | "context";

const HEADS = {
  replies:
    "Replies in this thread, oldest first. Act on the requests; the context is there to read.",
  mentions:
    "Messages in this thread, oldest first. Answer every request in one reply, saying whose request each part answers; the context is there to read.",
};

const ROLES: Record<string, PostRole> = {
  Request: "request",
  Context: "context",
};
const HEADING = /\n\n(Request|Context) from <@[^<>\n]*>:\n/;
/** A line of a post that would read as the heading of the next. */
const LIKE_HEADING = /^(?=(?:Request|Context) from <@)/gmu;

export const postHeading = (role: PostRole, slackUserId: string) =>
  `${role === "request" ? "Request" : "Context"} from <@${slackUserId}>:`;

/** A post's text as it goes under its heading, in which no line is one. */
export const underHeading = (text: string) => text.replace(LIKE_HEADING, "> ");

/** Each post in order under its poster, the requests apart from the context. */
export const postsTogether = (
  posts: readonly { slackUserId: string; text: string; role: PostRole }[],
  of: keyof typeof HEADS,
): string =>
  [
    HEADS[of],
    ...posts.map(
      ({ role, slackUserId, text }) =>
        `${postHeading(role, slackUserId)}\n${underHeading(text)}`,
    ),
  ].join("\n\n");

/**
 * What was asked in a message: of posts put together each request, and none of
 * the context; of any other, the whole.
 */
export function requestsIn(message: string): string[] {
  const [before = "", ...rest] = message.split(HEADING);
  const asked = Object.values(HEADS).includes(before) ? [] : [before];
  for (let at = 0; at < rest.length; at += 2) {
    if (ROLES[rest[at] ?? ""] === "request") asked.push(rest[at + 1] ?? "");
  }
  return asked;
}
