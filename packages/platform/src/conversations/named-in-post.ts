/** A person, a bot or a group of people named in a Slack message's text, by its id. */
const NAMED = /<(?:@|!subteam\^)([A-Z0-9]+)(?:\|[^>]*)?>/g;

/** Everyone of a channel called at once, or a group of people. */
const NAMES_MANY =
  /<!(?:here|channel|everyone|subteam\^[A-Z0-9]+)(?:\|[^>]*)?>/;

const namedIds = (body: string) =>
  [...body.matchAll(NAMED)].map(([, id]) => id ?? "");

/** Whether a text names someone, and not the agent among them. */
export function namesOnlyOthers(
  body: string,
  botUserIds: readonly string[] = [],
): boolean {
  const named = namedIds(body);
  return named.length > 0 && !named.some((id) => botUserIds.includes(id));
}

/** Who may be named in an agent's Slack team, as far as it is known. */
export type TeamBots = {
  /** The agent's own bot users; none known, no post is told to leave it out. */
  own: readonly string[];
  /** Bot users known without asking Slack: those of the installation's agents. */
  known: readonly string[];
  /** Asks Slack of any other id. One it cannot tell of is a person: false. */
  isBot(slackUserId: string): Promise<boolean>;
};

/**
 * Whom a post names: `bots`, other agents or bots alone; `others`, not the
 * agent, and a person or a group among them; `none`, no one, or the agent too.
 */
export async function namedInPost(
  body: string,
  bots: TeamBots,
): Promise<"none" | "bots" | "others"> {
  if (bots.own.length === 0 || !namesOnlyOthers(body, bots.own)) return "none";
  if (NAMES_MANY.test(body)) return "others";
  for (const id of new Set(namedIds(body))) {
    if (!bots.known.includes(id) && !(await bots.isBot(id))) return "others";
  }
  return "bots";
}
