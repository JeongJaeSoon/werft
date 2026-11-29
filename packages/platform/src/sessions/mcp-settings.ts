import { mcpStartSchema } from "@werft-ai/contracts";

/** The `mcp_deny` a release snapshot carries; anything else reads as none. */
export function mcpDenyOf(snapshot: unknown): string[] {
  if (typeof snapshot !== "object" || snapshot === null) return [];
  const deny = (snapshot as { mcp_deny?: unknown }).mcp_deny;
  return Array.isArray(deny)
    ? deny.filter((name): name is string => typeof name === "string")
    : [];
}

/**
 * The catalog MCP server a claim gave one session before migration 0304
 * retired the catalog: the one its snapshot (`start`) names, else its
 * release's. A snapshot this image cannot read names none.
 */
export function claimedCatalogServer(input: {
  start: unknown;
  releaseServer: string | null;
}): string | null {
  if (input.start === null || input.start === undefined) {
    return input.releaseServer;
  }
  return mcpStartSchema.safeParse(input.start).data?.server ?? null;
}
