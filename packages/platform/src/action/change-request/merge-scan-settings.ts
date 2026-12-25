import type { PullRequestReadable } from "../ports/capabilities.ts";
import type { ForgePullRequestDetail } from "../ports/forge.ts";
import { GITHUB_PAGE_ITEMS } from "../ports/github-api.ts";
import { isScanSettingsFile } from "../ports/push-scan.ts";

/** GitHub lists no more files of a pull request than this. */
const LISTED_MAX = 3000;

/**
 * Why a pull request's files leave its merge to a person on GitHub, or null
 * when they do not. What a push is checked for is set on the default branch,
 * so no session merges a change to it, nor one whose files were not all read.
 * The commit read is `pull.headSha`, which the merge then names.
 */
export async function scanSettingsHold(
  forge: Pick<PullRequestReadable, "getPullRequest" | "listPullRequestFiles">,
  number: number,
  pull: ForgePullRequestDetail,
): Promise<string | null> {
  const unread =
    "Not every file the pull request changes could be read, so it is not merged from here. A person can merge it on GitHub.";
  const { changedFiles } = pull;
  if (changedFiles === null || changedFiles > LISTED_MAX) return unread;
  const names = new Set<string>();
  let read = 0;
  for (let page = 1; read < changedFiles; page += 1) {
    const { files } = await forge.listPullRequestFiles(number, page);
    if (files.length === 0) return unread;
    read += files.length;
    for (const { filename, previousFilename } of files) {
      names.add(filename);
      if (previousFilename !== null) names.add(previousFilename);
    }
    if (files.length < GITHUB_PAGE_ITEMS) break;
  }
  if (read !== changedFiles) return unread;
  const settings = [...names].filter(isScanSettingsFile);
  if (settings.length > 0) {
    return `The pull request changes the settings of the secret check (${settings.map((name) => `\`${name}\``).join(", ")}). Only a person merges such a change, on GitHub.`;
  }
  // The files were read page by page: of this head and base still?
  const { pullRequest: now } = await forge.getPullRequest(number);
  return now.headSha === pull.headSha &&
    now.base === pull.base &&
    now.changedFiles === changedFiles
    ? null
    : "The pull request changed while its files were read, so it was not merged.";
}
