/**
 * What a webhook delivery says may be new on: pull requests by number, and
 * those a commit was pushed for. It carries no words and settles nothing:
 * what is new is read from GitHub, as it is where no webhook comes.
 */
export type GitHubPullRequestSignal = {
  repositoryId: number;
  pullRequestNumbers: number[];
  /** The commit whose checks finished; null for any other event. */
  headSha: string | null;
  /** It was merged or closed. */
  closed?: true;
};

type Fields = Readonly<Record<string, unknown>>;

const fieldsOf = (value: unknown): Fields =>
  typeof value === "object" && value !== null ? (value as Fields) : {};

const idOf = (value: unknown): number[] =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? [value]
    : [];

const COMMIT_SHAPE = /^[0-9a-f]{40}$/;

const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  issues: ["opened", "edited"],
  pull_request: ["opened", "edited"],
  issue_comment: ["created", "edited"],
  pull_request_review_comment: ["created", "edited"],
};

/**
 * The repository a person wrote something new in, on an issue or a pull
 * request; null for any other delivery, and for what an app wrote.
 */
export function wordsWrittenIn(
  event: string | null,
  payload: unknown,
): number | null {
  const { action, repository, sender } = fieldsOf(payload);
  const said =
    event !== null && Object.hasOwn(WRITTEN, event) ? WRITTEN[event] : [];
  if (!said?.some((one) => one === action)) return null;
  if (fieldsOf(sender).type === "Bot") return null;
  return idOf(fieldsOf(repository).id)[0] ?? null;
}

/** Null for a delivery no pull request has anything new of. */
export function pullRequestSignalOf(
  event: string | null,
  payload: unknown,
): GitHubPullRequestSignal | null {
  const { action, repository, sender, ...rest } = fieldsOf(payload);
  const [repositoryId] = idOf(fieldsOf(repository).id);
  if (repositoryId === undefined) return null;
  const on = (numbers: number[], headSha: string | null = null) =>
    numbers.length === 0 && headSha === null
      ? null
      : { repositoryId, pullRequestNumbers: numbers, headSha };
  const pullRequest = () => idOf(fieldsOf(rest.pull_request).number);
  // What an app writes wakes no one, the platform's own words least of all.
  const byApp = fieldsOf(sender).type === "Bot";
  switch (event) {
    case "pull_request": {
      const signal = on(pullRequest());
      return signal && action === "closed"
        ? { ...signal, closed: true }
        : signal;
    }
    case "pull_request_review":
    case "pull_request_review_comment":
      return byApp ? null : on(pullRequest());
    case "issue_comment": {
      const issue = fieldsOf(rest.issue);
      return byApp || issue.pull_request === undefined
        ? null
        : on(idOf(issue.number));
    }
    case "check_suite": {
      const suite = fieldsOf(rest.check_suite);
      if (action !== "completed") return null;
      const { head_sha: sha, pull_requests: listed } = suite;
      return on(
        Array.isArray(listed)
          ? listed.flatMap((one) => idOf(fieldsOf(one).number))
          : [],
        typeof sha === "string" && COMMIT_SHAPE.test(sha) ? sha : null,
      );
    }
    default:
      return null;
  }
}
