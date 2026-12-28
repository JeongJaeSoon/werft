import {
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  DEFAULT_WORKSPACE_ENFORCE,
} from "@werft-ai/contracts";
import { readSetting, type Setting } from "../limits/index.ts";

/** The settings the gateway hands a worker about its workspace. */
export type CheckpointSettingOptions = {
  /** Read at each claim; a claim that cannot read it is a retryable 503. */
  workspaceEnforce?: Setting<"warn" | "fail" | "off">;
  /** What one checkpoint may pin of the workspace; read as `workspaceEnforce`. */
  checkpointWorkspaceLimitBytes?: Setting<number>;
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
  };
}
