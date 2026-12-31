/**
 * The routes the proxy asks the authorizer about. The first five are an
 * attempt's egress tokens, the platform's EGRESS_PURPOSE_VALUES, copied
 * because the proxy imports nothing of the platform (tests/egress-purposes.test.ts
 * holds the two equal); `judgment` is the judge's own call and `web_read` a
 * page the API reads, neither ever an attempt's.
 */
export const EGRESS_PURPOSES = [
  "provider",
  "repository",
  "object_store",
  "mcp",
  "packages",
  "judgment",
  "web_read",
] as const;

export type EgressPurpose = (typeof EGRESS_PURPOSES)[number];
