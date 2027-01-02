import {
  type BuiltinToolCatalog,
  CLAUDE_DESCRIPTOR,
  CLAUDE_RESTORABLE_RUNTIMES,
  CLAUDE_TOOL_CATALOGS,
  claudeCheckpointCodec,
  claudeEventCodec,
} from "@werft-ai/runtime-claude-codec";
import type {
  CheckpointCodec,
  EventCodec,
  RuntimeDescriptor,
} from "@werft-ai/runtime-core";

export const installedCheckpointCodecs: readonly CheckpointCodec[] = [
  claudeCheckpointCodec,
];

export const installedDescriptors: readonly RuntimeDescriptor[] = [
  CLAUDE_DESCRIPTOR,
];

export const installedEventCodecs: readonly EventCodec[] = [claudeEventCodec];

/** The earlier builds each installed engine's pinned build resumes. */
export const installedRestorableRuntimes = [
  CLAUDE_RESTORABLE_RUNTIMES,
] as const;

export const installedToolCatalogs: readonly BuiltinToolCatalog[] = [
  ...CLAUDE_TOOL_CATALOGS,
];

export {
  equivalentToolCatalogVersions,
  toolCatalogFor,
} from "@werft-ai/runtime-claude-codec";
// The digest every installed codec holds a transcript part list to, for a
// control plane that writes a manifest's part list anew.
export { digestParts } from "@werft-ai/runtime-codec-kit";
