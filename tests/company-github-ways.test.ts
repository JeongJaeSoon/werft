// Every place that picks the company's GitHub App or token to act with. The
// assistant works with its person's own account alone, so a new place is red
// until it is listed with what keeps the assistant's sessions out of it.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

const SWITCH =
  "judged on the agent's GitHub switch, which the assistant's row holds off";
const REPOSITORY =
  "asked of a session's own repository, and the assistant's has none";

/** A reason for each time the file picks one. */
const PLACES: Record<string, string[]> = {
  "packages/platform/src/github/service/github-gate.ts": [
    SWITCH,
    SWITCH,
    SWITCH,
    "the session's API grant, asked for only where sessionGitHubApi lends it",
  ],
  "packages/platform/src/sessions/outcome-refresher.ts": [REPOSITORY],
  "packages/platform/src/workers/worker-gateway.ts": [REPOSITORY],
};

const PICKS = /\bresolver\s*\.resolve\(/g;

test("[보안] each place that acts in the company's name on GitHub says what keeps the assistant out", async () => {
  const paths = (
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
    .filter((path) => /^\w+\/(?:[\w-]+\/)+?src\//.test(path));
  const found: Record<string, number> = {};
  for (const path of paths) {
    const text = await readFile(join(root, path), "utf8");
    const picks = text.match(PICKS)?.length ?? 0;
    if (picks > 0) found[path] = picks;
  }
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(PLACES).map(([path, reasons]) => [path, reasons.length]),
    ),
  );
});
