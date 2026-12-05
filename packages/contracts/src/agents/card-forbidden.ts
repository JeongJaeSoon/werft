/** Issue codes of the removed `forbidden` list; the console words the first. */
export const CARD_FORBIDDEN_MCP_ISSUE = "card_forbidden_mcp";
export const CARD_FORBIDDEN_SHAPE_ISSUE = "card_forbidden_shape";
export const CARD_FORBIDDEN_REMOVED_MESSAGE =
  "capabilities.forbidden was removed and blocked nothing; block MCP tools in the MCP server's tool permissions";

/**
 * What is wrong with a request card's removed `forbidden` list, or null. An
 * MCP name asks for a block the card cannot give, so it is refused rather than
 * dropped silently; anything that is not a list of names is a plain format
 * error. The console only ever sent built-in names.
 */
export function forbiddenIssue(
  card: unknown,
  isMcpTool: (name: unknown) => boolean,
): { code: string; message: string } | null {
  const list =
    (card as { capabilities?: { forbidden?: unknown } | null } | null)
      ?.capabilities?.forbidden ?? [];
  if (Array.isArray(list) && list.some(isMcpTool))
    return {
      code: CARD_FORBIDDEN_MCP_ISSUE,
      message: CARD_FORBIDDEN_REMOVED_MESSAGE,
    };
  return Array.isArray(list) && list.every((name) => typeof name === "string")
    ? null
    : {
        code: CARD_FORBIDDEN_SHAPE_ISSUE,
        message: "capabilities.forbidden must be a list of tool names",
      };
}
