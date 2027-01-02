import type { ToolUnavailable as Because } from "@werft-ai/contracts";
import { CodedError } from "@werft-ai/runtime-core";
import type { ToolName } from "@werft-ai/system/tools";
import type { Version } from "./choose.ts";

export type InstalledTool = {
  version: string;
  /** The folders its commands are in, for the front of `PATH`. */
  bin: readonly string[];
  /** What else its commands need said, or the image says of its own. */
  variables?: Readonly<Record<string, string>>;
};

/** Gets one version of one tool, or throws `ToolUnavailable`. */
export interface ToolInstaller {
  install(
    tool: ToolName,
    version: Version,
    signal: AbortSignal,
  ): Promise<InstalledTool>;
}

export class ToolUnavailable extends CodedError {
  constructor(
    readonly because: Because,
    message: string = because,
  ) {
    super("RUNTIME_UNAVAILABLE", message);
  }
}
