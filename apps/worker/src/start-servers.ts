import type { AgentRun } from "@werft-ai/runtime-core";

// What a model puts after a command when it starts it: redirections and `&`.
// A command that ends on a quote is left whole: what it quotes is not read.
const TRAILING =
  /(?:\s*(?<![&|>])&|\s+(?:\d?>>?|&>>?)\s*(?:&\d|[^\s;&|<>()'"]+))$/;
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
  const live = run.backgroundTasks?.() ?? [];
  return (
    live.length > 0 &&
    live.every(
      ({ command }) => command !== null && runsStartLine(command, lines),
    )
  );
}

/**
 * Whether the start servers are all that runs: a process left outside their
 * shells (`nohup`, `&`) is work of the agent's that may use them. A process
 * that cannot be told apart counts as such work.
 */
export async function startServersAlone(
  run: AgentRun,
  lines: readonly string[],
  host: {
    /** The processes under the run; undefined when the scan gave no answer. */
    running(): Promise<number[] | undefined>;
    /** Which of `pids` belong to none of `tasks`; absent when it cannot say. */
    outside?(
      pids: number[],
      tasks: string[],
    ): Promise<number[] | undefined> | undefined;
  },
): Promise<boolean> {
  if (!onlyStartServers(run, lines)) return false;
  const below = await host.running();
  if (below === undefined) return false;
  if (below.length === 0) return true;
  const tasks = (run.backgroundTasks?.() ?? []).map(({ id }) => id);
  return (await host.outside?.(below, tasks))?.length === 0;
}

/**
 * Has the engine stop the start servers among its background shells, and
 * answers the commands it was told to stop. Nothing of the agent's is lost
 * with them: they can be started again.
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
): Promise<string[]> {
  const starts = (command: string) => runsStartLine(command, lines);
  const stopping = (run.backgroundTasks?.() ?? []).flatMap(({ command }) =>
    command !== null && starts(command) ? [command] : [],
  );
  if (!run.stopShellTasks || stopping.length === 0) return [];
  const only = onlyStartServers(run, lines);
  const deadline = performance.now() + host.waitMs;
  await Promise.race([
    run.stopShellTasks(starts).catch(() => {}),
    host.sleep(host.waitMs),
  ]);
  // The engine answers before the processes are gone. A scan that never
  // answers is not waited for past the deadline.
  const scan = () =>
    Promise.race([
      host.running(),
      host.sleep(deadline - performance.now()).then(() => undefined),
    ]);
  do {
    await host.sleep(host.pollMs);
  } while (
    only &&
    !host.halted() &&
    performance.now() < deadline &&
    (await scan())?.length
  );
  return stopping;
}

/**
 * The processes of the start servers' own shells among `pids`, so that one
 * still dying is not named as work the agent loses. Empty when none can be
 * told apart.
 */
export async function startServerProcesses(
  run: AgentRun,
  lines: readonly string[],
  pids: number[],
  outside: (
    pids: number[],
    tasks: string[],
  ) => Promise<number[] | undefined> | undefined,
): Promise<Set<number>> {
  const tasks = (run.backgroundTasks?.() ?? []).flatMap(({ id, command }) =>
    command !== null && runsStartLine(command, lines) ? [id] : [],
  );
  if (tasks.length === 0) return new Set();
  const others = await outside(pids, tasks);
  if (others === undefined) return new Set();
  return new Set(pids.filter((pid) => !others.includes(pid)));
}

/** What the next turn is told once after a stop on a worker that stayed. */
export function restartStartServers(commands: readonly string[]): string {
  return [
    "The repository's start servers were stopped while this session was idle, and nothing else starts them again. Start each in a background shell of its own (run_in_background), with the command exactly as written and from the folder it ran in before:",
    ...commands.map((command) => `- ${command}`),
  ].join("\n");
}
