import type { GitHubCiRun } from "../../action/ports/github-api.ts";
import { dataBlock } from "../../data-block.ts";
import type {
  GitHubMentionApi,
  GitHubWords,
} from "../ports/github-mention-api.ts";
import { visibleText } from "./mention-text.ts";

// What a comment was written about, read from GitHub for the one who judges
// it. All of it is material: whoever wrote it, none of it asks for anything.

const BODY_CHARS = 6_000;
const COMMENT_CHARS = 1_500;
const COMMENTS = 12;
const DIFF_CHARS = 24_000;
const FILES_NAMED = 100;
const COMMITS = 30;
const CHECKS = 30;

/** What was written after the comment, by those whose word can undo it. */
export const LATER_COMMENT = "[later comment]";

const CUT = "… (cut here: there is more on GitHub)";
const cut = (text: string, chars: number) =>
  text.length <= chars ? text : `${text.slice(0, chars)}\n${CUT}`;

/** Who may write to the repository, asked of GitHub once each. */
export type WritersThere = (author: GitHubWords["author"]) => Promise<boolean>;

export function writersOf(
  api: Pick<GitHubMentionApi, "permissionOfAccount">,
): WritersThere {
  const asked = new Map<number, Promise<boolean>>();
  return async (author) => {
    if (author === null || author.isBot) return false;
    const known =
      asked.get(author.id) ??
      api
        .permissionOfAccount(author.id)
        .then((level) => level === "admin" || level === "write");
    asked.set(author.id, known);
    return await known;
  };
}

/** Who said it, as the reader is told: a login says nothing of who may ask. */
async function sayerOf(
  { author, byThisApp }: GitHubWords,
  writers: WritersThere,
): Promise<string> {
  if (byThisApp) return "an agent of Werft";
  if (author === null) return "a deleted account";
  if (author.isBot) return `${author.login} (an app)`;
  return `${author.login} (${(await writers(author)) ? "may write to the repository" : "no write access: an outsider's words"})`;
}

const checkLine = ({ name, status, conclusion }: GitHubCiRun) =>
  `[check] ${name}: ${conclusion ?? status ?? "unknown"}`;

/** Whose words are read besides the comment itself, in order. */
export async function mentionMaterial(input: {
  api: GitHubMentionApi;
  words: GitHubWords;
  /** The issue or pull request the comment is on. */
  item: GitHubWords;
  writers: WritersThere;
  /** Its task, for one that has the issue or pull request as its work. */
  task: { working: boolean } | null;
  /** Its commits, checks and diff too: a session reads those itself. */
  changes: boolean;
  /** What those who may write there wrote after it, oldest first. */
  later: readonly GitHubWords[];
}): Promise<string> {
  const { api, words, item, writers, task } = input;
  const { number, onPullRequest } = words;
  const kind = onPullRequest ? "pull request" : "issue";
  const [pull, thread] = await Promise.all([
    onPullRequest ? api.getPullRequest(number) : null,
    words.source === "line"
      ? api.listNewestWords("line", number)
      : api.listNewestWords("comment", number),
  ]);
  const rows: string[] = [];
  const details = pull?.pullRequest;
  rows.push(
    `[${kind}] #${number} "${visibleText(item.title ?? "")}", opened by ${await sayerOf(item, writers)}${
      details === undefined
        ? ""
        : `; ${details.mergedAt === null ? details.state : "merged"}; ${details.head} into ${details.base}; ${details.changedFiles ?? "?"} files, +${details.additions ?? "?"} -${details.deletions ?? "?"}`
    }`,
  );
  // Not what the task is called: whoever reads the answer may not see it.
  if (task !== null) {
    rows.push(
      `[task] an open task has it; ${task.working ? "working now" : "idle"}`,
    );
  }
  if (words.source !== "item") {
    rows.push(`[text] ${cut(visibleText(item.body), BODY_CHARS) || "(empty)"}`);
  }
  if (details !== undefined && input.changes) {
    const [{ files }, { commits, more }, ci] = await Promise.all([
      api.listPullRequestFiles(number, 1),
      api.listCommitTitles(number),
      api.getCommitCi(details.headSha, CHECKS).catch(() => null),
    ]);
    rows.push(
      ...commits
        .slice(-COMMITS)
        .map(({ sha, title }) => `[commit] ${sha.slice(0, 7)} ${title}`),
    );
    if (more || commits.length > COMMITS) rows.push("[commit] … and others");
    if (ci === null) rows.push("[check] could not be read");
    else {
      rows.push(...ci.checkRuns.map(checkLine));
      if (ci.checkRuns.length === 0) rows.push("[check] none has run");
      if (ci.truncated) rows.push("[check] … and others");
    }
    let left = DIFF_CHARS;
    for (const file of files.slice(0, FILES_NAMED)) {
      const about = `[file] ${file.filename} (${file.status}, +${file.additions} -${file.deletions})`;
      const patch = file.patch === null ? "" : file.patch.slice(0, left);
      left -= patch.length;
      const whole = file.patch !== null && patch.length === file.patch.length;
      rows.push(
        `${about}${patch === "" ? "" : `\n${patch}`}${whole ? "" : `\n${file.patch === null ? "(GitHub gives no diff of it)" : CUT}`}`,
      );
    }
    if ((details.changedFiles ?? files.length) > FILES_NAMED) {
      rows.push("[file] … and others");
    }
  }
  const root = words.replyTo ?? words.id;
  const said = thread.words.filter(
    (one) =>
      !(one.source === words.source && one.id === words.id) &&
      one.createdAt <= words.createdAt &&
      (words.source !== "line" || one.id === root || one.replyTo === root),
  );
  if (words.at !== null) {
    rows.push(`[place] ${words.at.path}, line ${words.at.line ?? "unknown"}`);
  }
  if (thread.older || said.length > COMMENTS) {
    rows.push("[comment] … older ones are left out");
  }
  for (const one of said.slice(-COMMENTS)) {
    rows.push(
      `[comment] ${await sayerOf(one, writers)}: ${cut(visibleText(one.body), COMMENT_CHARS)}`,
    );
  }
  for (const one of input.later.slice(-COMMENTS)) {
    rows.push(
      `${LATER_COMMENT} ${await sayerOf(one, writers)}: ${cut(visibleText(one.body), COMMENT_CHARS)}`,
    );
  }
  return dataBlock(rows.join("\n"));
}
