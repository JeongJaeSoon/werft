import {
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  DEFAULT_WORKSPACE_ENFORCE,
} from "@werft-ai/contracts";
import { readSetting, type Setting } from "../limits/index.ts";

/**
 * Whether captures leave the remote's history out and carry the index and
 * stash. Closed: such a checkpoint cannot be saved in every case yet. This is
 * the one place that opens it; no setting does.
 */
export const LIGHT_CHECKPOINTS_OPEN: boolean = false;

/** The settings the gateway hands a worker about its workspace. */
export type CheckpointSettingOptions = {
  /** Read at each claim; a claim that cannot read it is a retryable 503. */
  workspaceEnforce?: Setting<"warn" | "fail" | "off">;
  /** What one checkpoint may pin of the workspace; read as `workspaceEnforce`. */
  checkpointWorkspaceLimitBytes?: Setting<number>;
  /** For tests of a gateway that asks for light checkpoints. */
  checkpointLightWrite?: Setting<boolean>;
};

/** Each read when asked for; a read that fails is `unreadable`'s error. */
export function checkpointSettingsOf(
  options: CheckpointSettingOptions,
  unreadable: (what: string, error: unknown) => Error,
) {
  const read = async <T>(setting: Setting<T>, what: string): Promise<T> => {
    try {
      return await readSetting(setting);
    } catch (error) {
      throw unreadable(what, error);
    }
  };
  return {
    workspaceEnforce: () =>
      read(
        options.workspaceEnforce ?? DEFAULT_WORKSPACE_ENFORCE,
        "What a worker does past its workspace quota",
      ),
    workspaceLimitBytes: () =>
      read(
        options.checkpointWorkspaceLimitBytes ??
          CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
        "What one checkpoint may hold of the workspace",
      ),
    lightWrite: () =>
      read(
        options.checkpointLightWrite ?? LIGHT_CHECKPOINTS_OPEN,
        "Whether a checkpoint leaves the remote out",
      ),
  };
}
