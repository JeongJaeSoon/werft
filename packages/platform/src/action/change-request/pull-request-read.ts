import type { PullRequest } from "@werft-ai/contracts";
import { inOneLimit } from "@werft-ai/system";
import { maskSecrets } from "../../text-checks.ts";
import type { PullRequestReadable } from "../ports/capabilities.ts";
import {
  type ForgePullRequestDetail,
  repoKeyOf,
  repoRefOf,
} from "../ports/forge.ts";
import { lineRedactor } from "./pull-request-text.ts";

const repositoryKeyOf = (url: string): string | null => {
  const repo = repoRefOf(url.replace(/\/pull\/\d+$/, ""));
  return repo === null ? null : repoKeyOf(repo);
};

/**
 * The recorded pull request as the forge holds it, or null when its number
 * is another one's now: the repository id was registered for another
 * repository, or the branch is not the one recorded.
 */
export async function readRecorded(
  forge: Pick<PullRequestReadable, "getPullRequest">,
  recorded: PullRequest,
  repositoryUrl: string,
): Promise<ForgePullRequestDetail | null> {
  const { pullRequest } = await forge.getPullRequest(recorded.number);
  const sameRepository =
    pullRequest.url === recorded.url ||
    // GitHub answers a renamed repository's new address.
    repositoryKeyOf(recorded.url) === repositoryKeyOf(repositoryUrl);
  return sameRepository && pullRequest.head === recorded.head
    ? pullRequest
    : null;
}

/**
 * A pull request's title or body as a model may read it, in a task or in a
 * conversation: each line through `lineRedactor`, then the whole for a value
 * that sits on the line after its name.
 */
export function readablePullRequestText(
  raw: string,
  redact: (line: string) => string = (line) => line,
): string {
  const redactLine = lineRedactor(redact);
  return inOneLimit(() =>
    maskSecrets(
      raw
        .split("\n")
        .map((line) => redactLine(line))
        .join("\n"),
    ),
  );
}
