/**
 * Google's own MCP servers for Drive, Docs, Sheets and Slides, registered as
 * one: a person signs in once, and one row holds the account, the tool rules
 * and the disconnect. `url` is the row's; `parts` are the other servers its
 * tools also come from. No tool name is in two of them.
 */
export const GOOGLE_DRIVE_MCP = {
  name: "google-drive",
  url: "https://drivemcp.googleapis.com/mcp/v1",
  scope: "https://www.googleapis.com/auth/drive",
  parts: {
    docs: "https://docsmcp.googleapis.com/mcp/v1",
    sheets: "https://sheetsmcp.googleapis.com/mcp/v1",
    slides: "https://slidesmcp.googleapis.com/mcp/v1",
  },
} as const;

/**
 * The parts a registered server works without, with the tools each is known
 * to have. Slides came after the others, so a company that connected before
 * has not turned its API on.
 */
export const OPTIONAL_MCP_PARTS: Readonly<Record<string, readonly string[]>> = {
  slides: [
    "read_presentation",
    "read_slide_page",
    "read_slide_page_thumbnail",
    "update_presentation",
  ],
};

export const GOOGLE_FOLDER_TYPE = "application/vnd.google-apps.folder";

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
