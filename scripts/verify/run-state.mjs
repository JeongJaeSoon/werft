import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// The run's state file as the .mjs helpers read it. lib.sh and down.sh source
// the same file in a shell; a line both readers agree on is `NAME=value` or
// `export NAME=value` with a value that needs no shell quoting, which is all
// up.sh writes.
//
// It throws for a protected run (refuseProtected), so no helper acts on one.
export function parseRunState(text) {
  const state = Object.fromEntries(
    text
      .split("\n")
      .map((line) =>
        line.replace(/^export /, "").match(/^([A-Z_][A-Z0-9_]*)=(.*)$/),
      )
      .filter(Boolean)
      .map(([, name, value]) => [name, value.replace(/^"(.*)"$/, "$1")]),
  );
  refuseProtected(state);
  return state;
}

// This machine's keep list, as protected.sh reads it. A list that is there but
// cannot be read throws, so nothing runs.
function keepList() {
  const folder = join(homedir(), ".config/werft-verify");
  const list = join(folder, "keep");
  let text;
  try {
    text = readFileSync(list, "utf8");
  } catch (error) {
    // Something there and still not found is a link whose target is gone.
    const broken = [dirname(folder), folder, list].some(
      (path) => !existsSync(path) && lstatSync(path, { throwIfNoEntry: false }),
    );
    if (error.code === "ENOENT" && !broken) return [];
    throw error;
  }
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

// Throws when the run, or the Docker endpoint in the environment, is on the
// keep list.
export function refuseProtected(state) {
  const kept = keepList();
  for (const name of [
    "COMPOSE_PROJECT_NAME",
    "EXECUTION_INSTALLATION_ID",
    "DOCKER_CONTEXT",
    "DOCKER_HOST",
  ])
    for (const value of [state[name], process.env[name]])
      if (kept.some((entry) => value?.includes(entry)))
        throw new Error(
          `${name} is on this machine's keep list; nothing was run`,
        );
}
