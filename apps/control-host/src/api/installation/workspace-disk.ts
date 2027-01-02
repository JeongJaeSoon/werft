import { statfs } from "node:fs/promises";
import type { InstallationStatus } from "@werft-ai/contracts";
import { DEFAULT_WORKSPACE_QUOTA_MB } from "@werft-ai/contracts/execution";
import type { StructuredLogger } from "@werft-ai/observability";

export type WorkspaceDisk = NonNullable<InstallationStatus["workspace_disk"]>;

const LOW_SHARE = 0.15;
/** Sessions' workspaces a large disk has room for before its share is low. */
const LOW_WORKSPACES = 10;
const MEASURE_EVERY_MS = 60_000;

/** The free space under which the disk is low: a share of it, or ten workspaces if that is less. */
export const lowDiskBytes = (totalBytes: number, workspaceBytes: number) =>
  Math.min(totalBytes * LOW_SHARE, workspaceBytes * LOW_WORKSPACES);

/**
 * How full the disk the sessions' workspaces are on is. On a single server the
 * API's scratch volume is on it: every volume of the daemon's is under its data
 * root, and this one has no quota that would stand for the disk's size. A
 * cluster gives each workspace storage of its own, which nothing here sees.
 *
 * Only told, to the log as it turns and to the console: nothing that starts,
 * runs or resumes a session reads it.
 */
export function watchWorkspaceDisk(
  logger: Pick<StructuredLogger, "info" | "warn">,
  environment: Readonly<Record<string, string | undefined>>,
  measure: (path: string) => Promise<{
    bavail: number;
    blocks: number;
    bsize: number;
  }> = statfs,
) {
  const path = environment.PUSH_SCRATCH_DIR?.trim();
  const workspaceBytes =
    Number(
      environment.EXECUTION_WORKSPACE_QUOTA_MB || DEFAULT_WORKSPACE_QUOTA_MB,
    ) *
    1024 ** 2;
  let last: WorkspaceDisk["state"] = "enough";

  async function read(): Promise<WorkspaceDisk> {
    if (environment.KUBERNETES_SERVICE_HOST)
      return { state: "unmeasured", reason: "cluster" };
    let disk: WorkspaceDisk;
    let error: unknown;
    try {
      if (!path) throw new Error("PUSH_SCRATCH_DIR is not set");
      const { bavail, blocks, bsize } = await measure(path);
      const free_bytes = bavail * bsize;
      const total_bytes = blocks * bsize;
      const low_below_bytes = Math.round(
        lowDiskBytes(total_bytes, workspaceBytes),
      );
      if (!(total_bytes > 0 && low_below_bytes > 0))
        throw new Error("The filesystem told no size");
      disk = {
        state: free_bytes < low_below_bytes ? "low" : "enough",
        free_bytes,
        total_bytes,
        low_below_bytes,
      };
    } catch (caught) {
      error = caught;
      disk = { state: "unmeasured", reason: "unreadable" };
    }
    if (disk.state !== last) tell(disk, error);
    last = disk.state;
    return disk;
  }

  function tell(disk: WorkspaceDisk, error: unknown): void {
    if (disk.state === "unmeasured")
      logger.warn(
        "Workspace disk not measured: how much is left for the sessions' workspaces is not known",
        { error },
      );
    else if (disk.state === "low")
      logger.warn(
        "Workspace disk is low: a full one stops sessions from writing, and whatever else is on it",
        disk,
      );
    else logger.info("Workspace disk has room again", disk);
  }

  return {
    read,
    start(): void {
      void read();
      setInterval(() => void read(), MEASURE_EVERY_MS).unref();
    },
  };
}
