import type { SharedChannelSwitchReader } from "../surface/index.ts";
import type { SessionToolsGate } from "../workers/session-tools-gate.ts";

/** A session no other organization's channel holds back. */
export const openTools: SessionToolsGate = async () => ({
  refused: null,
  shared: false,
});

/** A workspace and a channel nobody changed the shared channel settings of. */
export const defaultSwitches: SharedChannelSwitchReader = async () => ({
  workspace: { calls: true, tools: false, files: false },
  channel: { tools: false, files: false },
});
