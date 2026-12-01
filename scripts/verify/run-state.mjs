// The run's state file as the .mjs helpers read it. lib.sh and down.sh source
// the same file in a shell; a line both readers agree on is `NAME=value` or
// `export NAME=value` with a value that needs no shell quoting, which is all
// up.sh writes.
//
// It throws for a state that names the 4620 demo stack or werft-fresh
// (protected.sh holds the shell scripts' copy), so no helper acts on either.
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
  for (const name of ["COMPOSE_PROJECT_NAME", "EXECUTION_INSTALLATION_ID"])
    if (/20261031-094644-90075|werft-fresh/.test(state[name] ?? ""))
      throw new Error(
        `run state: ${name} is the 4620 demo stack or werft-fresh; nothing was run`,
      );
  return state;
}
