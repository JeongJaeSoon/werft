import type { EgressEntryMethod } from "./egress-destinations.ts";

const READ_ONLY: readonly EgressEntryMethod[] = ["GET", "HEAD", "OPTIONS"];

/**
 * Address sets an admin can bring into the allowed-address table as unsaved
 * rows. They ship with the release and open nothing by themselves: a saved
 * row is an ordinary console row, and a later release's change to a set
 * never reaches it.
 */
export const EGRESS_PRESETS = [
  {
    id: "npm",
    name: "npm",
    entries: [{ host: "registry.npmjs.org", port: 443, methods: READ_ONLY }],
  },
  {
    id: "pypi",
    name: "PyPI",
    entries: [
      { host: "pypi.org", port: 443, methods: READ_ONLY },
      { host: "files.pythonhosted.org", port: 443, methods: READ_ONLY },
    ],
  },
  {
    id: "go",
    name: "Go modules",
    entries: [
      { host: "proxy.golang.org", port: 443, methods: READ_ONLY },
      { host: "sum.golang.org", port: 443, methods: READ_ONLY },
    ],
  },
  {
    id: "crates",
    name: "crates.io",
    entries: [
      { host: "index.crates.io", port: 443, methods: READ_ONLY },
      { host: "static.crates.io", port: 443, methods: READ_ONLY },
    ],
  },
  {
    id: "maven",
    name: "Maven Central",
    entries: [
      { host: "repo.maven.apache.org", port: 443, methods: READ_ONLY },
      { host: "repo1.maven.org", port: 443, methods: READ_ONLY },
    ],
  },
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
export type EgressPresetId = EgressPreset["id"];

export const EGRESS_PRESET_IDS = EGRESS_PRESETS.map((preset) => preset.id) as [
  EgressPresetId,
  ...EgressPresetId[],
];
