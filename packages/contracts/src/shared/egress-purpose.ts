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

/**
 * Provider exchanges the egress proxy runs at once for one client; one past
 * it waits at the proxy. An API replica's M1 judgments take no more places
 * than this, so a judgment waits in that line and in the provider's, and in
 * no count of its own. The proxy keeps its own copy, held to this one by
 * tests/egress-purposes.test.ts.
 */
export const EGRESS_EXCHANGES_AT_ONCE = 32;
