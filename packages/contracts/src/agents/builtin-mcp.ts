// A leaf with no imports of its own: the agent card, the workspace server
// registration and the GitHub tools all name the built-in servers.

/**
 * The built-in MCP server a session's agent reaches GitHub through. A catalog MCP server may not
 * take this id.
 */
export const GITHUB_MCP_SERVER = "github";
/**
 * Names no workspace MCP server holds, as the database checks them: the
 * built-in server and one kept for a future built-in.
 */
export const MCP_RESERVED_SERVER_NAMES = [
  GITHUB_MCP_SERVER,
  "browser",
] as const;
/**
 * The built-in MCP server every session has, whatever its agent or workspace
 * says: the agent reads how Werft works and what it is connected to through
 * it. Nothing turns it off, and no other MCP server takes its name.
 */
export const WERFT_MCP_SERVER = "werft";
/** Its tool that reads one web page, which the assistant's sessions have. */
export const WEB_READ_TOOL = "read_web_page";
/** The same for one address its person is shown and allows first. */
export const CONFIRMED_WEB_READ_TOOL = "read_web_page_confirmed";
/** Its tool that writes a session's progress note. */
export const WERFT_PROGRESS_TOOL = "update_progress";
/**
 * Every built-in MCP server's name. A new one must be a name no workspace
 * server registers under, and a release policy may not name its tools.
 */
export const BUILTIN_MCP_SERVER_NAMES = [
  GITHUB_MCP_SERVER,
  WERFT_MCP_SERVER,
] as const;
export type BuiltinMcpServerName = (typeof BUILTIN_MCP_SERVER_NAMES)[number];
