import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";

export const ROOT_PREFIX = "werft-test-";
export const OWNER_FILE = "owner.json";

/** Whether no process of this machine has `pid`; one we may not signal has. */
function ended(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * The folders in `system` that test processes left there, each told by the
 * owner file its process wrote. One that is not surely left stays: with no
 * owner file (a process may be about to write it), of another user, of
 * another host (a container that shares this directory has process ids of its
 * own), or of a process id that is in use, be it by another program by now.
 */
export function abandonedRoots(system: string): string[] {
  const user = userInfo().uid;
  return readdirSync(system)
    .filter((name) => name.startsWith(ROOT_PREFIX))
    .map((name) => join(system, name))
    .filter((root) => {
      try {
        const folder = lstatSync(root);
        if (!folder.isDirectory() || folder.uid !== user) return false;
        const { pid, host } = JSON.parse(
          readFileSync(join(root, OWNER_FILE), "utf8"),
        ) as { pid: unknown; host: unknown };
        return (
          host === hostname() &&
          Number.isSafeInteger(pid) &&
          (pid as number) > 0 &&
          ended(pid as number)
        );
      } catch {
        return false;
      }
    });
}
