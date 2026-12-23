import type { AgentRun } from "@werft-ai/runtime-core";

// What a model puts after a command when it starts it: redirections and `&`.
const TRAILING =
  /(?:\s*(?<![&|>])&|\s+(?:\d?>>?|&>>?)\s*(?:&\d|[^\s;&|<>()]+))$/;
const INTO_FOLDER = /^cd\s+[^\s;&|<>()$`]+\s*&&\s*/;

function withoutTrailing(command: string): string {
  let text = command.trim();
  while (TRAILING.test(text)) text = text.replace(TRAILING, "").trimEnd();
  return text;
}

/**
 * Whether a background shell's command is one of the repositories' `start`
 * lines. Read from the call itself, never from what the agent reports. A
 * command written any other way counts as the agent's own work.
 */
export function runsStartLine(
  command: string,
  lines: readonly string[],
): boolean {
  const ran = withoutTrailing(command);
  const inPlace = ran.replace(INTO_FOLDER, "");
  return lines.some((line) => {
    const wanted = withoutTrailing(line);
    return wanted === ran || wanted === inPlace;
  });
}

/** Whether stopping the start servers would leave no background task. */
export function onlyStartServers(
  run: AgentRun,
  lines: readonly string[],
): boolean {
  const live = run.backgroundTaskCommands?.() ?? [];
  return (
    live.length > 0 &&
    live.every((command) => command !== null && runsStartLine(command, lines))
  );
}

/**
 * Has the engine stop the start servers among its background shells; false
 * when it runs none. Nothing of the agent's is lost with them: a later worker
 * starts them again.
 */
export async function stopStartServers(
  run: AgentRun,
  lines: readonly string[],
  host: {
    waitMs: number;
    pollMs: number;
    sleep(ms: number): Promise<unknown>;
    halted(): boolean;
    /** The processes under the run; undefined when the scan gave no answer. */
    running(): Promise<number[] | undefined>;
  },
): Promise<boolean> {
  const starts = (command: string) => runsStartLine(command, lines);
  const live = run.backgroundTaskCommands?.() ?? [];
  if (!run.stopShellTasks || !live.some((c) => c !== null && starts(c))) {
    return false;
  }
  const only = onlyStartServers(run, lines);
  const deadline = performance.now() + host.waitMs;
  await Promise.race([
    run.stopShellTasks(starts).catch(() => {}),
    host.sleep(host.waitMs),
  ]);
  // The engine answers before the processes are gone.
  do {
    await host.sleep(host.pollMs);
  } while (
    only &&
    !host.halted() &&
    performance.now() < deadline &&
    (await host.running())?.length
  );
  return true;
}
