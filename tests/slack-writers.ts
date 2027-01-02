import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

const sources = await Promise.all(
  (
    await Promise.all(
      ["packages", "apps"].map((directory) =>
        typescriptFiles(
          join(root, directory),
          (name) => !name.endsWith(".test.ts") && !name.endsWith(".d.ts"),
        ),
      ),
    )
  )
    .flat()
    .map((path) => relative(root, path).split(sep).join("/"))
    .filter((path) => /^\w+\/(?:[\w-]+\/)+?src\//.test(path))
    .filter((path) => !/\/(?:testing|testkit|node_modules|dist)\//.test(path))
    .map(async (path) => ({
      path,
      text: await readFile(join(root, path), "utf8"),
    })),
);

/** How often each product source matches, by path; those that never do left out. */
export function uses(pattern: RegExp): Record<string, number> {
  return Object.fromEntries(
    sources
      .map(
        ({ path, text }) => [path, text.match(pattern)?.length ?? 0] as const,
      )
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/**
 * The functions that change something in Slack's conversations. `upload` hands
 * it a file's bytes, before a row posts them; `answerPress` and `emoji.answer`
 * write at the address a press came with.
 */
export const SLACK_WRITES = [
  "postMessage",
  "postFiles",
  "upload",
  "editMessage",
  "updateMessage",
  "deleteMessage",
  "removeMessage",
  "postEphemeral",
  "answerPress",
  "setStatus",
  "openView",
  "pushView",
  "updateView",
  "publishView",
  "addReaction",
  "removeReaction",
  "joinChannel",
  "createCodeChannel",
  "renameCodeChannel",
  "archiveCodeChannel",
  "showPullRequest",
] as const;

/**
 * A call that writes in Slack itself, not by a row of the outbox, whatever the
 * object it is made on is called.
 */
export const DIRECT_SLACK_WRITE = new RegExp(
  String.raw`(?:\.(?:${SLACK_WRITES.join("|")})|\bemoji\s*\.answer|\bslack\s*\.invite|\bpostWerftEphemeral)(?:\?\.)?\(`,
  "g",
);

/** How often each file that can reach Slack matches. */
export const inSlackCode = (pattern: RegExp): Record<string, number> =>
  Object.fromEntries(
    Object.entries(uses(pattern)).filter(
      ([path]) =>
        /^(?:packages\/adapters\/chat\/slack|apps\/control-host)\/src\//.test(
          path,
        ) &&
        // A thread of the process, which posts to its parent.
        !/\/test-support\/|-thread\.ts$/.test(path),
    ),
  );

export const directSlackWrites = () => inSlackCode(DIRECT_SLACK_WRITE);
