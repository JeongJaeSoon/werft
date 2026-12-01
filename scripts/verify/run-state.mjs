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

// Throws when the run, or the Docker endpoint in the environment, is the 4620
// demo stack or werft-fresh (protected.sh holds the shell scripts' copy).
export function refuseProtected(state) {
  for (const [name, value] of [
    ["COMPOSE_PROJECT_NAME", state.COMPOSE_PROJECT_NAME],
    ["EXECUTION_INSTALLATION_ID", state.EXECUTION_INSTALLATION_ID],
    ["DOCKER_CONTEXT", process.env.DOCKER_CONTEXT],
    ["DOCKER_HOST", process.env.DOCKER_HOST],
  ])
    if (/20261031-094644-90075|werft-fresh/.test(value ?? ""))
      throw new Error(
        `${name} is the 4620 demo stack or werft-fresh; nothing was run`,
      );
}
