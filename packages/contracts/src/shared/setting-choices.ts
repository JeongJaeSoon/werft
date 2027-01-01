// A setting whose choices are also a value of something else, so a schema of
// that other thing takes them without the whole of setting-value.ts.

/** How far memory may be used: an agent's own setting picks one of the same. */
export const MEMORY_CEILING = {
  kind: "choice",
  values: ["off", "read_only", "read_write"],
  side: true,
} as const;
