import { printError } from "@werft-ai/observability";

// A command this release no longer has keeps a file at its old path: a chart, a
// Compose file or a script from before must not read its absence as success,
// and its operator needs to know what to do instead.

/** `instead` says where the work is done now, or that none is left to do. */
export const removedCommand = (instead: string) =>
  `This server command was removed. ${instead}`;

export function refuseRemovedCommand(instead: string): never {
  printError(removedCommand(instead));
  process.exit(2);
}
