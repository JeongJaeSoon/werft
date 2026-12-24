import type { LookAroundSource } from "@werft-ai/contracts";

export type WatchedChannelSource = Extract<
  LookAroundSource,
  { kind: "channel" }
>;

/** The channels among a look-around routine's places, in their order. */
export const watchedChannels = (
  sources: readonly LookAroundSource[] | null,
): WatchedChannelSource[] =>
  (sources ?? []).filter((source) => source.kind === "channel");
