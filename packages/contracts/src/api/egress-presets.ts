import type { EgressEntryMethod } from "./egress-destinations.ts";

const READ_ONLY: readonly EgressEntryMethod[] = ["GET", "HEAD", "OPTIONS"];

/**
 * Address sets an owner can bring into the allowed-address table as unsaved
 * rows. They ship with the release and open nothing by themselves: a saved
 * row is an ordinary console row, and a later release's change to a set
 * never reaches it.
 */
export const EGRESS_PRESETS = [
  {
    id: "github_content",
    name: "GitHub downloads",
    entries: [
      { host: "codeload.github.com", port: 443, methods: READ_ONLY },
      { host: "*.githubusercontent.com", port: 443, methods: READ_ONLY },
    ],
  },
] as const satisfies readonly {
  id: string;
  name: string;
  entries: readonly {
    host: string;
    port: number;
    methods: readonly EgressEntryMethod[];
  }[];
}[];

export type EgressPreset = (typeof EGRESS_PRESETS)[number];

/**
 * The sets a request may name: today's, and the ones earlier releases had,
 * which a console tab left open across an upgrade still sends.
 */
export const EGRESS_PRESET_IDS = [
  "npm",
  "pypi",
  "go",
  "crates",
  "maven",
  "github_content",
] as const;
export type EgressPresetId = (typeof EGRESS_PRESET_IDS)[number];
