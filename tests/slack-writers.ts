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
 * A call that writes in Slack itself, not by a row of the outbox; `upload`
 * hands it a file's bytes, before a row posts them.
 */
export const DIRECT_SLACK_WRITE =
  /(?:(?:slack|[aA]pi|deps(?=\.upload\())\s*\.(?:postMessage|postFiles|upload|editMessage|deleteMessage|updateMessage|postEphemeral|setStatus|openView|pushView|updateView|publishView|addReaction)\??\.?|\bpostAgentEphemeral)\(/g;
