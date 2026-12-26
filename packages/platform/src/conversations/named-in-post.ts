/** A person, a bot or a group of people named in a Slack message's text, by its id. */
const NAMED = /<(?:@|!subteam\^)([A-Z0-9]+)(?:\|[^>]*)?>/g;

/** Everyone of a channel called at once, or a group of people. */
const NAMES_MANY =
  /<!(?:here|channel|everyone|subteam\^[A-Z0-9]+)(?:\|[^>]*)?>/;

/**
 * A text without the lines it quotes, as Slack writes a quote (`>`, escaped or
 * not; `>>>`, all that follows): whom a quoted post names, its writer does not.
 */
const unquoted = (body: string) =>
  body
    .replace(/^[ \t]*(?:>|&gt;){3}[\s\S]*/m, "")
    .replace(/^[ \t]*(?:>|&gt;).*$/gm, "");

const namedIds = (body: string) =>
  [...unquoted(body).matchAll(NAMED)].map(([, id]) => id ?? "");

/** Whether a text names someone, and not the agent among them. */
export function namesOnlyOthers(
  body: string,
  botUserIds: readonly string[] = [],
): boolean {
  const named = namedIds(body);
  return named.length > 0 && !named.some((id) => botUserIds.includes(id));
}

/** What Slack says a named account is; `gone`: a bot it lists as deleted. */
export type NamedAccount = "person" | "bot" | "gone";

/** Who may be named in an agent's Slack team, as far as it is known. */
export type TeamBots = {
  /** The agent's own bot users; none known, no post is told to leave it out. */
  own: readonly string[];
  /** The bot users of the installation's agents, one whose app is gone too. */
  known: readonly string[];
  /** Asks Slack; null when it cannot tell: a bot if known, else a person. */
  accountOf(slackUserId: string): Promise<NamedAccount | null>;
  /**
   * The agent's own post right before post `ts` in its thread, when it ends
   * as a question. Null for any other, and when it cannot be told.
   */
  questionBefore(ts: string): Promise<string | null>;
};

/** Whom a post names: see `namedInPost`. */
export type PostNaming =
  | { names: "none" | "bots" | "others" }
  | { names: "answer" | "bare_answer"; question: string };

/**
 * Whom a post names: `bots`, other agents or bots alone, one of them still
 * there; `answer`, the same right after the agent's own question, which it may
 * answer, and `bare_answer` with no word beside the mention; `others`, not the agent, and a person or a group among them; `none`,
 * no one, the agent too, or only bots that are gone.
 */
export async function namedInPost(
  post: { ts: string; body: string },
  bots: TeamBots,
): Promise<PostNaming> {
  if (bots.own.length === 0 || !namesOnlyOthers(post.body, bots.own)) {
    return { names: "none" };
  }
  if (NAMES_MANY.test(unquoted(post.body))) return { names: "others" };
  let answers = false;
  for (const id of new Set(namedIds(post.body))) {
    const told = await bots.accountOf(id);
    const account = told ?? (bots.known.includes(id) ? "bot" : "person");
    if (account === "person") return { names: "others" };
    answers ||= account === "bot";
  }
  if (!answers) return { names: "none" };
  const question = await bots.questionBefore(post.ts);
  if (question === null) return { names: "bots" };
  const words = unquoted(post.body).replace(NAMED, "");
  return {
    names: /[\p{L}\p{N}]/u.test(words) ? "answer" : "bare_answer",
    question,
  };
}

/** Marks that may follow a sentence's end: Slack's formatting, quotes, closers. */
const ENDS_ASKING = /[?？][\s*_~`"'”’)\]）」』]*$/;

/** Whether a text ends as a question; one that ends otherwise is taken as none. */
export const endsAsking = (text: string): boolean => ENDS_ASKING.test(text);
