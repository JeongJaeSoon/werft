import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { GitResult } from "./workspace.ts";
import { entriesIn, removeTree } from "./workspace-tree.ts";

/** How long each further run of a git short of resources is waited for. */
const WAITS_MS = [500, 2_000];

/**
 * What git or a helper of its own says when the kernel gives it no thread or
 * process. A line the remote wrote starts with `remote:`.
 */
const SHORT =
  /^(?:error|fatal): .*(?:cannot fork|Resource temporarily unavailable).*$/m;

type Report = (fields: Record<string, unknown>) => void;
let report: Report = () => undefined;

/** Where each shortage is told; the process has one worker and one log. */
export function onGitShortage(to: Report): void {
  report = to;
}

/**
 * The container's own count of its processes and threads. `refused` is how
 * often its limit turned one away: none means another limit did, such as the
 * address space of `GitResourceLimits`.
 */
async function processCounts(): Promise<Record<string, string | undefined>> {
  const read = async (name: string) =>
    (
      await readFile(`/sys/fs/cgroup/pids.${name}`, "utf8").catch(() => "")
    ).trim() || undefined;
  return {
    processes: await read("current"),
    processes_peak: await read("peak"),
    processes_limit: await read("max"),
    processes_refused: /^max (\d+)$/m.exec((await read("events")) ?? "")?.[1],
  };
}

/**
 * Runs a git that prepares a workspace, and runs it again a moment later when
 * it got no thread or process: `WAITS_MS.length` times at most, after which
 * the failure is the caller's. Any other failure is its at once. `into`, the
 * directory a clone fills, is emptied before git is run again.
 */
export async function pastShortage(
  args: readonly string[],
  run: () => Promise<GitResult>,
  signal: AbortSignal,
  into?: string,
): Promise<GitResult> {
  for (let attempt = 0; ; attempt += 1) {
    const ended = await run().catch((error: unknown) => {
      // git itself could not be started.
      if ((error as { code?: unknown } | null)?.code !== "EAGAIN") throw error;
      return { error };
    });
    const said =
      "error" in ended
        ? String(ended.error)
        : ended.code === 0
          ? undefined
          : SHORT.exec(ended.stderr)?.[0];
    if (said !== undefined) {
      const wait = WAITS_MS[attempt];
      report({
        // Not an option before it, nor its value.
        command: args.find((arg) => /^[a-z][a-z-]*$/.test(arg)),
        said,
        again: wait !== undefined,
        ...(await processCounts()),
      });
      if (wait !== undefined) {
        await sleep(wait, undefined, { signal }).catch(() => undefined);
        if (into !== undefined) {
          const left = await entriesIn(into).catch(() => []);
          for (const { path } of left) await removeTree(path);
        }
        continue;
      }
    }
    if ("error" in ended) throw ended.error;
    return ended;
  }
}
