// A leaf with no imports of its own: the worker gateway issues an attempt's
// egress tokens by it and the database checks a stored token's purpose
// against it. The egress proxy imports nothing of the platform, so it keeps
// its own list, which tests/egress-purposes.test.ts holds to this one.

/** What an attempt's egress token is for: one egress proxy route each. */
export const EGRESS_PURPOSE_VALUES = [
  "provider",
  "repository",
  "object_store",
  "mcp",
  "packages",
] as const;
