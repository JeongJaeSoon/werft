import { realpathSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { WORKSPACE_ROOT } from "@werft-ai/contracts";

/** The path itself when it is gone or unreadable. */
export function tryRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Where in the workspace a call was made, for the person asked about it:
 * null outside it. Links are followed on both sides, since the engine's shell
 * reports the folder it really stands in.
 */
export function workingFolder(workspace: string, cwd: string): string | null {
  const within = relative(tryRealpath(workspace), tryRealpath(cwd));
  if (within === "") return WORKSPACE_ROOT;
  return within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)
    ? null
    : within;
}
