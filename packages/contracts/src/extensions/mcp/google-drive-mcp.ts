/**
 * Google's own MCP servers for Drive, Docs and Sheets, registered as one: a
 * person signs in once, and one row holds the account, the tool rules and the
 * disconnect. `url` is the row's; `parts` are the other two servers its
 * tools also come from. No tool name is in two of them.
 */
export const GOOGLE_DRIVE_MCP = {
  name: "google-drive",
  url: "https://drivemcp.googleapis.com/mcp/v1",
  scope: "https://www.googleapis.com/auth/drive",
  parts: {
    docs: "https://docsmcp.googleapis.com/mcp/v1",
    sheets: "https://sheetsmcp.googleapis.com/mcp/v1",
  },
} as const;

export const SERVICE_ACCOUNT_KEY_FILE_MAX = 16_384;

/** The other servers' addresses, by the part name a route carries. */
export type McpServerParts = Readonly<Record<string, string>>;

const NO_PARTS: McpServerParts = {};

export const isGoogleDriveMcp = (url: string): boolean =>
  URL.canParse(url) && new URL(url).href === GOOGLE_DRIVE_MCP.url;

/** Whether the registered address is one of Google's own above. */
export const isGoogleMcp = (url: string): boolean =>
  URL.canParse(url) &&
  [GOOGLE_DRIVE_MCP.url, ...Object.values(GOOGLE_DRIVE_MCP.parts)].some(
    (known) => known === new URL(url).href,
  );

/**
 * The other servers a registered one stands for. Told by its whole address,
 * never by its name, which whoever registers it picks.
 */
export const mcpPartsOf = (url: string): McpServerParts =>
  isGoogleDriveMcp(url) ? GOOGLE_DRIVE_MCP.parts : NO_PARTS;

/** The address of one part of a registered server; null for no such part. */
export function mcpPartUrl(
  url: string,
  part: string | undefined,
): string | null {
  if (part === undefined) return url;
  const parts = mcpPartsOf(url);
  return Object.hasOwn(parts, part) ? (parts[part] ?? null) : null;
}
